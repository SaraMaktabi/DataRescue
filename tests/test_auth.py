import re

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from src.api import admin, auth, dashboard

PASSWORD = "mot-de-passe-test"


@pytest.fixture
def connect():
    """Ouvre une session par rôle, sur l'application complète."""
    for role in ("operator", "manager", "admin"):
        auth.create_user(role, role.title(), role, PASSWORD, "Test")

    def client(username=None):
        browser = TestClient(dashboard.app, base_url="http://localhost")
        if username:
            assert browser.post("/api/auth/login", json={"username": username, "password": PASSWORD}).status_code == 200
        return browser

    return client


def api_routes():
    pending, found = [(dashboard.app.routes, "")], []
    while pending:
        routes, prefix = pending.pop()
        for route in routes:
            if isinstance(route, APIRoute):
                path = route.path if route.path.startswith("/api") else prefix + route.path
                found += [(method, re.sub(r"{[^}]+}", "x", path)) for method in route.methods]
            elif router := getattr(route, "original_router", None):
                pending.append((router.routes, prefix))
    return found


def test_every_route_requires_a_session(connect):
    routes = [(method, path) for method, path in api_routes() if path not in auth.OPEN_PATHS]
    assert len(routes) > 20
    for method, path in routes:
        assert connect().request(method, path).status_code == 401, (method, path)


@pytest.mark.parametrize(("role", "refused"), [
    ("operator", {
        "/api/airflow/recoveries", "/api/airflow/incidents/decision", "/api/repairs/x", "/api/prevention/x",
        "/api/admin/users", "/api/admin/users/x", "/api/admin/services",
    }),
    ("manager", {"/api/admin/users", "/api/admin/users/x", "/api/admin/services"}),
])
def test_each_role_is_limited_by_the_server(connect, monkeypatch, role, refused):
    # Les requêtes sont vides : une action permise s'arrête donc à la validation, sans effet.
    monkeypatch.setattr(admin, "airflow_status", lambda: (True, ""))
    monkeypatch.setattr(admin, "ollama_status", lambda: (True, ""))
    client = connect(role)
    seen = {path for method, path in api_routes()
            if (method == "POST" or path.startswith("/api/admin")) and path not in ("/api/auth/login", "/api/auth/logout")
            and client.request(method, path).status_code == 403}
    assert seen == refused


def test_admin_only_reaches_accounts_services_and_journal(connect, monkeypatch):
    monkeypatch.setattr(admin, "airflow_status", lambda: (True, ""))
    monkeypatch.setattr(admin, "ollama_status", lambda: (True, ""))
    client = connect("admin")
    for method, path in api_routes():
        if path.startswith("/api/auth/"):
            continue
        refused = client.request(method, path).status_code == 403
        allowed = path.startswith("/api/admin/") or path in ("/api/audit", "/api/airflow/executions")
        assert refused != allowed, (method, path)


def test_login_errors_do_not_reveal_accounts_and_are_limited(connect):
    client = connect()
    wrong = [client.post("/api/auth/login", json={"username": name, "password": "faux"}) for name in ("admin", "absent")]
    assert [answer.status_code for answer in wrong] == [401, 401]
    assert wrong[0].json() == wrong[1].json()
    for _ in range(auth.MAX_FAILURES):
        client.post("/api/auth/login", json={"username": "admin", "password": "faux"})
    assert client.post("/api/auth/login", json={"username": "admin", "password": PASSWORD}).status_code == 429


def test_session_ends_with_logout_or_expiry(connect, monkeypatch):
    client = connect("operator")
    token = client.cookies[auth.COOKIE]
    assert client.get("/api/auth/me").json()["user"]["role"] == "operator"
    client.post("/api/auth/logout")
    client.cookies.set(auth.COOKIE, token)  # Un cookie copié ne fonctionne plus après la déconnexion.
    assert client.get("/api/auth/me").json() == {"user": None}

    monkeypatch.setattr(auth, "SESSION_SECONDS", -1)
    expired = connect()
    answer = expired.post("/api/auth/login", json={"username": "operator", "password": PASSWORD})
    expired.cookies.set(auth.COOKIE, answer.headers["set-cookie"].split("=")[1].split(";")[0])
    assert expired.get("/api/audit").status_code == 401


def test_secrets_are_not_stored_in_clear(connect):
    client = connect("operator")
    stored = auth.AUTH_DB.read_bytes()
    assert PASSWORD.encode() not in stored
    assert client.cookies[auth.COOKIE].encode() not in stored


def test_other_sites_cannot_send_commands(connect):
    answer = connect("admin").post("/api/admin/users", json={}, headers={"Origin": "http://autre-site.example"})
    assert answer.status_code == 403


def test_admin_changes_apply_immediately_and_are_audited(connect):
    boss, operator = connect("admin"), connect("operator")
    assert boss.post("/api/admin/users/operator", json={"active": False}).status_code == 200
    assert operator.get("/api/audit").status_code == 401
    assert connect().post("/api/auth/login", json={"username": "operator", "password": PASSWORD}).status_code == 401
    for change in ({"active": False}, {"role": "manager"}):
        assert boss.post("/api/admin/users/admin", json=change).status_code == 409
    new = {"username": "Lina", "name": "Lina", "role": "operator", "password": PASSWORD}
    assert boss.post("/api/admin/users", json={**new, "password": "court"}).status_code == 422
    assert boss.post("/api/admin/users", json=new).status_code == 201
    assert boss.post("/api/admin/users", json={**new, "username": "autre"}).status_code == 409
    page = boss.get("/api/admin/users").json()
    assert "password" not in page["users"][0]
    assert {user["username"] for user in page["users"] if user["connected"]} == {"admin"}
    assert page["activity"][0]["action"] == "Compte créé : Lina (operator)"
    assert ("Admin", "Compte désactivé : Operator") in [(event["author"], event["action"]) for event in page["events"]]
    details = [event["detail"] for event in connect("manager").get("/api/audit").json()["events"]]
    assert "Compte désactivé : Operator · par Admin" in details
