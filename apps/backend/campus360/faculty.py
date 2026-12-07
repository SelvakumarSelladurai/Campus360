import csv
import io
import json
import sqlite3
from hashlib import sha256
from time import time

from pydantic import ValidationError

from .campus_settings import read_settings
from .departments import HEAD_SCOPE
from .faculty_models import FacultyOnboarding
from .rbac import AuthorizationError, audit, effective_permissions
from .students import Students, safe_csv

PAGE_SIZE = 20
HEADERS = ("name", "email", "departmentId", "joiningDate", "designation", "employmentType", "workloadMinutes")
DEFAULT_OPTIONS = {"designations": ["Assistant Professor", "Associate Professor", "Professor", "Lecturer"],
                   "employmentTypes": ["Full-time", "Part-time", "Contract", "Visiting"]}
ROLES = ("faculty", "hod")


def migrate_faculty(db):
    statements = (
        """CREATE TABLE IF NOT EXISTS faculty_options (
            institution_id INTEGER PRIMARY KEY REFERENCES institutions(id), version INTEGER NOT NULL,
            body TEXT NOT NULL CHECK(json_valid(body))
        )""",
        """CREATE TABLE IF NOT EXISTS faculty_sequences (
            institution_id INTEGER PRIMARY KEY REFERENCES institutions(id), last_number INTEGER NOT NULL CHECK(last_number > 0)
        )""",
        """CREATE TABLE IF NOT EXISTS faculty (
            id INTEGER PRIMARY KEY, institution_id INTEGER NOT NULL REFERENCES institutions(id),
            employee_number TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL COLLATE NOCASE, email TEXT NOT NULL COLLATE NOCASE,
            status TEXT NOT NULL CHECK(status IN ('active','inactive','archived')), joined_on TEXT NOT NULL,
            body TEXT NOT NULL CHECK(json_valid(body)), availability TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(availability)),
            user_id INTEGER, version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
            status_on TEXT NOT NULL, UNIQUE(id,institution_id), UNIQUE(institution_id,employee_number),
            UNIQUE(institution_id,email), UNIQUE(institution_id,user_id),
            FOREIGN KEY(user_id,institution_id) REFERENCES memberships(user_id,institution_id)
        )""",
        """CREATE TABLE IF NOT EXISTS faculty_departments (
            id INTEGER PRIMARY KEY, faculty_id INTEGER NOT NULL, institution_id INTEGER NOT NULL, department_id INTEGER NOT NULL,
            department_name TEXT NOT NULL, starts_on TEXT NOT NULL, ends_on TEXT CHECK(ends_on IS NULL OR ends_on>=starts_on),
            FOREIGN KEY(faculty_id,institution_id) REFERENCES faculty(id,institution_id),
            FOREIGN KEY(department_id,institution_id) REFERENCES departments(id,institution_id)
        )""",
        """CREATE TABLE IF NOT EXISTS teaching_offerings (
            id INTEGER PRIMARY KEY, institution_id INTEGER NOT NULL REFERENCES institutions(id),
            department_id INTEGER NOT NULL, section_id INTEGER NOT NULL, subject_id INTEGER NOT NULL,
            program_id INTEGER NOT NULL, batch_id INTEGER NOT NULL, curriculum_id INTEGER NOT NULL,
            semester INTEGER NOT NULL CHECK(semester BETWEEN 1 AND 24), year_start TEXT NOT NULL, term_start TEXT NOT NULL,
            snapshot TEXT NOT NULL CHECK(json_valid(snapshot)), archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
            UNIQUE(id,institution_id), UNIQUE(institution_id,section_id,subject_id,semester,term_start),
            FOREIGN KEY(department_id,institution_id) REFERENCES departments(id,institution_id),
            FOREIGN KEY(section_id,institution_id) REFERENCES academic_sections(id,institution_id),
            FOREIGN KEY(subject_id,institution_id) REFERENCES academic_subjects(id,institution_id),
            FOREIGN KEY(program_id,institution_id) REFERENCES academic_programs(id,institution_id),
            FOREIGN KEY(batch_id,institution_id) REFERENCES academic_batches(id,institution_id),
            FOREIGN KEY(curriculum_id,institution_id) REFERENCES academic_curricula(id,institution_id)
        )""",
        """CREATE TABLE IF NOT EXISTS faculty_teaching (
            id INTEGER PRIMARY KEY, institution_id INTEGER NOT NULL, faculty_id INTEGER NOT NULL, offering_id INTEGER NOT NULL,
            weekly_minutes INTEGER NOT NULL CHECK(weekly_minutes BETWEEN 15 AND 2400 AND weekly_minutes % 15=0),
            started_at INTEGER NOT NULL, ended_at INTEGER CHECK(ended_at IS NULL OR ended_at>=started_at),
            FOREIGN KEY(faculty_id,institution_id) REFERENCES faculty(id,institution_id),
            FOREIGN KEY(offering_id,institution_id) REFERENCES teaching_offerings(id,institution_id)
        )""",
        """CREATE TABLE IF NOT EXISTS faculty_imports (
            institution_id INTEGER NOT NULL REFERENCES institutions(id), digest TEXT NOT NULL,
            row_count INTEGER NOT NULL, PRIMARY KEY(institution_id,digest)
        )""",
        "CREATE UNIQUE INDEX IF NOT EXISTS faculty_current_department ON faculty_departments(faculty_id) WHERE ends_on IS NULL",
        "CREATE UNIQUE INDEX IF NOT EXISTS faculty_current_teaching ON faculty_teaching(faculty_id,offering_id) WHERE ended_at IS NULL",
        "CREATE INDEX IF NOT EXISTS faculty_department_history ON faculty_departments(faculty_id,id DESC)",
        "CREATE INDEX IF NOT EXISTS faculty_directory ON faculty(institution_id,status,name)",
        "CREATE INDEX IF NOT EXISTS faculty_teaching_offering ON faculty_teaching(offering_id,faculty_id) WHERE ended_at IS NULL",
        "CREATE INDEX IF NOT EXISTS faculty_teaching_history ON faculty_teaching(faculty_id,id DESC)",
        "CREATE INDEX IF NOT EXISTS teaching_term ON teaching_offerings(institution_id,year_start,term_start)",
    )
    for statement in statements:
        db.execute(statement)


