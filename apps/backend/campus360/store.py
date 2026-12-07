import hashlib
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from secrets import randbelow, token_urlsafe
from time import time

from pwdlib import PasswordHash

from .campus_settings import email_allowed, membership_rules, migrate_settings, workspace_presentation
from .academic import migrate_academic
from .departments import has_department_scope, migrate_departments
from .faculty import migrate_faculty
from .resources import migrate_resources
from .students import migrate_students
from .rbac import AuthorizationError, audit, effective_permissions, migrate

passwords = PasswordHash.recommended()
SESSION_DURATION = 12 * 60 * 60
RESET_DURATION = 10 * 60
RESET_MAIL_COOLDOWN = 60
RESET_CODE_ATTEMPTS = 5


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
                CREATE INDEX IF NOT EXISTS memberships_institution_role ON memberships(institution_id, role);
                CREATE TABLE IF NOT EXISTS sessions (
                    digest TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    expires_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
                CREATE TABLE IF NOT EXISTS session_institutions (
                    session_digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
                    institution_id INTEGER NOT NULL REFERENCES institutions(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS password_resets (
                    digest TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    created_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS password_resets_expiry ON password_resets(expires_at);
                CREATE TABLE IF NOT EXISTS password_reset_codes (
                    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                    code_hash TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS invitations (
                    id INTEGER PRIMARY KEY,
                    digest TEXT NOT NULL UNIQUE,
                    email TEXT NOT NULL,
                    institution_id INTEGER NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
                    role TEXT NOT NULL,
                    expires_at INTEGER NOT NULL,
                    used_at INTEGER,
                    revoked_at INTEGER
                );
                CREATE INDEX IF NOT EXISTS invitations_recipient
                    ON invitations(email, institution_id);
                CREATE TABLE IF NOT EXISTS access_requests (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL,
                    email TEXT NOT NULL,
                    institution_id INTEGER NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
                    status TEXT NOT NULL DEFAULT 'pending'
                        CHECK(status IN ('pending', 'sending', 'failed', 'approved', 'declined')),
                    created_at INTEGER NOT NULL,
                    invitation_id INTEGER REFERENCES invitations(id) ON DELETE SET NULL,
                    sending_at INTEGER,
                    UNIQUE(email, institution_id)
                );
                CREATE INDEX IF NOT EXISTS access_requests_queue
                    ON access_requests(institution_id, status, created_at);
                CREATE INDEX IF NOT EXISTS access_requests_recent
                    ON access_requests(institution_id, created_at DESC, id DESC);
            """)

            migrate(db)
            migrate_settings(db)
            migrate_departments(db)
            migrate_academic(db)
            migrate_students(db)
            migrate_faculty(db)
            migrate_resources(db)

    def find_user(self, email: str):
        with self.connect() as db:
            return db.execute(
                "SELECT id, email, name, password_hash FROM users WHERE email = ?",
                (email.strip().lower(),),
            ).fetchone()

    def create_session(self, user_id: int, password_hash: str, previous_token: str | None) -> str | None:
        token = token_urlsafe(32)
        now = int(time())
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute(
                "SELECT 1 FROM users WHERE id = ? AND password_hash = ?", (user_id, password_hash)
            ).fetchone():
                return None
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            if previous_token:
                db.execute("DELETE FROM sessions WHERE digest = ?", (token_digest(previous_token),))
            digest = token_digest(token)
            db.execute(
                "INSERT INTO sessions (digest, user_id, expires_at) VALUES (?, ?, ?)",
                (digest, user_id, now + SESSION_DURATION),
            )
            db.execute("""
                INSERT INTO session_institutions (session_digest, institution_id)
                SELECT ?, MIN(institution_id) FROM memberships WHERE user_id = ? AND suspended = 0 AND archived = 0 HAVING COUNT(*) = 1
            """, (digest, user_id))
        return token

    def resolve_session(self, token: str):
        with self.connect() as db:
            db.execute("BEGIN")
            user = db.execute("""
                SELECT users.id, users.name, users.email, session_institutions.institution_id AS selected
                FROM sessions JOIN users ON users.id = sessions.user_id
                LEFT JOIN session_institutions ON session_institutions.session_digest = sessions.digest
                WHERE sessions.digest = ? AND sessions.expires_at > ?
            """, (token_digest(token), int(time()))).fetchone()
            if user is None:
                return None
            memberships = db.execute("""
                SELECT institutions.id, institutions.name, memberships.role, COALESCE(roles.name, memberships.role) AS roleName
                FROM memberships JOIN institutions ON institutions.id = memberships.institution_id
                LEFT JOIN roles ON roles.id = memberships.role
                WHERE memberships.user_id = ? AND memberships.suspended = 0 AND memberships.archived = 0 ORDER BY institutions.name, institutions.id
            """, (user["id"],)).fetchall()
            memberships = [dict(row) for row in memberships]
            active = next((item for item in memberships if item["id"] == user["selected"]), None)
            if active is None and len(memberships) == 1:
                active = memberships[0]
            permissions = sorted(effective_permissions(db, user["id"], active["id"])) if active else []
            scoped_modules = ("departments", "academic", "students", "faculty", "resources")
            if active and any(f"{module}:read" not in permissions for module in scoped_modules) and has_department_scope(db, user["id"], active["id"]):
                permissions.extend(f"{module}:read_assigned" for module in scoped_modules if f"{module}:read" not in permissions)
            if active and active["role"] == "student" and db.execute(
                "SELECT 1 FROM students WHERE institution_id=? AND user_id=?", (active["id"], user["id"])
            ).fetchone():
                permissions.append("students:read_self")
            if active and active["role"] in {"faculty", "hod"} and db.execute(
                "SELECT 1 FROM faculty WHERE institution_id=? AND user_id=? AND status='active'", (active["id"], user["id"])
            ).fetchone():
                permissions.append("faculty:read_self")
            presentation = workspace_presentation(db, active["id"]) if active else None
        return {
            "presentation": presentation,
            "user": {key: user[key] for key in ("id", "name", "email")},
            "memberships": memberships,
            "activeInstitution": active,
            "permissions": permissions,
        }

    def select_institution(self, token: str, institution_id: int) -> bool:
        with self.connect() as db:
            result = db.execute("""
                INSERT INTO session_institutions (session_digest, institution_id)
                SELECT s.digest, m.institution_id FROM sessions s
                JOIN memberships m ON s.user_id = m.user_id
                WHERE s.digest = ? AND s.expires_at > ? AND m.institution_id = ? AND m.suspended = 0 AND m.archived = 0
                ON CONFLICT(session_digest) DO UPDATE SET institution_id = excluded.institution_id
            """, (token_digest(token), int(time()), institution_id))
            return result.rowcount == 1

    def revoke_session(self, token: str):
        with self.connect() as db:
            db.execute("DELETE FROM sessions WHERE digest = ?", (token_digest(token),))

    def issue_password_reset_code(self, email: str) -> tuple[str, str] | None:
        def eligible(db, now):
            return db.execute("""
                SELECT u.id FROM users u LEFT JOIN password_reset_codes c ON c.user_id = u.id
                WHERE u.email = ? AND (c.created_at IS NULL OR c.created_at <= ?)
            """, (email, now - RESET_MAIL_COOLDOWN)).fetchone()

        with self.connect() as db:
            if eligible(db, int(time())) is None:
                return None
        code = f"{randbelow(100_000_000):08d}"
        code_hash = passwords.hash(code)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            now = int(time())
            user = eligible(db, now)
            if user is None:
                return None
            db.execute("DELETE FROM password_reset_codes WHERE expires_at <= ?", (now,))
            db.execute("""
                INSERT INTO password_reset_codes (user_id, code_hash, created_at, expires_at)
                VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash,
                created_at = excluded.created_at, expires_at = excluded.expires_at, attempts = 0
            """, (user["id"], code_hash, now, now + RESET_DURATION))
        return code, code_hash

    def discard_password_reset_code(self, email: str, code_hash: str):
        with self.connect() as db:
            db.execute("""
                DELETE FROM password_reset_codes WHERE code_hash = ?
                AND user_id = (SELECT id FROM users WHERE email = ?)
            """, (code_hash, email))

    def verify_password_reset_code(self, email: str, code: str) -> str | None:
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            challenge = db.execute("""
                UPDATE password_reset_codes SET attempts = attempts + 1
                WHERE user_id = (SELECT id FROM users WHERE email = ?) AND expires_at > ? AND attempts < ?
                RETURNING user_id, code_hash
            """, (email, int(time()), RESET_CODE_ATTEMPTS)).fetchone()
        if challenge is None or not passwords.verify(code, challenge["code_hash"]):
            return None

        token = token_urlsafe(32)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            now = int(time())
            consumed = db.execute("""
                DELETE FROM password_reset_codes WHERE user_id = ? AND code_hash = ? AND expires_at > ?
            """, (challenge["user_id"], challenge["code_hash"], now))
            if consumed.rowcount != 1:
                return None
            db.execute("DELETE FROM password_resets WHERE expires_at <= ?", (now,))
            db.execute("""
                INSERT INTO password_resets (digest, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)
            """, (token_digest(token), challenge["user_id"], now, now + RESET_DURATION))
        return token

    def complete_password_reset(self, token: str, password: str) -> bool:
        digest = token_digest(token)
        query = "SELECT user_id FROM password_resets WHERE digest = ? AND expires_at > ?"
        with self.connect() as db:
            if db.execute(query, (digest, int(time()))).fetchone() is None:
                return False

        hashed = passwords.hash(password)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            reset = db.execute(query, (digest, int(time()))).fetchone()
            if reset is None:
                return False
            user_id = reset["user_id"]
            db.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hashed, user_id))
            db.execute("DELETE FROM password_resets WHERE user_id = ?", (user_id,))
            db.execute("DELETE FROM password_reset_codes WHERE user_id = ?", (user_id,))
            db.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        return True

    def issue_invitation(self, email: str, institution: str, role: str, duration: int):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            target = db.execute("SELECT id FROM institutions WHERE name = ?", (institution,)).fetchone()
            if target is None:
                raise ValueError("Institution does not exist.")
            if db.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
                raise ValueError("This flow only supports new accounts.")
            return self._new_invitation(db, email, target["id"], role, duration)

    @staticmethod
    def _new_invitation(db, email: str, institution_id: int, role: str, duration: int | None):
        token = token_urlsafe(32)
        now = int(time())
        status, policy = membership_rules(db, institution_id)
        if status != "active" or not email_allowed(policy, email):
            raise AuthorizationError("Institution policy does not allow this invitation.", 409)
        db.execute("""
            UPDATE invitations SET revoked_at = ?
            WHERE email = ? AND institution_id = ? AND used_at IS NULL AND revoked_at IS NULL
        """, (now, email, institution_id))
        invitation = db.execute("""
            INSERT INTO invitations (digest, email, institution_id, role, expires_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (token_digest(token), email, institution_id, role, now + (duration if duration is not None else policy.invitationHours * 3600), now))
        return invitation.lastrowid, token

    def revoke_invitation(self, invitation_id: int) -> bool:
        with self.connect() as db:
            updated = db.execute("""
                UPDATE invitations SET revoked_at = ?
                WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL
            """, (int(time()), invitation_id))
            return updated.rowcount == 1

    def accept_invitation(self, token: str, name: str, password: str) -> bool:
        digest = token_digest(token)
        query = """
            SELECT email, institution_id, role FROM invitations
            WHERE digest = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
        """
        with self.connect() as db:
            if db.execute(query, (digest, int(time()))).fetchone() is None:
                return False

        hashed = passwords.hash(password)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            now = int(time())
            invitation = db.execute(query, (digest, now)).fetchone()
            if invitation is None:
                return False
            user = db.execute("""
                INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)
                ON CONFLICT(email) DO NOTHING
            """, (invitation["email"], name, hashed))
            if user.rowcount != 1:
                return False
            db.execute("""
                INSERT INTO memberships (user_id, institution_id, role, joined_at) VALUES (?, ?, ?, ?)
            """, (user.lastrowid, invitation["institution_id"], invitation["role"], now))
            audit(db, user.lastrowid, invitation["institution_id"], "member.joined", str(user.lastrowid))
            db.execute("UPDATE invitations SET used_at = ? WHERE digest = ?", (now, digest))
            db.execute("""
                UPDATE access_requests SET status = 'approved'
                WHERE invitation_id = (SELECT id FROM invitations WHERE digest = ?)
                    AND status IN ('sending', 'failed')
            """, (digest,))
        return True

    def request_access(self, name: str, email: str, institution: str):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            rows = db.execute("SELECT id FROM institutions WHERE name = ? COLLATE NOCASE LIMIT 2", (institution,)).fetchall()
            if len(rows) != 1:
                return
            status, policy = membership_rules(db, rows[0]["id"])
            if status != "active" or not policy.accessRequestsEnabled or not email_allowed(policy, email):
                return
            db.execute("""
                INSERT INTO access_requests (name, email, institution_id, created_at)
                SELECT ?, ?, id, ? FROM institutions
                WHERE name = ? COLLATE NOCASE
                    AND (SELECT COUNT(*) FROM institutions WHERE name = ? COLLATE NOCASE) = 1
                    AND NOT EXISTS (SELECT 1 FROM users WHERE email = ?)
                    AND (SELECT COUNT(*) FROM access_requests
                         WHERE institution_id = institutions.id AND created_at >= ?) < 30
                ON CONFLICT(email, institution_id) DO NOTHING
            """, (name, email, int(time()), institution, institution, email, int(time()) - 60))

    def administrator_dashboard(self, actor_id: int, institution_id: int):
        seconds_per_day = 86_400
        now = int(time())
        today = now // seconds_per_day
        first_day = today - 60
        with self.connect() as db:
            db.execute("BEGIN")
            permissions = effective_permissions(db, actor_id, institution_id)
            if "dashboard:read" not in permissions:
                return None
            department_count = db.execute("""
                SELECT COUNT(*) FROM departments WHERE institution_id = ? AND status = 'active'
            """, (institution_id,)).fetchone()[0] if "departments:read" in permissions else None

            roles = db.execute("""
                SELECT COALESCE(r.name, m.role) AS role, COUNT(*) AS count
                FROM memberships m LEFT JOIN roles r ON r.id = m.role
                WHERE m.institution_id = ? AND m.archived = 0 GROUP BY m.role ORDER BY count DESC, role
            """, (institution_id,)).fetchall()
            states = db.execute("""
                SELECT COUNT(*) FILTER (WHERE archived = 0 AND suspended = 0) AS active,
                    COUNT(*) FILTER (WHERE archived = 0 AND suspended = 1) AS suspended,
                    COUNT(*) FILTER (WHERE joined_at IS NULL AND archived = 0) AS unknown
                FROM memberships WHERE institution_id = ?
            """, (institution_id,)).fetchone()
            growth = dict(db.execute("""
                SELECT joined_at / 86400, COUNT(*) FROM memberships
                WHERE institution_id = ? AND joined_at BETWEEN ? AND ?
                GROUP BY joined_at / 86400
            """, (institution_id, first_day * seconds_per_day, today * seconds_per_day - 1)))
            requests = db.execute("""
                SELECT status, COUNT(*) AS count FROM access_requests
                WHERE institution_id = ? AND status IN ('pending', 'sending', 'failed', 'approved')
                GROUP BY status
            """, (institution_id,)).fetchall()
            recent = db.execute("""
                SELECT id, name, email, status, created_at AS createdAt
                FROM access_requests WHERE institution_id = ? ORDER BY created_at DESC, id DESC LIMIT 5
            """, (institution_id,)).fetchall() if "access_requests:read" in permissions else []
            activity = db.execute("""
                SELECT created_at / 86400 AS day, status, COUNT(*) AS count
                FROM access_requests
                WHERE institution_id = ? AND created_at BETWEEN ? AND ?
                GROUP BY day, status
            """, (institution_id, first_day * seconds_per_day, today * seconds_per_day - 1)).fetchall()

        counts = {row["status"]: row["count"] for row in requests}
        daily_counts = {}
        for row in activity:
            daily_counts.setdefault(row["day"], {})[row["status"]] = row["count"]
        return {
            "memberCount": sum(row["count"] for row in roles),
            "activeDepartmentCount": department_count,
            "activeMemberCount": states["active"],
            "suspendedMemberCount": states["suspended"],
            "unknownJoinDates": states["unknown"],
            "memberGrowth": [{"date": day * seconds_per_day, "count": growth.get(day, 0)}
                             for day in range(first_day, today)],
            "openRequestCount": sum(counts.get(status, 0) for status in ("pending", "sending", "failed")),
            "approvedRequestCount": counts.get("approved", 0),
            "failedRequestCount": counts.get("failed", 0),
            "roles": [dict(row) for row in roles],
            "recentRequests": [dict(row) for row in recent],
            "requestActivity": [
                {"date": day * seconds_per_day, "statuses": daily_counts.get(day, {})}
                for day in range(first_day, today)
            ],
        }

    def member_directory(self, actor_id: int, institution_id: int, search: str, page: int,
                         role: str = "", sort: str = "name", direction: str = "asc", status: str = "",
                         joined_from: int | None = None, joined_to: int | None = None):
        column = {"name": "COALESCE(m.display_name, u.name)", "email": "u.email", "role": "m.role", "joined": "m.joined_at"}[sort]
        order = "DESC" if direction == "desc" else "ASC"
        params = (institution_id, status, status, role, role, search, search, search, joined_from, joined_from, joined_to, joined_to)
        query = """
            FROM memberships m JOIN users u ON u.id = m.user_id
            LEFT JOIN roles r ON r.id = m.role
            WHERE m.institution_id = ? AND (? = '' OR CASE WHEN m.archived THEN 'archived' WHEN m.suspended THEN 'suspended' ELSE 'active' END = ?)
            AND (? = '' OR m.role = ?) AND (instr(lower(COALESCE(m.display_name, u.name)), lower(?)) > 0 OR instr(lower(u.email), lower(?)) > 0
                OR instr(lower(COALESCE(r.name, m.role)), lower(?)) > 0)
            AND (? IS NULL OR m.joined_at >= ?) AND (? IS NULL OR m.joined_at < ?)
        """
        with self.connect() as db:
            db.execute("BEGIN")
            if "members:read" not in effective_permissions(db, actor_id, institution_id):
                raise AuthorizationError("Member directory access required.")
            total = db.execute("SELECT COUNT(*) " + query, params).fetchone()[0]
            rows = db.execute(
                "SELECT u.id, COALESCE(m.display_name, u.name) AS name, u.email, m.role, m.suspended, m.archived, m.joined_at AS joinedAt, COALESCE(r.name, m.role) AS roleName " + query
                + f" ORDER BY {column} COLLATE NOCASE {order}, u.id LIMIT 10 OFFSET ?",
                (*params, (page - 1) * 10),
            ).fetchall()
            roles = db.execute("""
                SELECT DISTINCT m.role, COALESCE(r.name, m.role) AS name
                FROM memberships m LEFT JOIN roles r ON r.id = m.role
                WHERE m.institution_id = ? ORDER BY name
            """, (institution_id,)).fetchall()
        return {"institutionId": institution_id, "total": total, "members": [dict(row) for row in rows],
                "roles": [row["role"] for row in roles],
                "roleNames": {row["role"]: row["name"] for row in roles}}

    def access_queue(self, actor_id: int, institution_id: int):
        with self.connect() as db:
            db.execute("BEGIN")
            if "access_requests:read" not in effective_permissions(db, actor_id, institution_id):
                raise AuthorizationError("Access queue permission required.")
            rows = db.execute("""
                SELECT r.id, r.name, r.email, i.name AS institution, r.status, r.created_at,
                       v.role AS previous_role
                FROM access_requests r JOIN institutions i ON i.id = r.institution_id
                LEFT JOIN invitations v ON r.invitation_id = v.id
                WHERE r.institution_id = ?
                    AND r.status IN ('pending', 'sending', 'failed')
                ORDER BY r.created_at, r.id LIMIT 100
            """, (institution_id,)).fetchall()
        return [dict(row) for row in rows]

    def review_access(self, actor_id: int, institution_id: int, request_id: int, role: str | None, reason: str | None = None):
        """Return a delivery job, or None when the request could not be reviewed."""
        now = int(time())
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            required = "access_requests:reject" if role is None else "access_requests:approve"
            if required not in effective_permissions(db, actor_id, institution_id):
                raise AuthorizationError("Access review permission required.")
            item = db.execute("""
                SELECT r.*, i.name AS institution FROM access_requests r
                JOIN institutions i ON i.id = r.institution_id
                WHERE r.id = ? AND r.institution_id = ?
                    AND (r.status IN ('pending', 'failed') OR (r.status = 'sending' AND r.sending_at <= ?))
            """, (request_id, institution_id, now - 120)).fetchone()
            if item is None:
                return None
            if role is None:
                db.execute("UPDATE access_requests SET status = 'declined', reviewer_id = ?, reviewed_at = ?, rejection_reason = ? WHERE id = ?", (actor_id, now, reason, request_id))
                db.execute("""
                    UPDATE invitations SET revoked_at = ?
                    WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL
                """, (now, item["invitation_id"]))
                audit(db, actor_id, institution_id, "access_request.declined", str(request_id))
                return {}
            if db.execute("SELECT 1 FROM users WHERE email = ?", (item["email"],)).fetchone():
                return None
            if db.execute("""
                SELECT 1 FROM invitations WHERE institution_id = ? AND email = ? AND id <> COALESCE(?, 0)
                AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
            """, (institution_id, item["email"], item["invitation_id"], now)).fetchone():
                raise AuthorizationError("An active invitation already exists for this applicant.", 409)
            if db.execute("SELECT COUNT(*) FROM invitations WHERE institution_id = ? AND created_at >= ?",
                          (institution_id, now - 60)).fetchone()[0] >= 30:
                raise AuthorizationError("Invitation limit reached. Try again in a minute.", 429)
            invitation_id, token = self._new_invitation(db, item["email"], item["institution_id"], role, None)
            db.execute("""
                UPDATE access_requests SET status = 'sending', invitation_id = ?, sending_at = ?, reviewer_id = ?, reviewed_at = ? WHERE id = ?
            """, (invitation_id, now, actor_id, now, request_id))
            audit(db, actor_id, institution_id, "access_request.approval_requested", str(request_id), {"role": role})
        return {"invitation_id": invitation_id, "token": token, "email": item["email"], "institution": item["institution"]}

    def finish_access_delivery(self, request_id: int, invitation_id: int, actor: int, institution: int, *, sent: bool):
        with self.connect() as db:
            updated = db.execute("""
                UPDATE access_requests SET status = ?
                WHERE id = ? AND institution_id = ? AND invitation_id = ? AND status = 'sending'
            """, ("approved" if sent else "failed", request_id, institution, invitation_id))
            if updated.rowcount:
                audit(db, actor, institution, "access_request.approved" if sent else "access_request.delivery_failed", str(request_id))
