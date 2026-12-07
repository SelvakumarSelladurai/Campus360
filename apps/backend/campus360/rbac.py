import json
from time import time
from uuid import uuid4

PERMISSIONS = {
    "dashboard:read": "View institution analytics",
    "members:read": "View the member directory",
    "members:update": "Assign member roles and change membership status",
    "members:invite": "Issue and manage institution invitations",
    "access_requests:read": "View the access request queue",
    "access_requests:approve": "Approve access requests",
    "access_requests:reject": "Decline access requests",
    "roles:manage": "Manage custom roles and inspect assignments",
    "permissions:manage": "Configure permissions for custom roles",
    "settings:read": "View institution settings",
    "settings:update": "Change institution settings and branding",
    "departments:read": "Read all departments in this institution",
    "departments:create": "Create departments",
    "departments:update": "Edit, activate or deactivate departments",
    "departments:archive": "Archive departments",
    "departments:assign_hod": "Assign or remove a department head",
    "departments:manage_members": "Manage department assignments",
    "academic:read": "Read institution academic structure",
    **{f"academic:{resource}_manage": f"Manage academic {resource}" for resource in (
        "degrees", "programs", "subjects", "regulations", "curricula", "batches", "sections", "events", "periods",
    )},
    "academic:curricula_publish": "Publish and archive curriculum revisions",
    "students:read": "View the institution student directory and academic records",
    "students:personal_read": "View student contact details, guardians, and account information",
    "students:create": "Admit students",
    "students:update": "Update student profiles",
    "students:enroll": "Enroll students and manage lifecycle status",
    "students:transfer": "Transfer students between sections or programs",
    "students:promote": "Advance students to the next semester",
    "students:archive": "Archive withdrawn or graduated students",
    "students:accounts_manage": "Link institutional student accounts",
    "students:import": "Bulk admit students from CSV",
    "students:export": "Export restricted student directory fields",
    "faculty:read": "View institution faculty and teaching offerings",
    "faculty:personal_read": "View faculty contact and employment profile details",
    "faculty:create": "Onboard faculty",
    "faculty:update": "Edit faculty profiles and workload limits",
    "faculty:assign_departments": "Transfer faculty or change employment status",
    "faculty:archive": "Archive inactive faculty",
    "faculty:configure": "Configure employment options",
    "faculty:teaching_manage": "Manage academic subject offerings and teaching assignments",
    "faculty:accounts_manage": "Link institutional faculty accounts",
    "faculty:availability_manage": "Manage faculty availability windows",
    "faculty:import": "Import faculty from CSV",
    "faculty:export": "Export restricted faculty directory fields",
    "resources:read": "View institution classrooms and facilities",
    "resources:manage_facilities": "Create and edit buildings and floors",
    "resources:manage_rooms": "Create, edit, and deactivate rooms",
    "resources:manage_eligibility": "Allocate rooms and manage eligibility restrictions",
    "resources:manage_equipment": "Manage room equipment",
    "resources:manage_availability": "Manage room availability rules",
    "resources:manage_maintenance": "Schedule or cancel room maintenance and closures",
    "resources:configure": "Configure institution room types",
    "resources:archive": "Archive inactive rooms",
    "resources:import": "Import rooms from CSV",
    "resources:export": "Export a restricted room directory",
    "audit_logs:read": "View institution audit logs",
}
DELEGATABLE = frozenset(PERMISSIONS) - {
    "roles:manage", "permissions:manage", "members:update", "members:invite", "settings:update",
    "departments:assign_hod", "departments:manage_members", "departments:archive",
    "academic:curricula_publish", "academic:periods_manage",
    "students:personal_read", "students:archive", "students:accounts_manage", "students:import", "students:export",
    "faculty:personal_read", "faculty:archive", "faculty:configure", "faculty:accounts_manage", "faculty:import", "faculty:export",
    "resources:archive", "resources:configure", "resources:import", "resources:export",
}
SYSTEM_ROLES = {
    "super_admin": "Super Admin",
    "administrator": "Campus Admin",
    "principal": "Principal",
    "hod": "Head of Department",
    "faculty": "Faculty",
    "student": "Student",
    "staff": "Staff",
    "parent": "Parent",
}
MANAGEMENT = ("roles:manage", "permissions:manage")


