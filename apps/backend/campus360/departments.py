from time import time

from .rbac import AuthorizationError, audit, effective_permissions

ASSIGNABLE = ("faculty", "staff", "hod")
LEAD_ELIGIBLE = ("faculty", "hod")


def migrate_departments(db):
    db.execute("""
        CREATE TABLE IF NOT EXISTS departments (
            id INTEGER PRIMARY KEY,
            institution_id INTEGER NOT NULL REFERENCES institutions(id) ON DELETE RESTRICT,
            code TEXT NOT NULL COLLATE NOCASE,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            email TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL DEFAULT '',
            established_on TEXT,
            status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','archived')),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
            UNIQUE (institution_id, code),
            UNIQUE (id, institution_id)
        )
    """)
    db.execute("CREATE INDEX IF NOT EXISTS department_directory ON departments(institution_id, status, name COLLATE NOCASE)")
    db.execute("""
        CREATE TABLE IF NOT EXISTS department_assignments (
            id INTEGER PRIMARY KEY,
            department_id INTEGER NOT NULL,
            institution_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            started_at INTEGER NOT NULL,
            ended_at INTEGER CHECK (ended_at IS NULL OR ended_at >= started_at),
            FOREIGN KEY (department_id, institution_id) REFERENCES departments(id, institution_id) ON DELETE RESTRICT,
            FOREIGN KEY (user_id, institution_id) REFERENCES memberships(user_id, institution_id) ON DELETE RESTRICT,
            UNIQUE (id, department_id, institution_id)
        )
    """)
    db.execute("""
        CREATE UNIQUE INDEX IF NOT EXISTS department_current_members ON department_assignments(department_id, user_id)
        WHERE ended_at IS NULL
    """)
    db.execute("""
        CREATE TABLE IF NOT EXISTS department_heads (
            id INTEGER PRIMARY KEY,
            department_id INTEGER NOT NULL,
            institution_id INTEGER NOT NULL,
            assignment_id INTEGER NOT NULL,
            started_at INTEGER NOT NULL,
            ended_at INTEGER CHECK (ended_at IS NULL OR ended_at >= started_at),
            FOREIGN KEY (assignment_id, department_id, institution_id)
                REFERENCES department_assignments(id, department_id, institution_id) ON DELETE RESTRICT
        )
    """)
    db.execute("""
        CREATE UNIQUE INDEX IF NOT EXISTS department_current_head ON department_heads(department_id)
        WHERE ended_at IS NULL
    """)
    db.execute("""
        CREATE INDEX IF NOT EXISTS department_member_lookup ON department_assignments(institution_id, user_id)
        WHERE ended_at IS NULL
    """)


HEAD_SCOPE = """
    EXISTS (
        SELECT 1 FROM department_heads h JOIN department_assignments a ON a.id = h.assignment_id
        JOIN memberships m ON m.user_id = a.user_id AND m.institution_id = a.institution_id
        WHERE h.department_id = d.id AND h.ended_at IS NULL AND a.ended_at IS NULL
            AND a.user_id = ? AND m.suspended = 0 AND m.archived = 0 AND m.role IN ('faculty','hod')
            AND d.status = 'active'
    )
"""

HEAD_JOIN = """
    LEFT JOIN department_heads h ON h.department_id = d.id AND h.ended_at IS NULL
    LEFT JOIN department_assignments ha ON ha.id = h.assignment_id
    LEFT JOIN users hu ON hu.id = ha.user_id
    LEFT JOIN memberships hm ON hm.institution_id = ha.institution_id AND hm.user_id = ha.user_id
"""

