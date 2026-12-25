"""Comptes locaux, sessions et droits de ReFlow."""

import hashlib
import hmac
import secrets
import sqlite3
import time
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, StringConstraints

ROOT = Path(__file__).resolve().parents[2]
AUTH_DB = ROOT / "data" / "reflow_accounts.sqlite"
COOKIE = "reflow_session"
SESSION_SECONDS = 8 * 3600
MAX_FAILURES = 5
LOCK_SECONDS = 300
OPEN_PATHS = {"/api/auth/login", "/api/auth/me"}
# Moindre privilège : hors comptes et services, l'admin lit seulement le journal d'audit,
# que la page construit à partir de ces deux adresses.
ADMIN_PATHS = ("/api/admin/", "/api/auth/")
JOURNAL_PATHS = {"/api/audit", "/api/airflow/executions"}

Role = Literal["operator", "manager", "admin"]
Username = Annotated[str, StringConstraints(
    strip_whitespace=True, to_lower=True, pattern=r"^[a-zA-Z0-9._-]+$", min_length=3, max_length=40,
)]
DisplayName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Password = Annotated[str, StringConstraints(min_length=10, max_length=200)]

router = APIRouter(prefix="/api/auth")
failures: dict[str, tuple[int, float]] = {}


class User(BaseModel):
    username: str
    name: str
    role: Role


class Credentials(BaseModel):
    username: str
    password: Annotated[str, StringConstraints(max_length=200)]


def now() -> str:
    return datetime.now(UTC).isoformat()


def open_accounts() -> sqlite3.Connection:
    AUTH_DB.parent.mkdir(parents=True, exist_ok=True)
    database = sqlite3.connect(AUTH_DB)
    database.row_factory = sqlite3.Row
    try:
        database.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                username TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, role TEXT NOT NULL,
                password TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY, username TEXT NOT NULL, expires_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS launches (
                run_id TEXT PRIMARY KEY, kind TEXT NOT NULL, username TEXT NOT NULL, name TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS account_events (
                id INTEGER PRIMARY KEY, author TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL
            );
        """)
    except sqlite3.Error:
        database.close()
        raise
    return database


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**15, r=8, p=1, maxmem=2**26)
    return f"{salt.hex()}:{digest.hex()}"


def password_matches(password: str, stored: str) -> bool:
    return hmac.compare_digest(hash_password(password, bytes.fromhex(stored.split(":")[0])), stored)


# Comparé quand le compte n'existe pas : la réponse prend le même temps.
UNKNOWN_PASSWORD = hash_password(secrets.token_hex())


def token_key(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_user(username: str, name: str, role: Role, password: str, author: str) -> None:
    with closing(open_accounts()) as database, database:
        try:
            database.execute("INSERT INTO users VALUES (?, ?, ?, ?, 1, ?)",
                             (username, name, role, hash_password(password), now()))
        except sqlite3.IntegrityError as exc:
            raise ValueError("Cet identifiant ou ce nom est déjà utilisé.") from exc
        record_event(database, author, f"Compte créé : {name} ({role})")


def record_event(database: sqlite3.Connection, author: str, action: str) -> None:
    database.execute("INSERT INTO account_events (author, action, created_at) VALUES (?, ?, ?)",
                     (author, action, now()))


def session_user(request: Request) -> User | None:
    token = request.cookies.get(COOKIE)
    if not token or not AUTH_DB.is_file():
        return None
    with closing(open_accounts()) as database:
        row = database.execute("""
            SELECT username, name, role FROM users JOIN sessions USING (username)
            WHERE token = ? AND expires_at > ? AND active = 1
        """, (token_key(token), time.time())).fetchone()
    return User(**row) if row else None


def current_user(request: Request) -> User:
    user = session_user(request)
    if user is None:
        raise HTTPException(401, "Connecte-toi pour continuer.")
    return user


def protect(request: Request) -> None:
    """Appliqué à toute l'API : sans session, seule la connexion est accessible."""
    origin = request.headers.get("origin")
    if request.method != "GET" and origin and urlsplit(origin).netloc != request.headers.get("host"):
        raise HTTPException(403, "Demande refusée : elle vient d’un autre site.")
    if request.url.path not in OPEN_PATHS:
        user = current_user(request)
        path = request.url.path
        if user.role == "admin" and not path.startswith(ADMIN_PATHS) and path not in JOURNAL_PATHS:
            raise HTTPException(403, "L’admin gère les comptes et lit le journal, sans accès aux clôtures.")


def allow(*roles: Role):
    def check(user: Annotated[User, Depends(current_user)]) -> User:
        if user.role not in roles:
            raise HTTPException(403, "Ton rôle ne permet pas cette action.")
        return user
    return check


Operator = Annotated[User, Depends(allow("operator", "manager"))]
Manager = Annotated[User, Depends(allow("manager"))]
Admin = Annotated[User, Depends(allow("admin"))]


@router.post("/login")
def login(credentials: Credentials, request: Request, response: Response) -> User:
    username = credentials.username.strip().lower()
    count, last = failures.get(username, (0, 0.0))
    if time.monotonic() - last > LOCK_SECONDS:
        count = 0
    if count >= MAX_FAILURES:
        raise HTTPException(429, "Trop d’essais. Attends cinq minutes avant de réessayer.")
    with closing(open_accounts()) as database, database:
        row = database.execute("SELECT * FROM users WHERE username = ? AND active = 1", (username,)).fetchone()
        valid = password_matches(credentials.password, row["password"] if row else UNKNOWN_PASSWORD)
        if not row or not valid:
            if len(failures) > 1000:
                failures.clear()
            failures[username] = (count + 1, time.monotonic())
            raise HTTPException(401, "Identifiant ou mot de passe incorrect.")
        failures.pop(username, None)
        token = secrets.token_urlsafe(32)
        database.execute("DELETE FROM sessions WHERE expires_at <= ?", (time.time(),))
        database.execute("INSERT INTO sessions VALUES (?, ?, ?)",
                         (token_key(token), username, time.time() + SESSION_SECONDS))
    response.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True, samesite="strict",
                        secure=request.url.scheme == "https")
    return User(username=row["username"], name=row["name"], role=row["role"])


