"""Gestion des comptes et état des services, réservés à l'administration."""

import json
import os
import time
from contextlib import closing
from datetime import UTC, datetime, timedelta
from urllib.request import urlopen

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from src.agents.config import AGENT_MODEL, OLLAMA_HOST
from src.api import auth
from src.api.airflow_recovery import AirflowUnavailable, airflow_request
from src.api.auth import Admin, DisplayName, Password, Role, Username
from src.api.governance import LAUNCH_TITLES

MODEL = auth.ROOT / "data" / "prediction" / "xgb_detection" / "airflow_xgb.json"
ACTIVITY_DAYS = 14
router = APIRouter(prefix="/api/admin", dependencies=[Depends(auth.allow("admin"))])


class NewUser(BaseModel):
    username: Username
    name: DisplayName
    role: Role
    password: Password


class UserChange(BaseModel):
    role: Role | None = None
    active: bool | None = None
    password: Password | None = None


@router.get("/users")
def users() -> dict:
    with closing(auth.open_accounts()) as database:
        rows = database.execute("""
            SELECT username, name, role, active, created_at,
                EXISTS (SELECT 1 FROM sessions WHERE username = users.username AND expires_at > ?) AS connected,
                (SELECT COUNT(*) FROM launches WHERE username = users.username) AS launches
            FROM users ORDER BY name
        """, (time.time(),)).fetchall()
        # Un jour de marge : l'écran découpe les jours à l'heure locale.
        since = (datetime.now(UTC) - timedelta(days=ACTIVITY_DAYS + 1)).isoformat()
        changes = database.execute(
            "SELECT author, action, created_at FROM account_events WHERE created_at >= ?", (since,)).fetchall()
        events = database.execute(
            "SELECT id, author, action, created_at FROM account_events ORDER BY id DESC LIMIT 200").fetchall()
        runs = database.execute("SELECT name, kind, created_at FROM launches WHERE created_at >= ?", (since,)).fetchall()
    activity = [
        {"at": row["created_at"], "author": row["author"], "action": row["action"], "kind": "account"} for row in changes
    ] + [
        {"at": row["created_at"], "author": row["name"], "action": LAUNCH_TITLES.get(row["kind"], "Exécution lancée"),
         "kind": "launch"} for row in runs
    ]
    return {
        "users": [{**dict(row), "active": bool(row["active"]), "connected": bool(row["connected"])} for row in rows],
        "events": [dict(event) for event in events],
        "activity": sorted(activity, key=lambda event: event["at"], reverse=True),
    }


@router.post("/users", status_code=201)
def add_user(new: NewUser, admin: Admin) -> dict:
    try:
        auth.create_user(new.username, new.name, new.role, new.password, admin.name)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return users()


@router.post("/users/{username}")
def change_user(username: str, change: UserChange, admin: Admin) -> dict:
    if username == admin.username and (change.role is not None or change.active is not None):
        raise HTTPException(409, "Tu ne peux pas changer ton propre rôle ni désactiver ton compte.")
    with closing(auth.open_accounts()) as database, database:
        row = database.execute("SELECT name FROM users WHERE username = ?", (username,)).fetchone()
        if row is None:
            raise HTTPException(404, "Compte introuvable.")
        if change.role is not None:
            database.execute("UPDATE users SET role = ? WHERE username = ?", (change.role, username))
            auth.record_event(database, admin.name, f"Rôle modifié : {row['name']} ({change.role})")
        if change.active is not None:
            database.execute("UPDATE users SET active = ? WHERE username = ?", (change.active, username))
            auth.record_event(database, admin.name,
                              f"Compte {'réactivé' if change.active else 'désactivé'} : {row['name']}")
        if change.password is not None:
            database.execute("UPDATE users SET password = ? WHERE username = ?",
                             (auth.hash_password(change.password), username))
            auth.record_event(database, admin.name, f"Mot de passe remplacé : {row['name']}")
        # Les sessions déjà ouvertes ne survivent pas au changement.
        database.execute("DELETE FROM sessions WHERE username = ?", (username,))
    return users()


def airflow_status() -> tuple[bool, str]:
    try:
        health = airflow_request(auth.ROOT, "health")
    except (AirflowUnavailable, OSError, ValueError) as exc:
        return False, str(exc) if isinstance(exc, AirflowUnavailable) else "Airflow ne répond pas."
    if (health.get("scheduler") or {}).get("status") != "healthy":
        return False, "Le planificateur Airflow est arrêté."
    return True, "Planificateur actif."


def ollama_status() -> tuple[bool, str]:
    try:
        with urlopen(f"{OLLAMA_HOST.rstrip('/')}/api/tags", timeout=4) as response:
            installed = {model["name"] for model in json.load(response)["models"]}
    except (OSError, ValueError, KeyError):
        return False, "Ollama ne répond pas."
    wanted = {AGENT_MODEL, os.getenv("PREVYN_HANDOFF_MODEL") or "qwen2.5:1.5b"}
    if missing := sorted(name for name in wanted if name not in installed and f"{name}:latest" not in installed):
        return False, f"Modèle à installer : {', '.join(missing)}."
    return True, f"Modèles prêts : {', '.join(sorted(wanted))}."


def model_status() -> tuple[bool, str]:
    return (True, "Modèle XGBoost disponible.") if MODEL.is_file() else (False, "Modèle XGBoost introuvable.")


@router.get("/services")
def services() -> dict:
    checks = {"Airflow": airflow_status, "Ollama": ollama_status, "Prédiction ML": model_status}
    results = {name: check() for name, check in checks.items()}
    return {"services": [{"name": name, "ok": ok, "detail": detail} for name, (ok, detail) in results.items()]}