DEPARTMENT_ROW = f"""
    SELECT d.*, h.assignment_id AS headAssignmentId, ha.user_id AS headUserId,
        COALESCE(hm.display_name, hu.name) AS headName,
        (SELECT COUNT(*) FROM department_assignments a JOIN memberships m
            ON m.user_id = a.user_id AND m.institution_id = a.institution_id
            WHERE a.department_id = d.id AND a.ended_at IS NULL AND m.suspended = 0
              AND m.archived = 0 AND m.role IN ('faculty','hod')) AS facultyCount,
        (SELECT COUNT(*) FROM department_assignments a JOIN memberships m
            ON m.user_id = a.user_id AND m.institution_id = a.institution_id
            WHERE a.department_id = d.id AND a.ended_at IS NULL AND m.suspended = 0
              AND m.archived = 0 AND m.role = 'staff') AS staffCount
    FROM departments d {HEAD_JOIN}
"""


def has_department_scope(db, actor, institution):
    return bool(db.execute(
        "SELECT 1 FROM departments d WHERE d.institution_id = ? AND " + HEAD_SCOPE + " LIMIT 1",
        (institution, actor),
    ).fetchone())


class Departments:
    def __init__(self, store):
        self.store = store

    def scope(self, db, actor, institution):
        if "departments:read" in effective_permissions(db, actor, institution):
            return "d.institution_id = ?", (institution,)
        return "d.institution_id = ? AND " + HEAD_SCOPE, (institution, actor)

    def list(self, actor, institution, search, status, page, sort, direction):
        columns = {"name": "d.name COLLATE NOCASE", "code": "d.code", "updated": "d.updated_at"}
        order = "DESC" if direction == "desc" else "ASC"
        with self.store.connect() as db:
            db.execute("BEGIN")
            scope, args = self.scope(db, actor, institution)
            stats = dict(db.execute(f"""
                SELECT COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE d.status = 'active') AS active,
                       COUNT(*) FILTER (WHERE d.status = 'inactive') AS inactive,
                       COUNT(*) FILTER (WHERE d.status = 'archived') AS archived,
                       COUNT(*) FILTER (WHERE h.id IS NOT NULL) AS withHead,
                       COUNT(*) FILTER (WHERE h.id IS NULL) AS withoutHead
                FROM departments d {HEAD_JOIN} WHERE {scope}
            """, args).fetchone())
            criteria = scope + """ AND (? = '' OR d.status = ?)
                AND (instr(lower(d.name), lower(?)) > 0 OR instr(lower(d.code), lower(?)) > 0)"""
            params = (*args, status, status, search, search)
            total = db.execute("SELECT COUNT(*) FROM departments d WHERE " + criteria, params).fetchone()[0]
            rows = db.execute(DEPARTMENT_ROW + f" WHERE {criteria} ORDER BY {columns[sort]} {order}, d.id LIMIT 15 OFFSET ?",
                              (*params, (page - 1) * 15)).fetchall()
            distribution = db.execute(f"""
                SELECT d.id, d.name, COUNT(*) FILTER (
                    WHERE m.role IN ('faculty','hod') AND m.suspended = 0 AND m.archived = 0
                ) AS facultyCount
                FROM departments d LEFT JOIN department_assignments a ON a.department_id = d.id AND a.ended_at IS NULL
                LEFT JOIN memberships m ON m.user_id = a.user_id AND m.institution_id = a.institution_id
                WHERE {scope} AND d.status <> 'archived' GROUP BY d.id
                HAVING facultyCount > 0 ORDER BY facultyCount DESC, d.name, d.id LIMIT 8
            """, args).fetchall()
            return {"institutionId": institution, "stats": stats, "total": total,
                    "items": [dict(row) for row in rows], "distribution": [dict(row) for row in distribution]}

    def detail(self, actor, institution, department, page=1):
        with self.store.connect() as db:
            db.execute("BEGIN")
            scope, params = self.scope(db, actor, institution)
            record = db.execute(DEPARTMENT_ROW + f" WHERE {scope} AND d.id = ?", (*params, department)).fetchone()
            if record is None:
                raise AuthorizationError("Department not found.", 404)
            assignments = db.execute("""
                SELECT a.id, a.user_id AS userId, COALESCE(m.display_name, u.name) AS name,
                       m.role, (m.suspended = 0 AND m.archived = 0) AS available,
                       a.started_at AS startedAt, a.ended_at AS endedAt
                FROM department_assignments a JOIN users u ON u.id = a.user_id
                JOIN memberships m ON m.user_id = a.user_id AND m.institution_id = a.institution_id
                WHERE a.institution_id = ? AND a.department_id = ? AND a.ended_at IS NULL
                ORDER BY name COLLATE NOCASE, a.id LIMIT 25 OFFSET ?
            """, (institution, department, (page - 1) * 25)).fetchall()
            assignment_count = db.execute("""
                SELECT COUNT(*) FROM department_assignments
                WHERE institution_id = ? AND department_id = ? AND ended_at IS NULL
            """, (institution, department)).fetchone()[0]
            previous_assignments = db.execute("""
                SELECT a.id, COALESCE(m.display_name, u.name) AS name,
                    a.started_at AS startedAt, a.ended_at AS endedAt
                FROM department_assignments a JOIN users u ON u.id = a.user_id
                JOIN memberships m ON m.user_id = a.user_id AND m.institution_id = a.institution_id
                WHERE a.institution_id = ? AND a.department_id = ? AND a.ended_at IS NOT NULL
                ORDER BY a.id DESC LIMIT 25
            """, (institution, department)).fetchall()
            history = db.execute("""
                SELECT h.id, a.user_id AS userId, COALESCE(m.display_name, u.name) AS name,
                       h.started_at AS startedAt, h.ended_at AS endedAt
                FROM department_heads h JOIN department_assignments a ON a.id = h.assignment_id
                JOIN users u ON u.id = a.user_id
                JOIN memberships m ON m.user_id = a.user_id AND m.institution_id = a.institution_id
                WHERE h.institution_id = ? AND h.department_id = ? ORDER BY h.id DESC LIMIT 25
            """, (institution, department)).fetchall()
            events = db.execute("""
                SELECT id, actor_id AS actorId, action, created_at AS createdAt
                FROM audit_logs WHERE institution_id = ? AND resource = ? AND action LIKE 'department.%'
                ORDER BY id DESC LIMIT 30
            """, (institution, str(department))).fetchall()
            return {
                "department": dict(record), "assignments": [dict(row) for row in assignments],
                "assignmentCount": assignment_count, "previousAssignments": [dict(row) for row in previous_assignments],
                "heads": [dict(row) for row in history], "events": [dict(row) for row in events],
            }

    @staticmethod
    def require(db, actor, institution, permission):
        if permission not in effective_permissions(db, actor, institution):
            raise AuthorizationError("Department permission required.")

    @staticmethod
    def current(db, institution, department, version):
        row = db.execute("SELECT * FROM departments WHERE institution_id = ? AND id = ?",
                         (institution, department)).fetchone()
        if row is None:
            raise AuthorizationError("Department not found.", 404)
        if row["version"] != version:
            raise AuthorizationError("Department changed. Reload before saving.", 409)
        if row["status"] == "archived":
            raise AuthorizationError("Archived departments cannot be changed.", 409)
        return row

    @staticmethod
    def touch(db, institution, department, now):
        db.execute("UPDATE departments SET updated_at = ?, version = version + 1 WHERE institution_id = ? AND id = ?",
                   (now, institution, department))

    def save(self, actor, institution, data, department=None, version=None):
        now = int(time())
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "departments:create" if department is None else "departments:update")
            before = self.current(db, institution, department, version) if department is not None else None
            if db.execute("SELECT 1 FROM departments WHERE institution_id = ? AND code = ? AND id <> ?",
                          (institution, data.code, department or 0)).fetchone():
                raise AuthorizationError("This department code is already in use.", 409)
            fields = data.model_dump(mode="json")
            values = tuple(fields[key] for key in ("code", "name", "description", "email", "phone", "establishedOn"))
            if before is None:
                department = db.execute("""
                    INSERT INTO departments (institution_id, code, name, description, email, phone, established_on,
                                             created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (institution, *values, now, now)).lastrowid
                audit(db, actor, institution, "department.created", str(department), {"code": data.code})
            else:
                keys = ("code", "name", "description", "email", "phone", "established_on")
                if all(before[key] == value for key, value in zip(keys, values)):
                    return department
                db.execute("""
                    UPDATE departments SET code = ?, name = ?, description = ?, email = ?, phone = ?, established_on = ?
                    WHERE institution_id = ? AND id = ?
                """, (*values, institution, department))
                self.touch(db, institution, department, now)
                changed = {key: {"redacted": True} if key in ("description", "email", "phone")
                           else {"before": before[key], "after": value}
                           for key, value in zip(keys, values) if before[key] != value}
                audit(db, actor, institution, "department.updated", str(department), changed)
        return department

    def status(self, actor, institution, department, version, status):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "departments:archive" if status == "archived" else "departments:update")
            row = self.current(db, institution, department, version)
            if row["status"] == status:
                return
            if status == "archived" and (row["status"] != "inactive" or db.execute("""
                SELECT 1 FROM department_assignments WHERE department_id = ? AND institution_id = ? AND ended_at IS NULL
            """, (department, institution)).fetchone()):
                raise AuthorizationError("Deactivate the department and end all assignments before archiving.", 409)
            if status == "archived" and any(db.execute(
                f"SELECT 1 FROM academic_{table} WHERE departmentId=? AND institution_id=? AND status!='archived' LIMIT 1",
                (department, institution),
            ).fetchone() for table in ("programs", "subjects")):
                raise AuthorizationError("Archive this department’s programs and subjects first.", 409)
            if status == "archived" and db.execute("""
                SELECT 1 FROM faculty_departments WHERE department_id=? AND ends_on IS NULL LIMIT 1
            """, (department,)).fetchone():
                raise AuthorizationError("Transfer or archive the remaining faculty profiles first.", 409)
            if status == "archived" and db.execute("""
                SELECT 1 FROM resource_rooms WHERE status!='archived' AND department_id=?
                UNION ALL SELECT 1 FROM resource_room_departments a JOIN resource_rooms r ON r.id=a.room_id
                WHERE r.status!='archived' AND a.department_id=? LIMIT 1
            """, (department, department)).fetchone():
                raise AuthorizationError("Remove active room allocations to this department first.", 409)
            db.execute("UPDATE departments SET status = ? WHERE institution_id = ? AND id = ?",
                       (status, institution, department))
            self.touch(db, institution, department, int(time()))
            audit(db, actor, institution, "department.status_changed", str(department), {"before": row["status"], "after": status})

    def candidates(self, actor, institution, department, search):
        with self.store.connect() as db:
            db.execute("BEGIN")
            self.require(db, actor, institution, "departments:manage_members")
            row = db.execute("SELECT status FROM departments WHERE institution_id = ? AND id = ?",
                             (institution, department)).fetchone()
            if row is None:
                raise AuthorizationError("Department not found.", 404)
            if row["status"] != "active":
                return []
            return [dict(row) for row in db.execute("""
                SELECT u.id, COALESCE(m.display_name, u.name) AS name, m.role
                FROM memberships m JOIN users u ON u.id = m.user_id
                WHERE m.institution_id = ? AND m.suspended = 0 AND m.archived = 0
                  AND m.role IN ('faculty','staff','hod')
                  AND instr(lower(COALESCE(m.display_name, u.name)), lower(?)) > 0
                  AND NOT EXISTS (SELECT 1 FROM department_assignments a WHERE a.department_id = ?
                      AND a.institution_id = m.institution_id AND a.user_id = u.id AND a.ended_at IS NULL)
                ORDER BY name COLLATE NOCASE, u.id LIMIT 25
            """, (institution, search, department))]

    def assign(self, actor, institution, department, version, member):
        now = int(time())
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "departments:manage_members")
            row = self.current(db, institution, department, version)
            eligible = db.execute("""
                SELECT role FROM memberships WHERE user_id = ? AND institution_id = ? AND suspended = 0 AND archived = 0
            """, (member, institution)).fetchone()
            if row["status"] != "active" or not eligible or eligible["role"] not in ASSIGNABLE:
                raise AuthorizationError("An active department and an eligible faculty or staff member are required.", 409)
            if db.execute("""
                SELECT 1 FROM department_assignments WHERE department_id = ? AND user_id = ? AND ended_at IS NULL
            """, (department, member)).fetchone():
                raise AuthorizationError("This member is already assigned.", 409)
            db.execute("INSERT INTO department_assignments(department_id, institution_id, user_id, started_at) VALUES (?, ?, ?, ?)",
                       (department, institution, member, now))
            self.touch(db, institution, department, now)
            audit(db, actor, institution, "department.member_assigned", str(department), {"memberId": member})

    def unassign(self, actor, institution, department, version, assignment):
        now = int(time())
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "departments:manage_members")
            self.current(db, institution, department, version)
            if db.execute("""
                SELECT 1 FROM department_heads WHERE assignment_id = ? AND department_id = ?
                AND institution_id = ? AND ended_at IS NULL
            """, (assignment, department, institution)).fetchone():
                raise AuthorizationError("Remove the department head before ending this assignment.", 409)
            row = db.execute("""
                UPDATE department_assignments SET ended_at = ? WHERE id = ? AND institution_id = ? AND department_id = ?
                AND ended_at IS NULL RETURNING user_id
            """, (now, assignment, institution, department)).fetchone()
            if row is None:
                raise AuthorizationError("Assignment not found.", 404)
            self.touch(db, institution, department, now)
            audit(db, actor, institution, "department.member_unassigned", str(department), {"memberId": row["user_id"]})

    def head(self, actor, institution, department, version, assignment):
        now = int(time())
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "departments:assign_hod")
            row = self.current(db, institution, department, version)
            previous = db.execute("""
                SELECT assignment_id FROM department_heads WHERE department_id = ? AND institution_id = ? AND ended_at IS NULL
            """, (department, institution)).fetchone()
            if assignment == (previous["assignment_id"] if previous else None):
                return
            if assignment is not None:
                member = db.execute("""
                    SELECT m.role, a.user_id FROM department_assignments a JOIN memberships m
                        ON m.user_id = a.user_id AND m.institution_id = a.institution_id
                    WHERE a.id = ? AND a.department_id = ? AND a.institution_id = ? AND a.ended_at IS NULL
                        AND m.suspended = 0 AND m.archived = 0
                """, (assignment, department, institution)).fetchone()
                if row["status"] != "active" or not member or member["role"] not in LEAD_ELIGIBLE:
                    raise AuthorizationError("Choose an active faculty member assigned to this department.", 409)
                if db.execute("""
                    SELECT 1 FROM faculty f WHERE f.user_id=? AND f.institution_id=? AND (
                        f.status!='active' OR NOT EXISTS (SELECT 1 FROM faculty_departments fd
                            WHERE fd.faculty_id=f.id AND fd.department_id=? AND fd.ends_on IS NULL)
                    )
                """, (member["user_id"], institution, department)).fetchone():
                    raise AuthorizationError("The linked faculty profile must be active in this department.", 409)
            db.execute("""
                UPDATE department_heads SET ended_at = ? WHERE department_id = ? AND institution_id = ? AND ended_at IS NULL
            """, (now, department, institution))
            if assignment is not None:
                db.execute("INSERT INTO department_heads(department_id, institution_id, assignment_id, started_at) VALUES (?, ?, ?, ?)",
                           (department, institution, assignment, now))
            self.touch(db, institution, department, now)
            audit(db, actor, institution, "department.head_assigned" if assignment is not None else "department.head_removed",
                  str(department), {"previousAssignmentId": previous["assignment_id"] if previous else None, "assignmentId": assignment})
