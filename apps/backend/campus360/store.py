import hashlib
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from secrets import token_urlsafe
from time import time

from pwdlib import PasswordHash

passwords = PasswordHash.recommended()
SESSION_DURATION = 12 * 60 * 60


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class AuthStore:
    def __init__(self, path: Path):
        self.path = path

    @contextmanager
    def connect(self):
        connection = sqlite3.connect(self.path, timeout=5)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def initialize(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY,
                    email TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    password_hash TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS institutions (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL UNIQUE
                );
                CREATE TABLE IF NOT EXISTS memberships (
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    institution_id INTEGER NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
                    role TEXT NOT NULL,
                    PRIMARY KEY (user_id, institution_id)
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    digest TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    expires_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
            """)

    def find_user(self, email: str):
        with self.connect() as db:
            return db.execute(
                "SELECT id, email, name, password_hash FROM users WHERE email = ?",
                (email.strip().lower(),),
            ).fetchone()

    def create_session(self, user_id: int, previous_token: str | None) -> str:
        token = token_urlsafe(32)
        now = int(time())
        with self.connect() as db:
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            if previous_token:
                db.execute("DELETE FROM sessions WHERE digest = ?", (token_digest(previous_token),))
            db.execute(
                "INSERT INTO sessions (digest, user_id, expires_at) VALUES (?, ?, ?)",
                (token_digest(token), user_id, now + SESSION_DURATION),
            )
        return token

    def resolve_session(self, token: str):
        with self.connect() as db:
            user = db.execute("""
                SELECT users.id, users.name, users.email
                FROM sessions JOIN users ON users.id = sessions.user_id
                WHERE sessions.digest = ? AND sessions.expires_at > ?
            """, (token_digest(token), int(time()))).fetchone()
            if user is None:
                return None
            memberships = db.execute("""
                SELECT institutions.id, institutions.name, memberships.role
                FROM memberships JOIN institutions ON institutions.id = memberships.institution_id
                WHERE memberships.user_id = ? ORDER BY institutions.name, institutions.id
            """, (user["id"],)).fetchall()
        return {"user": dict(user), "memberships": [dict(row) for row in memberships]}

    def revoke_session(self, token: str):
        with self.connect() as db:
            db.execute("DELETE FROM sessions WHERE digest = ?", (token_digest(token),))