class AuthorizationError(Exception):
    def __init__(self, message: str, status: int = 403):
        super().__init__(message)
        self.status = status


def migrate(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS roles (
            id TEXT PRIMARY KEY,
            institution_id INTEGER REFERENCES institutions(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            version INTEGER NOT NULL DEFAULT 1
        );
        CREATE UNIQUE INDEX IF NOT EXISTS roles_institution_name
            ON roles(institution_id, name COLLATE NOCASE);
        CREATE TABLE IF NOT EXISTS permissions (
            id TEXT PRIMARY KEY,
            description TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS role_permissions (
            role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
            permission_id TEXT NOT NULL REFERENCES permissions(id),
            PRIMARY KEY (role_id, permission_id)
        );
        CREATE TABLE IF NOT EXISTS audit_logs (
            id INTEGER PRIMARY KEY,
            institution_id INTEGER NOT NULL REFERENCES institutions(id) ON DELETE RESTRICT,
            actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            action TEXT NOT NULL,
            resource TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            details TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX IF NOT EXISTS audit_logs_institution ON audit_logs(institution_id, id DESC);
    """)
    db.execute("BEGIN IMMEDIATE")
    additions = {
        "memberships": {
            "suspended": "INTEGER NOT NULL DEFAULT 0 CHECK (suspended IN (0, 1))",
            "archived": "INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))",
            "joined_at": "INTEGER",
            "display_name": "TEXT",
        },
        "invitations": {"created_at": "INTEGER", "delivery": "TEXT", "replaces_id": "INTEGER REFERENCES invitations(id)"},
        "access_requests": {
            "reviewer_id": "INTEGER REFERENCES users(id)", "reviewed_at": "INTEGER", "rejection_reason": "TEXT",
        },
    }
    for table, fields in additions.items():
        columns = {row["name"] for row in db.execute(f"PRAGMA table_info({table})")}
        for column, definition in fields.items():
            if column not in columns:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    db.execute("CREATE INDEX IF NOT EXISTS invitations_institution_recipient ON invitations(institution_id, email, id DESC)")
    db.execute("CREATE INDEX IF NOT EXISTS memberships_institution_joined ON memberships(institution_id, joined_at)")
    db.executemany("INSERT OR IGNORE INTO permissions VALUES (?, ?)", PERMISSIONS.items())
    db.executemany("INSERT OR IGNORE INTO roles (id, name) VALUES (?, ?)", SYSTEM_ROLES.items())
    db.executemany("INSERT OR IGNORE INTO role_permissions VALUES (?, ?)", [
        (role, permission) for role in ("administrator", "super_admin") for permission in PERMISSIONS
    ])
    db.execute("""
        CREATE TRIGGER IF NOT EXISTS memberships_valid_role_insert BEFORE INSERT ON memberships
        WHEN NOT EXISTS (SELECT 1 FROM roles WHERE id = NEW.role
            AND (institution_id IS NULL OR institution_id = NEW.institution_id))
        BEGIN SELECT RAISE(ABORT, 'Invalid institution role'); END
    """)
    db.execute("""
        CREATE TRIGGER IF NOT EXISTS memberships_valid_role_update BEFORE UPDATE OF role, institution_id ON memberships
        WHEN NOT EXISTS (SELECT 1 FROM roles WHERE id = NEW.role
            AND (institution_id IS NULL OR institution_id = NEW.institution_id))
        BEGIN SELECT RAISE(ABORT, 'Invalid institution role'); END
    """)
    db.execute("""
        CREATE TRIGGER IF NOT EXISTS roles_require_unassigned BEFORE DELETE ON roles
        WHEN EXISTS (SELECT 1 FROM memberships WHERE role = OLD.id)
        BEGIN SELECT RAISE(ABORT, 'Role is in use'); END
    """)


def effective_permissions(db, user: int, institution: int) -> set[str]:
    return {row[0] for row in db.execute("""
        SELECT rp.permission_id FROM memberships m JOIN roles r ON r.id = m.role
        JOIN role_permissions rp ON rp.role_id = r.id
        WHERE m.user_id = ? AND m.institution_id = ? AND m.suspended = 0 AND m.archived = 0
            AND (r.institution_id IS NULL OR r.institution_id = m.institution_id)
    """, (user, institution))}


def audit(db, actor: int, institution: int, action: str, resource: str, details=None):
    db.execute("""
        INSERT INTO audit_logs(institution_id, actor_id, action, resource, created_at, details)
        VALUES (?, ?, ?, ?, ?, ?)
    """, (institution, actor, action, resource, int(time()), json.dumps(details or {}, sort_keys=True)))


def protect_department_head(db, institution, member, role, disabled):
    if (disabled or role not in ("faculty", "hod")) and db.execute("""
        SELECT 1 FROM department_heads h JOIN department_assignments a ON a.id = h.assignment_id
        WHERE h.institution_id = ? AND a.user_id = ? AND h.ended_at IS NULL
    """, (institution, member)).fetchone():
        raise AuthorizationError("End the member’s department head assignments before this change.", 409)


class RoleStore:
    def __init__(self, store):
        self.store = store

    def roles(self, actor: int, institution: int):
        with self.store.connect() as db:
            db.execute("BEGIN")
            if "roles:manage" not in effective_permissions(db, actor, institution):
                raise AuthorizationError("Role management access required.")
            rows = db.execute("""
                SELECT r.*, (SELECT COUNT(*) FROM memberships m
                    WHERE m.role = r.id AND m.institution_id = ?) AS members
                FROM roles r WHERE r.institution_id IS NULL OR r.institution_id = ?
                ORDER BY r.institution_id IS NOT NULL, r.name COLLATE NOCASE
            """, (institution, institution)).fetchall()
            return {"catalog": [
                {"id": key, "description": value, "delegatable": key in DELEGATABLE}
                for key, value in PERMISSIONS.items()
            ], "roles": [{
                "id": row["id"], "name": row["name"], "description": row["description"],
                "system": row["institution_id"] is None, "members": row["members"], "version": row["version"],
                "permissions": [p[0] for p in db.execute(
                    "SELECT permission_id FROM role_permissions WHERE role_id = ? ORDER BY permission_id", (row["id"],)
                )],
            } for row in rows]}

    def save(self, actor, institution, key, name, description, permissions, version):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            held = effective_permissions(db, actor, institution)
            if not set(MANAGEMENT) <= held or not set(permissions) <= DELEGATABLE & held:
                raise AuthorizationError("Role or permission cannot be delegated.")
            if key is not None and not db.execute(
                "SELECT 1 FROM roles WHERE id = ? AND institution_id = ?", (key, institution)
            ).fetchone():
                raise AuthorizationError("Custom role not found.", 404)
            if name.lower() in {label.lower() for label in SYSTEM_ROLES.values()} or db.execute("""
                SELECT 1 FROM roles WHERE institution_id = ? AND name = ? COLLATE NOCASE AND id != ?
            """, (institution, name, key or "")).fetchone():
                raise AuthorizationError("That role name is already in use.", 409)
            if key is None:
                key = "custom-" + uuid4().hex
                db.execute("INSERT INTO roles (id, institution_id, name, description) VALUES (?, ?, ?, ?)",
                           (key, institution, name, description))
                action = "role.created"
            else:
                updated = db.execute("""
                    UPDATE roles SET name = ?, description = ?, version = version + 1
                    WHERE id = ? AND institution_id = ? AND version = ?
                """, (name, description, key, institution, version))
                if updated.rowcount != 1:
                    raise AuthorizationError("Role changed. Reload and try again.", 409)
                action = "role.updated"
            before = [row[0] for row in db.execute("SELECT permission_id FROM role_permissions WHERE role_id = ? ORDER BY permission_id", (key,))]
            db.execute("DELETE FROM role_permissions WHERE role_id = ?", (key,))
            db.executemany("INSERT INTO role_permissions VALUES (?, ?)", [(key, p) for p in sorted(set(permissions))])
            audit(db, actor, institution, action, key, {"name": name, "previousPermissions": before, "permissions": sorted(set(permissions))})
        return key

    def delete(self, actor, institution, key, version):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if not set(MANAGEMENT) <= effective_permissions(db, actor, institution):
                raise AuthorizationError("Role management access required.")
            role = db.execute("SELECT name, version FROM roles WHERE id = ? AND institution_id = ?", (key, institution)).fetchone()
            if role is None:
                raise AuthorizationError("Custom role not found.", 404)
            if role["version"] != version:
                raise AuthorizationError("Role changed. Reload and try again.", 409)
            if db.execute("SELECT 1 FROM memberships WHERE role = ?", (key,)).fetchone():
                raise AuthorizationError("Reassign members before deleting this role.", 409)
            db.execute("DELETE FROM roles WHERE id = ?", (key,))
            audit(db, actor, institution, "role.deleted", key, {"name": role["name"]})

    def update_member(self, actor, institution, member, role, suspended, expected_role, expected_suspended):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            held = effective_permissions(db, actor, institution)
            if "members:update" not in held or "roles:manage" not in held:
                raise AuthorizationError("Member management access required.")
            current = db.execute("""
                SELECT role, suspended, archived FROM memberships WHERE institution_id = ? AND user_id = ?
            """, (institution, member)).fetchone()
            if current is None:
                raise AuthorizationError("Member not found.", 404)
            if current["archived"]:
                raise AuthorizationError("Restore this membership before editing its role or suspension.", 409)
            if current["role"] != expected_role or bool(current["suspended"]) != expected_suspended:
                raise AuthorizationError("Member changed. Reload and try again.", 409)
            target = db.execute("SELECT id FROM roles WHERE id = ? AND (institution_id IS NULL OR institution_id = ?)", (role, institution)).fetchone()
            if target is None:
                raise AuthorizationError("Role is unavailable.", 404)
            if member == actor or "super_admin" in (role, current["role"]):
                raise AuthorizationError("This membership is protected.")
            desired = {row[0] for row in db.execute("SELECT permission_id FROM role_permissions WHERE role_id = ?", (role,))}
            if not desired <= held:
                raise AuthorizationError("Role cannot be granted.")
            protect_department_head(db, institution, member, role, suspended)
            if current["role"] in ("administrator", "super_admin") and not current["suspended"]:
                remaining = db.execute("""
                    SELECT COUNT(*) FROM memberships WHERE institution_id = ? AND role IN ('administrator', 'super_admin')
                    AND suspended = 0 AND archived = 0 AND user_id != ?
                """, (institution, member)).fetchone()[0]
                if not remaining and (suspended or role != "administrator"):
                    raise AuthorizationError("At least one active campus administrator is required.", 409)
            db.execute("UPDATE memberships SET role = ?, suspended = ? WHERE user_id = ? AND institution_id = ?",
                       (role, suspended, member, institution))
            if current["role"] != role:
                audit(db, actor, institution, "member.role_changed", str(member), {"before": current["role"], "after": role})
            if bool(current["suspended"]) != suspended:
                audit(db, actor, institution, "member.suspended" if suspended else "member.reactivated", str(member))

    def logs(self, actor, institution):
        with self.store.connect() as db:
            db.execute("BEGIN")
            if "audit_logs:read" not in effective_permissions(db, actor, institution):
                raise AuthorizationError("Audit log access required.")
            return [{**dict(row), "details": json.loads(row["details"])} for row in db.execute("""
                SELECT id, actor_id, action, resource, created_at, details
                FROM audit_logs WHERE institution_id = ? ORDER BY id DESC LIMIT 100
            """, (institution,))]