DIRECTORY = """
FROM faculty f JOIN faculty_departments a ON a.id=(
    SELECT id FROM faculty_departments WHERE faculty_id=f.id ORDER BY id DESC LIMIT 1)
"""
SUMMARY = """
f.id,f.version,f.name,f.employee_number AS employeeNumber,f.status,f.joined_on AS joinedOn,
a.department_id AS departmentId,a.department_name AS department,
json_extract(f.body,'$.designation') AS designation,
json_extract(f.body,'$.employmentType') AS employmentType
"""
OFFERING = """
o.id,o.semester,o.term_start AS termStart,o.archived,o.department_id AS departmentId,
o.section_id AS sectionId,o.snapshot
"""
HEAD = """EXISTS (
    SELECT 1 FROM department_heads h JOIN department_assignments a ON a.id=h.assignment_id
    WHERE a.user_id=? AND h.institution_id=? AND h.department_id=? AND h.ended_at IS NULL
)"""


class Faculty:
    def __init__(self, store):
        self.store = store

    @staticmethod
    def require(db, actor, institution, *permissions):
        if not set(permissions) <= effective_permissions(db, actor, institution):
            raise AuthorizationError("Faculty management permission required.")

    @staticmethod
    def scope(db, actor, institution, department_expression="a.department_id"):
        permissions = effective_permissions(db, actor, institution)
        if "faculty:read" in permissions:
            return "", (institution,), "faculty:personal_read" in permissions
        return f" AND EXISTS (SELECT 1 FROM departments d WHERE d.id={department_expression} AND {HEAD_SCOPE})", (institution, actor), False

    @staticmethod
    def options(db, institution):
        row = db.execute("SELECT version,body FROM faculty_options WHERE institution_id=?", (institution,)).fetchone()
        return {"version": row["version"], **json.loads(row["body"])} if row else {"version": 0, **DEFAULT_OPTIONS}

    def employment_options(self, actor, institution, update=None):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE" if update else "BEGIN")
            self.require(db, actor, institution, "faculty:read")
            current = self.options(db, institution)
            if not update:
                return current
            self.require(db, actor, institution, "faculty:configure")
            if current["version"] != update.version:
                raise AuthorizationError("Employment options changed. Reload before saving.", 409)
            content = update.model_dump(exclude={"version"})
            db.execute("""
                INSERT INTO faculty_options VALUES(?,?,?) ON CONFLICT(institution_id)
                DO UPDATE SET version=excluded.version,body=excluded.body
            """, (institution, update.version + 1, json.dumps(content)))
            audit(db, actor, institution, "faculty.options_updated", "employment_options")
            return {"version": update.version + 1, **content}

    @staticmethod
    def verify_options(db, institution, profile, previous=None):
        options = Faculty.options(db, institution)
        for key, allowed in (("designation", options["designations"]), ("employmentType", options["employmentTypes"])):
            value = getattr(profile, key)
            if value not in allowed and (previous is None or value != previous[key]):
                raise AuthorizationError("Choose a configured designation and employment type.", 422)

    @staticmethod
    def department(db, institution, department):
        row = db.execute("SELECT name FROM departments WHERE id=? AND institution_id=? AND status='active'",
                         (department, institution)).fetchone()
        if not row:
            raise AuthorizationError("Choose an active department in this institution.", 422)
        return row["name"]

    def insert(self, db, actor, institution, data):
        self.verify_options(db, institution, data.profile)
        name = self.department(db, institution, data.departmentId)
        if data.joiningDate > Students.today(db, institution):
            raise AuthorizationError("Joining date cannot be in the future.", 422)
        number = db.execute("""
            INSERT INTO faculty_sequences VALUES(?,1) ON CONFLICT(institution_id)
            DO UPDATE SET last_number=last_number+1 RETURNING last_number
        """, (institution,)).fetchone()[0]
        settings, _, _ = read_settings(db, institution)
        employee = f"{settings.general.code or 'FAC'}-{number:06d}"
        joined = data.joiningDate.isoformat()
        try:
            key = db.execute("""
                INSERT INTO faculty(institution_id,employee_number,name,email,status,joined_on,body,status_on)
                VALUES(?,?,?,?,'active',?,?,?)
            """, (institution, employee, data.profile.name, data.profile.email, joined, data.profile.model_dump_json(), joined)).lastrowid
        except sqlite3.IntegrityError as error:
            raise AuthorizationError("A faculty record already uses this email or employee number.", 409) from error
        db.execute("""
            INSERT INTO faculty_departments(faculty_id,institution_id,department_id,department_name,starts_on)
            VALUES(?,?,?,?,?)
        """, (key, institution, data.departmentId, name, joined))
        audit(db, actor, institution, "faculty.onboarded", str(key), {"departmentId": data.departmentId})
        return key

    def onboard(self, actor, institution, data):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "faculty:read", "faculty:create")
            return {"id": self.insert(db, actor, institution, data)}

    @staticmethod
    def current(db, institution, key, version=None):
        row = db.execute("SELECT * FROM faculty WHERE id=? AND institution_id=?", (key, institution)).fetchone()
        if not row:
            raise AuthorizationError("Faculty record not found.", 404)
        if row["status"] == "archived" or (version is not None and row["version"] != version):
            raise AuthorizationError("Faculty record has changed or is archived.", 409)
        return row

    def directory(self, actor, institution, q, status, department, designation, employment, sort, direction, page):
        with self.store.connect() as db:
            db.execute("BEGIN")
            scope, args, personal = self.scope(db, actor, institution)
            where = "f.institution_id=?" + scope
            if q:
                columns = ["f.name", "f.employee_number"] + (["f.email"] if personal else [])
                where += " AND (" + " OR ".join(f"instr(lower({column}),lower(?))" for column in columns) + ")"
                args += (q,) * len(columns)
            for value, column in ((status, "f.status"), (department, "a.department_id"),
                                  (designation, "json_extract(f.body,'$.designation')"),
                                  (employment, "json_extract(f.body,'$.employmentType')")):
                if value:
                    where += f" AND {column}=?"
                    args += (value,)
            total = db.execute(f"SELECT COUNT(*) {DIRECTORY} WHERE {where}", args).fetchone()[0]
            column = {"name": "f.name", "employee": "f.employee_number", "joined": "f.joined_on"}[sort]
            order = "DESC" if direction == "desc" else "ASC"
            rows = [dict(row) for row in db.execute(f"""
                SELECT {SUMMARY},{"f.email" if personal else "NULL"} AS email {DIRECTORY} WHERE {where}
                ORDER BY {column} {order},f.id LIMIT ? OFFSET ?
            """, (*args, PAGE_SIZE, (page - 1) * PAGE_SIZE))]
            return {"institutionId": institution, "total": total, "items": rows}

    def overview(self, actor, institution):
        with self.store.connect() as db:
            db.execute("BEGIN")
            scope, args, _ = self.scope(db, actor, institution)
            where = "f.institution_id=?" + scope
            stats = dict(db.execute(f"""
                SELECT COUNT(*) AS total, COUNT(*) FILTER(WHERE f.status='active') AS active,
                    COUNT(*) FILTER(WHERE f.status='inactive') AS inactive, COUNT(*) FILTER(WHERE f.status='archived') AS archived,
                    COUNT(*) FILTER(WHERE f.status='active' AND f.user_id IS NULL) AS unlinked
                {DIRECTORY} WHERE {where}
            """, args).fetchone())
            distribution = [dict(row) for row in db.execute(f"""
                SELECT a.department_name AS label,COUNT(*) AS count {DIRECTORY}
                WHERE {where} AND f.status='active' GROUP BY a.department_name ORDER BY count DESC,label LIMIT 15
            """, args)]
            overloaded = db.execute(f"""
                SELECT COUNT(DISTINCT f.id) {DIRECTORY} JOIN faculty_teaching t ON t.faculty_id=f.id
                JOIN teaching_offerings o ON o.id=t.offering_id WHERE {where} AND t.ended_at IS NULL AND EXISTS (
                    SELECT 1 FROM faculty_teaching ft JOIN teaching_offerings ofr ON ofr.id=ft.offering_id
                    WHERE ft.faculty_id=f.id AND ft.ended_at IS NULL AND ofr.term_start=o.term_start
                    GROUP BY ft.faculty_id HAVING SUM(ft.weekly_minutes)>json_extract(f.body,'$.workloadMinutes')
                )
            """, args).fetchone()[0]
            return {"institutionId": institution, "stats": {**stats,"overloaded": overloaded}, "distribution": distribution}

    @staticmethod
    def format_offering(row):
        result = dict(row)
        snapshot = json.loads(result.pop("snapshot"))
        return {**result, **snapshot, "archived": bool(result["archived"])}

    @staticmethod
    def owned(db, actor, institution):
        row = db.execute("""
            SELECT f.id FROM faculty f JOIN memberships m ON m.user_id=f.user_id AND m.institution_id=f.institution_id
            WHERE f.institution_id=? AND f.user_id=? AND f.status='active' AND m.role IN ('faculty','hod')
                AND m.archived=0 AND m.suspended=0
        """, (institution, actor)).fetchone()
        if not row:
            raise AuthorizationError("Linked faculty profile not found.", 404)
        return row["id"]

    def detail(self, actor, institution, key=None, page=1):
        with self.store.connect() as db:
            db.execute("BEGIN")
            own = key is None
            scope, args, personal = ("", (institution,), True) if own else self.scope(db, actor, institution)
            if own:
                key = self.owned(db, actor, institution)
            found = db.execute(f"""
                SELECT {SUMMARY},f.body,f.availability,f.user_id,
                    m.suspended,m.archived AS account_archived,m.role
                {DIRECTORY} LEFT JOIN memberships m ON m.user_id=f.user_id AND m.institution_id=f.institution_id
                WHERE f.institution_id=? {scope} AND f.id=?
            """, (*args, key)).fetchone()
            if not found:
                raise AuthorizationError("Faculty record not found.", 404)
            record = dict(found)
            details = json.loads(record.pop("body"))
            availability = json.loads(record.pop("availability"))
            user, suspended, archived, role = (record.pop(name) for name in ("user_id", "suspended", "account_archived", "role"))
            record["profile"] = details if personal else None
            record["availability"] = availability if personal else []
            record["account"] = {"id": user,"suspended": bool(suspended),"archived": bool(archived),"role": role} if personal and user else None
            record["isHead"] = bool(user and db.execute("SELECT " + HEAD,
                                                       (user, institution, record["departmentId"])).fetchone()[0])
            global_view = own or "faculty:read" in effective_permissions(db, actor, institution)
            department_scope = "" if global_view else " AND EXISTS (SELECT 1 FROM departments d WHERE d.id=o.department_id AND " + HEAD_SCOPE + ")"
            department_args = () if global_view else (actor,)
            history_scope = "" if global_view else " AND EXISTS (SELECT 1 FROM departments d WHERE d.id=h.department_id AND " + HEAD_SCOPE + ")"
            history = [dict(row) for row in db.execute(f"""
                SELECT department_name AS department, starts_on AS startsOn, ends_on AS endsOn
                FROM faculty_departments h WHERE faculty_id=? {history_scope} ORDER BY id DESC LIMIT 100
            """, (key, *department_args))]
            assignments = [self.format_offering(row) for row in db.execute(f"""
                SELECT {OFFERING},t.id AS assignmentId,t.weekly_minutes AS weeklyMinutes,t.ended_at AS endedAt
                FROM faculty_teaching t JOIN teaching_offerings o ON o.id=t.offering_id
                WHERE t.faculty_id=? {department_scope}
                ORDER BY t.ended_at IS NOT NULL,o.term_start DESC,t.id DESC LIMIT ? OFFSET ?
            """, (key, *department_args, PAGE_SIZE, (page - 1) * PAGE_SIZE))]
            totals = [dict(row) for row in db.execute(f"""
                SELECT o.term_start AS termStart,SUM(t.weekly_minutes) AS weeklyMinutes
                FROM faculty_teaching t JOIN teaching_offerings o ON o.id=t.offering_id
                WHERE t.faculty_id=? AND t.ended_at IS NULL {department_scope} GROUP BY o.term_start ORDER BY o.term_start DESC
            """, (key, *department_args))]
            count = db.execute(f"""
                SELECT COUNT(*) FROM faculty_teaching t JOIN teaching_offerings o ON o.id=t.offering_id
                WHERE t.faculty_id=? {department_scope}
            """, (key, *department_args)).fetchone()[0]
            for total in totals:
                total["limit"] = details["workloadMinutes"] if personal else None
            return {"institutionId": institution, "faculty": record,"history": history,
                    "assignments": assignments,"assignmentTotal": count,"workload": totals}

    def update(self, actor, institution, key, update):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "faculty:read", "faculty:personal_read", "faculty:update")
            row = self.current(db, institution, key, update.version)
            self.verify_options(db, institution, update.profile, json.loads(row["body"]))
            if row["user_id"] and row["email"] != update.profile.email:
                raise AuthorizationError("Unlink the account before changing the email.", 409)
            try:
                db.execute("UPDATE faculty SET name=?,email=?,body=?,version=version+1 WHERE id=?",
                           (update.profile.name, update.profile.email, update.profile.model_dump_json(), key))
            except sqlite3.IntegrityError as error:
                raise AuthorizationError("A faculty record already uses this email.", 409) from error
            audit(db, actor, institution, "faculty.profile_updated", str(key))

    def movement(self, actor, institution, key, update):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            permission = "faculty:archive" if update.status == "archived" else "faculty:assign_departments"
            self.require(db, actor, institution, "faculty:read", permission)
            self.apply_movement(db, actor, institution, key, update.version, update.effectiveOn, update.departmentId, update.status)

    def apply_movement(self, db, actor, institution, key, version, effective, department=None, status=None):
        row = self.current(db, institution, key, version)
        current = db.execute("SELECT * FROM faculty_departments WHERE faculty_id=? AND ends_on IS NULL", (key,)).fetchone()
        when = effective.isoformat()
        if when < max(current["starts_on"], row["status_on"]) or effective > Students.today(db, institution):
            raise AuthorizationError("Use an effective date after the last change and on or before today.", 422)
        if row["user_id"] and (department or status in {"inactive", "archived"}) and db.execute(
            "SELECT " + HEAD, (row["user_id"],institution,current["department_id"])
        ).fetchone()[0]:
            raise AuthorizationError("Remove the HOD appointment in Department Management first.", 409)
        if (department or status in {"inactive", "archived"}) and db.execute(
            "SELECT 1 FROM faculty_teaching WHERE faculty_id=? AND ended_at IS NULL", (key,)
        ).fetchone():
            raise AuthorizationError("End open teaching assignments before transferring or retiring this faculty member.", 409)
        if department:
            if department == current["department_id"]:
                raise AuthorizationError("Choose a different department.", 422)
            name = self.department(db, institution, department)
            db.execute("UPDATE faculty_departments SET ends_on=? WHERE id=?", (when,current["id"]))
            db.execute("""INSERT INTO faculty_departments(faculty_id,institution_id,department_id,department_name,starts_on)
                          VALUES(?,?,?,?,?)""", (key,institution,department,name,when))
            changes = {"fromDepartment": current["department_id"],"toDepartment": department}
            action = "transferred"
        else:
            if status == row["status"] or (status == "archived" and row["status"] != "inactive"):
                raise AuthorizationError("Deactivate an active faculty profile before archiving.", 409)
            if status == "active":
                self.department(db, institution, current["department_id"])
            if status == "archived":
                db.execute("UPDATE faculty_departments SET ends_on=? WHERE id=?", (when,current["id"]))
            changes, action = {"fromStatus": row["status"],"toStatus": status}, "status_updated"
        db.execute("UPDATE faculty SET status=?,status_on=?,version=version+1 WHERE id=?",
                   (status or row["status"],when,key))
        audit(db, actor, institution, f"faculty.{action}", str(key), changes)

    def bulk(self, actor, institution, update):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "faculty:read", "faculty:archive")
            for target in update.faculty:
                try:
                    self.apply_movement(db, actor, institution, target.id, target.version, update.effectiveOn, status="archived")
                except AuthorizationError as error:
                    raise AuthorizationError(f"Faculty #{target.id}: {error}", error.status) from error
            return {"archived": len(update.faculty)}

    def account(self, actor, institution, key, version, unlink):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "faculty:read", "faculty:accounts_manage")
            row = self.current(db,institution,key,version)
            user_id = None
            if not unlink:
                user = db.execute("""
                    SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id
                    WHERE u.email=? COLLATE NOCASE AND m.institution_id=? AND m.role IN ('faculty','hod') AND m.archived=0
                """, (row["email"],institution)).fetchone()
                if not user:
                    raise AuthorizationError("No faculty or HOD membership matches this email.", 422)
                user_id = user["id"]
                if db.execute("""
                    SELECT 1 FROM department_heads h JOIN department_assignments a ON a.id=h.assignment_id
                    WHERE a.user_id=? AND h.institution_id=? AND h.ended_at IS NULL AND (
                        ?!='active' OR NOT EXISTS (SELECT 1 FROM faculty_departments fd WHERE fd.faculty_id=?
                            AND fd.department_id=h.department_id AND fd.ends_on IS NULL)
                    )
                """, (user_id,institution,row["status"],key)).fetchone():
                    raise AuthorizationError("The faculty profile must match the existing HOD appointment.",409)
            elif row["user_id"] and db.execute("""
                SELECT 1 FROM department_heads h JOIN department_assignments a ON a.id=h.assignment_id
                WHERE a.user_id=? AND h.institution_id=? AND h.ended_at IS NULL
            """, (row["user_id"],institution)).fetchone():
                raise AuthorizationError("Remove the HOD appointment before unlinking the account.", 409)
            try:
                db.execute("UPDATE faculty SET user_id=?,version=version+1 WHERE id=?", (user_id,key))
            except sqlite3.IntegrityError as error:
                raise AuthorizationError("This account is already linked.", 409) from error
            audit(db, actor, institution, "faculty.unlinked" if unlink else "faculty.linked", str(key))

    def availability(self, actor, institution, key, update):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if key is None:
                key = self.owned(db, actor, institution)
            else:
                self.require(db, actor, institution, "faculty:read", "faculty:availability_manage")
            self.current(db, institution, key, update.version)
            db.execute("UPDATE faculty SET availability=?,version=version+1 WHERE id=?",
                       (json.dumps([item.model_dump(mode="json") for item in update.windows]),key))
            audit(db, actor, institution, "faculty.availability_updated", str(key), {"windowCount": len(update.windows)})

    def choices(self, actor, institution, kind, query, page):
        if kind in {"sections","terms"}:
            # These choices only include institution-level scheduling metadata.
            with self.store.connect() as db:
                self.require(db, actor, institution, "faculty:read")
                settings, _, _ = read_settings(db, institution)
                if kind == "terms":
                    items = [{"id": term.start.isoformat(),"name": f"{year.name} · {term.name} · {term.start}"}
                             for year in settings.academic.years for term in year.terms
                             if query.casefold() in f"{year.name} {term.name} {term.start}".casefold()]
                    return {"items":items[(page-1)*PAGE_SIZE:page*PAGE_SIZE],"total":len(items)}
        with self.store.connect() as db:
            self.require(db, actor, institution, "faculty:read")
            table = "departments" if kind == "departments" else f"academic_{kind}"
            where = "r.institution_id=? AND r.status='active' AND (instr(lower(r.name),lower(?)) OR instr(lower(r.code),lower(?)))"
            label = "r.name || ' · ' || r.code"
            if kind == "sections":
                label += " || ' · ' || (SELECT name FROM academic_batches b WHERE b.id=r.batchId)"
            args = (institution,query,query)
            return {"items":[dict(row) for row in db.execute(f"""
                SELECT r.id,{label} AS name FROM {table} r WHERE {where} ORDER BY r.name,r.id LIMIT ? OFFSET ?
            """, (*args,PAGE_SIZE,(page-1)*PAGE_SIZE))],
                    "total":db.execute(f"SELECT COUNT(*) FROM {table} r WHERE {where}", args).fetchone()[0]}

    def offerings(self, actor, institution, q, term, page):
        with self.store.connect() as db:
            db.execute("BEGIN")
            scope, args, _ = self.scope(db, actor, institution, "o.department_id")
            where = "o.institution_id=?" + scope + """ AND (?='' OR o.term_start=?) AND (
                instr(lower(json_extract(o.snapshot,'$.subject')),lower(?)) OR instr(lower(json_extract(o.snapshot,'$.section')),lower(?))
            )"""
            args += (term,term,q,q)
            items = [self.format_offering(row) for row in db.execute(f"""
                SELECT {OFFERING}, (SELECT COUNT(*) FROM faculty_teaching t WHERE t.offering_id=o.id AND t.ended_at IS NULL) AS assigned
                FROM teaching_offerings o WHERE {where} ORDER BY o.archived,o.term_start DESC,o.id DESC LIMIT ? OFFSET ?
            """, (*args,PAGE_SIZE,(page-1)*PAGE_SIZE))]
            return {"institutionId": institution,"items":items,"total":db.execute(
                f"SELECT COUNT(*) FROM teaching_offerings o WHERE {where}", args).fetchone()[0]}

    def create_offering(self, actor, institution, data):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "faculty:read", "faculty:teaching_manage")
            row = db.execute("""
                SELECT sc.id AS section_id,sc.name AS section,b.id AS batch_id,b.name AS batch,b.body AS batch_body,
                    c.id AS curriculum_id,c.name AS curriculum,c.body AS curriculum_body,p.id AS program_id,p.name AS program,
                    d.id AS department_id,d.name AS department,s.id AS subject_id
                FROM academic_sections sc JOIN academic_batches b ON b.id=sc.batchId
                JOIN academic_programs p ON p.id=b.programId JOIN academic_curricula c ON c.id=b.curriculumId AND c.programId=p.id
                JOIN departments d ON d.id=p.departmentId
                JOIN academic_subjects s ON s.id=? AND s.institution_id=sc.institution_id
                WHERE sc.id=? AND sc.institution_id=? AND sc.status='active' AND b.status='active'
                    AND p.status='active' AND c.status='published' AND d.status='active' AND s.status='active'
            """, (data.subjectId,data.sectionId,institution)).fetchone()
            if not row:
                raise AuthorizationError("Choose an active subject and section with a published curriculum.", 422)
            match = next((item for item in json.loads(row["curriculum_body"])["allocations"]
                          if item["subjectId"] == data.subjectId and item["semester"] == data.semester), None)
            if not match:
                raise AuthorizationError("The subject is not in this section’s published curriculum for the selected semester.", 422)
            settings, _, _ = read_settings(db, institution)
            for year in settings.academic.years:
                term = next((term for term in year.terms if term.start == data.termStart), None)
                if term:
                    break
            else:
                raise AuthorizationError("Choose an institution academic term.", 422)
            if year.start.isoformat() < json.loads(row["batch_body"])["yearStart"]:
                raise AuthorizationError("The term precedes this admission batch.", 422)
            snapshot = {key:row[key] for key in ("department","section","batch","program","curriculum")}
            snapshot.update(subject=match["name"],subjectCode=match["code"],term=term.name,year=year.name,
                            termEnd=term.end.isoformat())
            try:
                key = db.execute("""
                    INSERT INTO teaching_offerings(institution_id,department_id,section_id,subject_id,program_id,batch_id,
                        curriculum_id,semester,year_start,term_start,snapshot) VALUES(?,?,?,?,?,?,?,?,?,?,?)
                """, (institution,*(row[field] for field in ("department_id","section_id","subject_id","program_id","batch_id","curriculum_id")),
                      data.semester,year.start.isoformat(),term.start.isoformat(),json.dumps(snapshot))).lastrowid
            except sqlite3.IntegrityError as error:
                raise AuthorizationError("An offering already exists for this subject, section, semester, and term.",409) from error
            audit(db,actor,institution,"faculty.offering_created",str(key),{"sectionId":data.sectionId,"subjectId":data.subjectId})
            return {"id":key}

    @staticmethod
    def offering_row(db, institution, key):
        row = db.execute("SELECT * FROM teaching_offerings WHERE id=? AND institution_id=?",(key,institution)).fetchone()
        if not row or row["archived"]:
            raise AuthorizationError("Active teaching offering not found.",404)
        return row

    def archive_offering(self, actor, institution, key):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "faculty:read", "faculty:teaching_manage")
            self.offering_row(db,institution,key)
            if db.execute("SELECT 1 FROM faculty_teaching WHERE offering_id=? AND ended_at IS NULL",(key,)).fetchone():
                raise AuthorizationError("End teaching assignments before archiving this offering.",409)
            db.execute("UPDATE teaching_offerings SET archived=1 WHERE id=?",(key,))
            audit(db,actor,institution,"faculty.offering_archived",str(key))

    def assign(self, actor, institution, offering, allocation):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "faculty:read", "faculty:teaching_manage")
            target = self.offering_row(db,institution,offering)
            faculty = self.current(db,institution,allocation.facultyId)
            if faculty["status"] != "active" or not db.execute("""
                SELECT 1 FROM faculty_departments WHERE faculty_id=? AND department_id=? AND ends_on IS NULL
            """,(faculty["id"],target["department_id"])).fetchone():
                raise AuthorizationError("Choose active faculty assigned to the offering’s department.",422)
            if db.execute("""
                SELECT 1 FROM academic_sections sc
                JOIN academic_batches b ON b.id=sc.batchId JOIN academic_programs p ON p.id=b.programId
                JOIN academic_curricula c ON c.id=b.curriculumId JOIN departments d ON d.id=p.departmentId
                JOIN academic_subjects s ON s.id=?
                WHERE sc.id=? AND sc.status='active' AND b.status='active' AND p.status='active'
                    AND c.status='published' AND d.status='active' AND s.status='active'
            """,(target["subject_id"],target["section_id"])).fetchone() is None:
                raise AuthorizationError("The offering’s academic placement is inactive.",409)
            try:
                key = db.execute("""INSERT INTO faculty_teaching(institution_id,faculty_id,offering_id,weekly_minutes,started_at)
                                   VALUES(?,?,?,?,?)""",
                                 (institution,faculty["id"],offering,allocation.weeklyMinutes,int(time()))).lastrowid
            except sqlite3.IntegrityError as error:
                raise AuthorizationError("This faculty member already has an open assignment for the offering.",409) from error
            total = db.execute("""
                SELECT SUM(t.weekly_minutes) FROM faculty_teaching t JOIN teaching_offerings o ON o.id=t.offering_id
                WHERE t.faculty_id=? AND o.term_start=? AND t.ended_at IS NULL
            """,(faculty["id"],target["term_start"])).fetchone()[0]
            audit(db,actor,institution,"faculty.teaching_assigned",str(faculty["id"]),{"offeringId":offering,"assignmentId":key})
            return {"id":key,"overloaded":total>json.loads(faculty["body"])["workloadMinutes"]}

    def end_assignment(self, actor, institution, assignment):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "faculty:read", "faculty:teaching_manage")
            row = db.execute("""
                UPDATE faculty_teaching SET ended_at=MAX(?,started_at)
                WHERE id=? AND institution_id=? AND ended_at IS NULL RETURNING faculty_id,offering_id
            """,(int(time()),assignment,institution)).fetchone()
            if not row:
                raise AuthorizationError("Open teaching assignment not found.",404)
            audit(db,actor,institution,"faculty.teaching_ended",str(row["faculty_id"]),{"offeringId":row["offering_id"],"assignmentId":assignment})

    def group(self, actor, institution, assignment, page):
        with self.store.connect() as db:
            db.execute("BEGIN")
            faculty = self.owned(db,actor,institution)
            target = db.execute("""
                SELECT o.section_id,o.semester,o.term_start,o.snapshot FROM faculty_teaching t
                JOIN teaching_offerings o ON o.id=t.offering_id
                WHERE t.id=? AND t.faculty_id=? AND t.institution_id=? AND t.ended_at IS NULL AND o.archived=0
            """,(assignment,faculty,institution)).fetchone()
            if not target:
                raise AuthorizationError("Teaching group not found.",404)
            today = Students.today(db,institution).isoformat()
            if not target["term_start"] <= today <= json.loads(target["snapshot"])["termEnd"]:
                raise AuthorizationError("Student groups are available during their teaching term.",403)
            where = """FROM student_enrollments e JOIN students s ON s.id=e.student_id
                       WHERE e.institution_id=? AND e.section_id=? AND e.semester=? AND e.term_start=?
                         AND e.ends_on IS NULL AND s.status='active'"""
            args = (institution,target["section_id"],target["semester"],target["term_start"])
            rows = [dict(row) for row in db.execute(f"""
                SELECT s.name,e.roll_number AS rollNumber {where} ORDER BY s.name,s.id LIMIT ? OFFSET ?
            """,(*args,PAGE_SIZE,(page-1)*PAGE_SIZE))]
            return {"items":rows,"total":db.execute(f"SELECT COUNT(*) {where}",args).fetchone()[0]}

    def import_csv(self, actor, institution, content, preview):
        reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff")),strict=True)
        try:
            if reader.fieldnames != list(HEADERS):
                raise AuthorizationError("Use the supplied CSV template.",422)
            rows = []
            for row in reader:
                rows.append(row)
                if len(rows)>100:
                    raise AuthorizationError("Import at most 100 faculty records at a time.",422)
        except csv.Error as error:
            raise AuthorizationError("The CSV is malformed.",422) from error
        if not rows:
            raise AuthorizationError("The CSV contains no faculty records.",422)
        fingerprint = sha256(content.encode()).hexdigest()
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db,actor,institution,"faculty:read","faculty:create","faculty:import")
            receipt = db.execute("SELECT row_count FROM faculty_imports WHERE institution_id=? AND digest=?",
                                 (institution,fingerprint)).fetchone()
            if receipt:
                return {"imported":receipt[0],"rows":receipt[0],"alreadyImported":True,"errors":[]}
            db.execute("SAVEPOINT faculty_batch")
            errors = []
            for line,row in enumerate(rows,2):
                db.execute("SAVEPOINT faculty_row")
                try:
                    if None in row or any(value is None for value in row.values()):
                        raise AuthorizationError("Incorrect number of columns.",422)
                    profile = {field:row[field] for field in ("name","email","designation","employmentType","workloadMinutes")}
                    data = FacultyOnboarding(profile=profile,departmentId=row["departmentId"],joiningDate=row["joiningDate"])
                    self.insert(db,actor,institution,data)
                except (AuthorizationError,ValidationError) as error:
                    db.execute("ROLLBACK TO faculty_row")
                    if isinstance(error,ValidationError):
                        issue = error.errors()[0]
                        message = ".".join(str(part) for part in issue["loc"]) + ": " + issue["msg"]
                    else:
                        message = str(error)
                    errors.append({"row":line,"message":message})
                db.execute("RELEASE faculty_row")
            if preview or errors:
                db.execute("ROLLBACK TO faculty_batch")
            else:
                db.execute("INSERT INTO faculty_imports VALUES(?,?,?)",(institution,fingerprint,len(rows)))
                audit(db,actor,institution,"faculty.imported","directory",{"count":len(rows)})
            db.execute("RELEASE faculty_batch")
            return {"rows":len(rows),"imported":0 if preview or errors else len(rows),"alreadyImported":False,"errors":errors}

    def export(self, actor, institution):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db,actor,institution,"faculty:read","faculty:export")
            rows = db.execute(f"SELECT {SUMMARY} {DIRECTORY} WHERE f.institution_id=? ORDER BY f.id LIMIT 10001",(institution,)).fetchall()
            if len(rows)>10000:
                raise AuthorizationError("The directory exceeds the export limit.",422)
            stream = io.StringIO()
            writer = csv.writer(stream)
            fields = ("employeeNumber","name","department","designation","status")
            writer.writerow(fields)
            writer.writerows([safe_csv(row[field]) for field in fields] for row in rows)
            audit(db,actor,institution,"faculty.exported","directory",{"count":len(rows)})
            return stream.getvalue()