@router.post("/logout")
def logout(request: Request, response: Response) -> dict:
    with closing(open_accounts()) as database, database:
        database.execute("DELETE FROM sessions WHERE token = ?", (token_key(request.cookies[COOKIE]),))
    response.delete_cookie(COOKIE)
    return {"user": None}


@router.get("/me")
def me(request: Request) -> dict:
    return {"user": session_user(request)}


def team_members() -> list[str]:
    """Personnes à qui un incident peut être attribué."""
    if not AUTH_DB.is_file():
        return []
    with closing(open_accounts()) as database:
        return [row["name"] for row in database.execute(
            "SELECT name FROM users WHERE active = 1 AND role != 'admin' ORDER BY name")]


def record_launch(run_id: str, kind: str, user: User) -> None:
    with closing(open_accounts()) as database, database:
        database.execute("INSERT OR IGNORE INTO launches VALUES (?, ?, ?, ?, ?)",
                         (run_id, kind, user.username, user.name, now()))


def launches() -> dict[str, dict]:
    if not AUTH_DB.is_file():
        return {}
    with closing(open_accounts()) as database:
        return {row["run_id"]: dict(row) for row in database.execute("SELECT * FROM launches")}


def require_second_person(run_id: str, user: User) -> None:
    """Double contrôle : la personne qui teste un correctif ne peut pas approuver sa reprise."""
    launch = launches().get(run_id)
    if launch is None:
        raise HTTPException(409, "L’auteur de ce test est inconnu. Relance le test depuis ReFlow avant d’approuver.")
    if launch["username"] == user.username:
        raise HTTPException(403, "Tu as lancé ce test. Une autre personne responsable doit approuver la reprise.")
