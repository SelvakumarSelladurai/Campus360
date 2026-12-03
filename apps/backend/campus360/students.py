import csv
import io
import json
import sqlite3
from datetime import date, datetime, timedelta
from hashlib import sha256
from time import time
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from .campus_settings import read_settings
from .departments import HEAD_SCOPE
from .rbac import AuthorizationError, audit, effective_permissions
from .student_models import StudentAdmission, StudentChange

PAGE_SIZE = 20
IMPORT_LIMIT = 100
CSV_FIELDS = ("name", "email", "registrationNumber", "admissionNumber", "sectionId",
              "semester", "termStart", "effectiveOn", "rollNumber")
TRANSITIONS = {
    "leave": ({"active"}, "leave"),
    "resume": ({"leave", "inactive"}, "active"),
    "deactivate": ({"active"}, "inactive"),
    "withdraw": ({"active", "inactive", "leave"}, "withdrawn"),
    "complete": ({"active"}, "completed"),
    "graduate": ({"completed"}, "graduated"),
    "archive": ({"withdrawn", "graduated"}, "archived"),
}
ACTION_PERMISSIONS = {
    "promote": "students:promote", "transfer": "students:transfer", "archive": "students:archive",
    **{key: "students:enroll" for key in TRANSITIONS if key != "archive"},
}


def migrate_students(db):
    statements = (
        """CREATE TABLE IF NOT EXISTS students (
            id INTEGER PRIMARY KEY,
            institution_id INTEGER NOT NULL REFERENCES institutions(id) ON DELETE RESTRICT,
            name TEXT NOT NULL COLLATE NOCASE, email TEXT NOT NULL COLLATE NOCASE,
            student_number TEXT NOT NULL COLLATE NOCASE,
            registration_number TEXT NOT NULL COLLATE NOCASE, admission_number TEXT COLLATE NOCASE,
            profile TEXT NOT NULL CHECK(json_valid(profile)),
            status TEXT NOT NULL CHECK(status IN ('active','inactive','leave','withdrawn','completed','graduated','archived')),
            admitted_on TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
            user_id INTEGER,
            UNIQUE(institution_id, student_number), UNIQUE(institution_id, email), UNIQUE(institution_id, registration_number),
            UNIQUE(institution_id, admission_number), UNIQUE(institution_id, user_id), UNIQUE(id, institution_id),
            FOREIGN KEY(user_id, institution_id) REFERENCES memberships(user_id, institution_id) ON DELETE RESTRICT
        )""",
        """CREATE TABLE IF NOT EXISTS student_enrollments (
            id INTEGER PRIMARY KEY, student_id INTEGER NOT NULL, institution_id INTEGER NOT NULL,
            department_id INTEGER NOT NULL, program_id INTEGER NOT NULL, batch_id INTEGER NOT NULL,
            curriculum_id INTEGER NOT NULL, section_id INTEGER NOT NULL,
            academic_year TEXT NOT NULL, term_start TEXT NOT NULL, academic_snapshot TEXT NOT NULL CHECK(json_valid(academic_snapshot)),
            semester INTEGER NOT NULL CHECK(semester BETWEEN 1 AND 24), roll_number TEXT NOT NULL COLLATE NOCASE,
            starts_on TEXT NOT NULL, ends_on TEXT CHECK(ends_on IS NULL OR ends_on >= starts_on),
            FOREIGN KEY(student_id, institution_id) REFERENCES students(id, institution_id) ON DELETE RESTRICT,
            FOREIGN KEY(department_id, institution_id) REFERENCES departments(id, institution_id),
            FOREIGN KEY(program_id, institution_id) REFERENCES academic_programs(id, institution_id),
            FOREIGN KEY(batch_id, institution_id) REFERENCES academic_batches(id, institution_id),
            FOREIGN KEY(curriculum_id, institution_id) REFERENCES academic_curricula(id, institution_id),
            FOREIGN KEY(section_id, institution_id) REFERENCES academic_sections(id, institution_id)
        )""",
        """CREATE TABLE IF NOT EXISTS student_events (
            id INTEGER PRIMARY KEY, student_id INTEGER NOT NULL, institution_id INTEGER NOT NULL,
            action TEXT NOT NULL, effective_on TEXT NOT NULL, actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            recorded_at INTEGER NOT NULL, details TEXT NOT NULL CHECK(json_valid(details)),
            FOREIGN KEY(student_id, institution_id) REFERENCES students(id, institution_id)
        )""",
        """CREATE TABLE IF NOT EXISTS student_number_sequences (
            institution_id INTEGER PRIMARY KEY REFERENCES institutions(id),
            last_number INTEGER NOT NULL CHECK(last_number > 0)
        )""",
        """CREATE TABLE IF NOT EXISTS student_imports (
            institution_id INTEGER NOT NULL REFERENCES institutions(id), digest TEXT NOT NULL,
            rows_created INTEGER NOT NULL, PRIMARY KEY(institution_id, digest)
        )""",
        """CREATE TABLE IF NOT EXISTS student_requests (
            institution_id INTEGER NOT NULL REFERENCES institutions(id), actor_id INTEGER NOT NULL REFERENCES users(id),
            action TEXT NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL,
            PRIMARY KEY(institution_id, actor_id, action)
        )""",
        "CREATE UNIQUE INDEX IF NOT EXISTS student_open_enrollment ON student_enrollments(student_id) WHERE ends_on IS NULL",
        "CREATE UNIQUE INDEX IF NOT EXISTS student_open_roll ON student_enrollments(section_id, roll_number) WHERE ends_on IS NULL",
        "CREATE INDEX IF NOT EXISTS student_section_seats ON student_enrollments(section_id) WHERE ends_on IS NULL",
        "CREATE INDEX IF NOT EXISTS student_enrollment_history ON student_enrollments(student_id, id DESC)",
        "CREATE INDEX IF NOT EXISTS student_enrollment_terms ON student_enrollments(institution_id, academic_year, term_start)",
        "CREATE INDEX IF NOT EXISTS student_directory ON students(institution_id, status, name)",
        "CREATE INDEX IF NOT EXISTS student_admissions ON students(institution_id, admitted_on)",
        "CREATE INDEX IF NOT EXISTS student_event_history ON student_events(student_id, id DESC)",
    )
    for statement in statements:
        db.execute(statement)


DIRECTORY = """
    FROM students s JOIN student_enrollments e
        ON e.id=(SELECT id FROM student_enrollments WHERE student_id=s.id ORDER BY id DESC LIMIT 1)
"""
IDENTITY = """
    s.id, s.name, s.version, s.status, s.student_number AS studentNumber, s.registration_number AS registrationNumber,
    s.admitted_on AS admittedOn, e.semester, e.roll_number AS rollNumber, e.section_id AS sectionId,
    e.program_id AS programId, e.batch_id AS batchId, e.department_id AS departmentId,
    json_extract(e.academic_snapshot, '$.program') AS program,
    json_extract(e.academic_snapshot, '$.section') AS section,
    json_extract(e.academic_snapshot, '$.department') AS department,
    json_extract(e.academic_snapshot, '$.batch') AS batch
"""
FILTERS = {"departmentId": "department_id", "programId": "program_id", "batchId": "batch_id", "sectionId": "section_id", "semester": "semester"}


class Students:
    def __init__(self, store):
        self.store = store

    @staticmethod
    def require(db, actor, institution, *needed):
        if not set(needed).issubset(effective_permissions(db, actor, institution)):
            raise AuthorizationError("Student management permission required.")

    def rate(self, actor, institution, action, limit):
        window = int(time()) // 60
        with self.store.connect() as db:
            count = db.execute("""
                INSERT INTO student_requests VALUES (?, ?, ?, ?, 1)
                ON CONFLICT(institution_id, actor_id, action) DO UPDATE SET
                    count=CASE WHEN student_requests.window=excluded.window THEN student_requests.count+1 ELSE 1 END,
                    window=excluded.window RETURNING count
            """, (institution, actor, action, window)).fetchone()[0]
        if count > limit:
            raise AuthorizationError("Too many requests. Try again in a minute.", 429)

    @staticmethod
    def scope(db, actor, institution):
        permissions = effective_permissions(db, actor, institution)
        if "students:read" in permissions:
            return "s.institution_id=?", (institution,), "students:personal_read" in permissions
        return ("s.institution_id=? AND EXISTS (SELECT 1 FROM departments d WHERE d.id=e.department_id AND "
                + HEAD_SCOPE + ")", (institution, actor), False)

    def list(self, actor, institution, q, status, filters, page, sort, direction):
        with self.store.connect() as db:
            db.execute("BEGIN")
            where, args, personal = self.scope(db, actor, institution)
            where += " AND (?='' OR s.status=?)"
            args += (status, status)
            if q:
                columns = ["s.name", "s.student_number", "s.registration_number", "e.roll_number"]
                if personal:
                    columns.append("s.email")
                where += " AND (" + " OR ".join(f"instr(lower({col}), lower(?))" for col in columns) + ")"
                args += (q,) * len(columns)
            for name, column in FILTERS.items():
                if filters.get(name) is not None:
                    where += f" AND e.{column}=?"
                    args += (filters[name],)
            total = db.execute(f"SELECT COUNT(*) {DIRECTORY} WHERE {where}", args).fetchone()[0]
            order = {"name": "s.name", "registration": "s.registration_number", "admission": "s.admitted_on"}[sort]
            direction_sql = "DESC" if direction == "desc" else "ASC"
            rows = db.execute(f"""
                SELECT {IDENTITY}, {"s.email" if personal else "NULL"} AS email {DIRECTORY}
                WHERE {where} ORDER BY {order} {direction_sql}, s.id LIMIT ? OFFSET ?
            """, (*args, PAGE_SIZE, (page - 1) * PAGE_SIZE))
            return {"institutionId": institution, "total": total, "items": [dict(row) for row in rows]}

    def overview(self, actor, institution):
        with self.store.connect() as db:
            db.execute("BEGIN")
            where, args, _ = self.scope(db, actor, institution)
            today = self.today(db, institution)
            cutoff = (today - timedelta(days=29)).isoformat()
            stats = dict(db.execute(f"""
                SELECT COUNT(*) AS total, COUNT(*) FILTER(WHERE s.status='active') AS active,
                    COUNT(*) FILTER(WHERE s.status='graduated') AS graduated,
                    COUNT(*) FILTER(WHERE s.status='withdrawn') AS withdrawn,
                    COUNT(*) FILTER(WHERE s.status IN ('inactive','leave')) AS inactive,
                    COUNT(*) FILTER(WHERE s.admitted_on>=?) AS newAdmissions,
                    COUNT(*) FILTER(WHERE s.user_id IS NULL AND s.status='active') AS unlinked
                {DIRECTORY} WHERE {where}
            """, (cutoff, *args)).fetchone())
            groups = {
                "Departments": ("e.department_id", "json_extract(e.academic_snapshot, '$.department')"),
                "Programs": ("e.program_id", "json_extract(e.academic_snapshot, '$.program')"),
                "Batches": ("e.batch_id", "json_extract(e.academic_snapshot, '$.batch')"),
                "Semesters": ("e.semester", "'Semester ' || e.semester"),
                "Statuses": ("s.status", "s.status"),
                "Admissions by month": ("substr(s.admitted_on,1,7)", "substr(s.admitted_on,1,7)"),
            }
            distribution = {}
            for title, (group, label) in groups.items():
                order = "label DESC" if title == "Admissions by month" else "count DESC, label"
                distribution[title] = [dict(row) for row in db.execute(f"""
                    SELECT {label} AS label, COUNT(*) AS count {DIRECTORY} WHERE {where}
                    GROUP BY {group}, label ORDER BY {order} LIMIT 12
                """, args)]
            recent = [dict(row) for row in db.execute(f"""
                SELECT {IDENTITY} {DIRECTORY} WHERE {where} ORDER BY s.admitted_on DESC, s.id DESC LIMIT 5
            """, args)]
            return {"institutionId": institution, "stats": stats, "distribution": distribution, "recent": recent}

    def detail(self, actor, institution, student=None, page=1):
        with self.store.connect() as db:
            db.execute("BEGIN")
            if student is None:
                scope, args, personal = """s.institution_id=? AND s.user_id=? AND EXISTS (
                    SELECT 1 FROM memberships m WHERE m.institution_id=s.institution_id AND m.user_id=s.user_id
                    AND m.role='student' AND m.suspended=0 AND m.archived=0
                )""", (institution, actor), True
            else:
                scope, args, personal = self.scope(db, actor, institution)
                scope += " AND s.id=?"
                args += (student,)
            row = db.execute(f"""
                SELECT {IDENTITY}, s.profile, s.admission_number, s.user_id,
                    u.email AS account_email, m.role AS account_role, m.suspended, m.archived
                {DIRECTORY} LEFT JOIN users u ON u.id=s.user_id
                LEFT JOIN memberships m ON m.institution_id=s.institution_id AND m.user_id=s.user_id WHERE {scope}
            """, args).fetchone()
            if not row:
                raise AuthorizationError("Student record not found.", 404)
            record = {key: value for key, value in dict(row).items()
                      if key not in {"profile", "admission_number", "user_id", "account_email", "account_role", "suspended", "archived"}}
            record["profile"] = json.loads(row["profile"]) if personal else None
            record["admissionNumber"] = row["admission_number"] if personal else None
            record["account"] = {"id": row["user_id"], "email": row["account_email"], "role": row["account_role"],
                                 "suspended": bool(row["suspended"]), "archived": bool(row["archived"])} if personal and row["user_id"] else None
            history_where, history_args = "student_id=? AND institution_id=?", (row["id"], institution)
            if not personal and "students:read" not in effective_permissions(db, actor, institution):
                history_where += " AND EXISTS (SELECT 1 FROM departments d WHERE d.id=student_enrollments.department_id AND " + HEAD_SCOPE + ")"
                history_args += (actor,)
            history = [self.enrollment(row) for row in db.execute(f"""
                SELECT * FROM student_enrollments WHERE {history_where} ORDER BY id DESC LIMIT ? OFFSET ?
            """, (*history_args, PAGE_SIZE, (page - 1) * PAGE_SIZE))]
            total = db.execute(f"SELECT COUNT(*) FROM student_enrollments WHERE {history_where}", history_args).fetchone()[0]
            activity = [] if not personal or student is None else [dict(item) for item in db.execute("""
                SELECT action, effective_on AS effectiveOn, recorded_at AS recordedAt FROM student_events
                WHERE student_id=? AND institution_id=? ORDER BY id DESC LIMIT 30
            """, (row["id"], institution))]
            return {"institutionId": institution, "student": record, "history": history, "historyTotal": total, "activity": activity}

    @staticmethod
    def enrollment(row):
        return {**json.loads(row["academic_snapshot"]), "semester": row["semester"], "sectionId": row["section_id"],
                "rollNumber": row["roll_number"], "startsOn": row["starts_on"], "endsOn": row["ends_on"],
                "termStart": row["term_start"], "programId": row["program_id"], "batchId": row["batch_id"],
                "curriculumId": row["curriculum_id"]}

    @staticmethod
    def today(db, institution):
        settings, _, _ = read_settings(db, institution)
        return datetime.now(ZoneInfo(settings.regional.timezone)).date()

    @staticmethod
    def event(db, actor, institution, student, action, effective, details=None):
        details = details or {}
        db.execute("INSERT INTO student_events(student_id,institution_id,action,effective_on,actor_id,recorded_at,details) VALUES (?,?,?,?,?,?,?)",
                   (student, institution, action, effective, actor, int(time()), json.dumps(details)))
        audit(db, actor, institution, f"students.{action}", str(student), details)

    def placement(self, db, institution, data):
        target = db.execute("""
            SELECT sc.id AS section_id, sc.name AS section, sc.body AS section_body, b.id AS batch_id, b.name AS batch, b.body AS batch_body,
                c.id AS curriculum_id, c.name AS curriculum, c.body AS curriculum_body, p.id AS program_id, p.name AS program, p.body AS program_body,
                d.id AS department_id, d.name AS department
            FROM academic_sections sc JOIN academic_batches b ON b.id=sc.batchId
            JOIN academic_programs p ON p.id=b.programId
            JOIN academic_curricula c ON c.id=b.curriculumId AND c.programId=p.id
            JOIN departments d ON d.id=p.departmentId
            WHERE sc.id=? AND sc.institution_id=? AND sc.status='active' AND b.status='active'
                AND p.status='active' AND c.status='published' AND d.status='active'
        """, (data.sectionId, institution)).fetchone()
        if not target:
            raise AuthorizationError("Choose an active section with a published curriculum in this institution.", 422)
        program, batch, section = (json.loads(target[f"{kind}_body"]) for kind in ("program", "batch", "section"))
        curriculum = json.loads(target["curriculum_body"])
        if data.semester > program["semesterCount"] or not any(item["semester"] == data.semester for item in curriculum["allocations"]):
            raise AuthorizationError("The curriculum does not include this semester.", 422)
        settings, _, _ = read_settings(db, institution)
        for year in settings.academic.years:
            term = next((term for term in year.terms if term.start == data.termStart), None)
            if term:
                break
        else:
            raise AuthorizationError("Choose a configured academic term.", 422)
        if not term.start <= data.effectiveOn <= term.end or year.start.isoformat() < batch["yearStart"]:
            raise AuthorizationError("The effective date and term must fit the admission batch.", 422)
        if data.effectiveOn > datetime.now(ZoneInfo(settings.regional.timezone)).date():
            raise AuthorizationError("Future enrollment dates are unavailable.", 422)
        used = db.execute("SELECT COUNT(*) FROM student_enrollments WHERE section_id=? AND ends_on IS NULL",
                          (data.sectionId,)).fetchone()[0]
        if used >= section["capacity"]:
            raise AuthorizationError("The selected section is full.", 409)
        snapshot = {key: target[key] for key in ("department", "program", "batch", "curriculum", "section")}
        snapshot.update(academicYear=year.name, term=term.name, revision=curriculum["revision"],
                        semesterName=(curriculum.get("semesterNames") or program.get("semesterNames")
                                      or [f"Semester {n}" for n in range(1, program["semesterCount"] + 1)])[data.semester - 1])
        return target, year, snapshot

    def insert_enrollment(self, db, institution, student, placement):
        target, year, snapshot = self.placement(db, institution, placement)
        try:
            return db.execute("""
                INSERT INTO student_enrollments(student_id,institution_id,department_id,program_id,batch_id,curriculum_id,section_id,
                    academic_year,term_start,academic_snapshot,semester,roll_number,starts_on)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, (student, institution, *(target[key] for key in ("department_id", "program_id", "batch_id", "curriculum_id", "section_id")),
                  year.start.isoformat(), placement.termStart.isoformat(), json.dumps(snapshot), placement.semester,
                  placement.rollNumber, placement.effectiveOn.isoformat())).lastrowid
        except sqlite3.IntegrityError as error:
            raise AuthorizationError("The roll number is already assigned in this section.", 409) from error

    def insert_student(self, db, actor, institution, admission):
        profile = admission.profile
        when = admission.placement.effectiveOn.isoformat()
        sequence = db.execute("""
            INSERT INTO student_number_sequences(institution_id,last_number) VALUES (?,1)
            ON CONFLICT(institution_id) DO UPDATE SET last_number=last_number+1 RETURNING last_number
        """, (institution,)).fetchone()[0]
        settings, _, _ = read_settings(db, institution)
        student_number = f"{settings.general.code or 'STU'}-{sequence:06d}"
        try:
            key = db.execute("""
                INSERT INTO students(institution_id,name,email,student_number,registration_number,admission_number,profile,status,admitted_on)
                VALUES (?,?,?,?,?,?,?,'active',?)
            """, (institution, profile.name, profile.email, student_number, admission.registrationNumber, admission.admissionNumber,
                  profile.model_dump_json(), when)).lastrowid
        except sqlite3.IntegrityError as error:
            raise AuthorizationError("A student already uses this email, registration number, or admission number.", 409) from error
        enrollment = self.insert_enrollment(db, institution, key, admission.placement)
        self.event(db, actor, institution, key, "admitted", when, {"enrollmentId": enrollment})
        return key

    def admit(self, actor, institution, admission):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "students:read", "students:create", "students:enroll")
            return {"id": self.insert_student(db, actor, institution, admission)}

    @staticmethod
    def current(db, institution, student, version):
        row = db.execute("SELECT * FROM students WHERE institution_id=? AND id=?", (institution, student)).fetchone()
        if not row:
            raise AuthorizationError("Student record not found.", 404)
        if version != row["version"]:
            raise AuthorizationError("This student changed. Reload before continuing.", 409)
        if row["status"] == "archived":
            raise AuthorizationError("Archived students are read-only.", 409)
        return row

    def edit(self, actor, institution, student, update):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "students:read", "students:personal_read", "students:update")
            row = self.current(db, institution, student, update.version)
            if row["user_id"] and row["email"] != update.profile.email:
                raise AuthorizationError("Unlink the account before changing the student email.", 409)
            try:
                db.execute("UPDATE students SET name=?,email=?,profile=?,version=version+1 WHERE id=?",
                           (update.profile.name, update.profile.email, update.profile.model_dump_json(), student))
            except sqlite3.IntegrityError as error:
                raise AuthorizationError("A student already uses this email.", 409) from error
            self.event(db, actor, institution, student, "profile_updated", self.today(db, institution).isoformat())

    def change(self, actor, institution, student, update):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "students:read", ACTION_PERMISSIONS[update.action])
            self.apply_change(db, actor, institution, student, update)

    def bulk_archive(self, actor, institution, update):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "students:read", "students:archive")
            for target in update.students:
                try:
                    change = StudentChange(version=target.version, action="archive", effectiveOn=update.effectiveOn)
                    self.apply_change(db, actor, institution, target.id, change)
                except AuthorizationError as error:
                    raise AuthorizationError(f"Student #{target.id}: {error}", error.status) from error
            return {"archived": len(update.students)}

    def apply_change(self, db, actor, institution, student, update):
        current = self.current(db, institution, student, update.version)
        when = update.effectiveOn.isoformat()
        latest = db.execute("SELECT MAX(effective_on) FROM student_events WHERE student_id=? AND action IN "
                            "('admitted','promote','transfer','leave','resume','deactivate','withdraw','complete','graduate','archive')",
                            (student,)).fetchone()[0]
        if when < latest or update.effectiveOn > self.today(db, institution):
            raise AuthorizationError("The effective date must follow the last academic change and cannot be in the future.", 422)
        previous = db.execute("SELECT * FROM student_enrollments WHERE student_id=? ORDER BY id DESC LIMIT 1", (student,)).fetchone()
        placement = update.placement
        status = current["status"]
        action = update.action
        if action in TRANSITIONS:
            allowed, status = TRANSITIONS[action]
            if current["status"] not in allowed:
                raise AuthorizationError("This status change is unavailable for the student.", 409)
        elif status != "active":
            raise AuthorizationError("Only active students can transfer or progress.", 409)
        needs_placement = action in {"promote", "transfer", "resume"}
        if needs_placement != bool(placement) or (placement and placement.effectiveOn != update.effectiveOn):
            raise AuthorizationError("Supply a matching placement for promotion, transfer, or resumption only.", 422)
        semesters = json.loads(db.execute("SELECT body FROM academic_programs WHERE id=?", (previous["program_id"],)).fetchone()[0])["semesterCount"]
        if action == "complete" and previous["semester"] != semesters:
            raise AuthorizationError("Program completion requires the final semester.", 409)
        if previous["ends_on"] is None:
            db.execute("UPDATE student_enrollments SET ends_on=? WHERE id=?", (when, previous["id"]))
        enrollment = self.insert_enrollment(db, institution, student, placement) if placement else None
        if enrollment:
            next_row = db.execute("SELECT * FROM student_enrollments WHERE id=?", (enrollment,)).fetchone()
            same_program = next_row["program_id"] == previous["program_id"]
            same_batch = next_row["batch_id"] == previous["batch_id"]
            if action == "promote" and (
                not same_batch or placement.semester != previous["semester"] + 1 or next_row["term_start"] <= previous["term_start"]
            ):
                raise AuthorizationError("Promotion must advance one semester in the same batch and move to a later term.", 422)
            if action == "resume" and (not same_batch or placement.semester != previous["semester"]):
                raise AuthorizationError("Resume the same batch and semester. Use a transfer for placement changes.", 422)
            if action == "transfer" and same_program and (
                not same_batch or placement.semester != previous["semester"] or next_row["section_id"] == previous["section_id"]
            ):
                raise AuthorizationError("A section transfer must retain the batch and semester and change sections.", 422)
        db.execute("UPDATE students SET status=?,version=version+1 WHERE id=?", (status, student))
        self.event(db, actor, institution, student, action, when,
                   {"beforeStatus": current["status"], "afterStatus": status,
                    "previousEnrollmentId": previous["id"], "enrollmentId": enrollment})

    def account(self, actor, institution, student, version, unlink=False):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "students:read", "students:accounts_manage")
            row = self.current(db, institution, student, version)
            if unlink:
                user_id = None
            else:
                account = db.execute("""
                    SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id
                    WHERE u.email=? COLLATE NOCASE AND m.institution_id=? AND m.role='student' AND m.archived=0
                """, (row["email"], institution)).fetchone()
                if not account:
                    raise AuthorizationError("No student membership matches this email in the institution.", 422)
                user_id = account["id"]
            try:
                db.execute("UPDATE students SET user_id=?,version=version+1 WHERE id=?", (user_id, student))
            except sqlite3.IntegrityError as error:
                raise AuthorizationError("This account already belongs to another student record.", 409) from error
            self.event(db, actor, institution, student, "account_unlinked" if unlink else "account_linked",
                       self.today(db, institution).isoformat(), {"userId": user_id})

    def references(self, actor, institution, kind, q, page, active_only=False):
        with self.store.connect() as db:
            db.execute("BEGIN")
            scope, args, _ = self.scope(db, actor, institution)
            if kind == "terms":
                self.require(db, actor, institution, "students:read")
                settings, _, _ = read_settings(db, institution)
                items = [{"id": term.start.isoformat(), "name": f"{year.name} · {term.name}", "end": term.end.isoformat()}
                         for year in settings.academic.years for term in year.terms if q.lower() in f"{year.name} {term.name}".lower()]
                return {"items": items[(page - 1) * PAGE_SIZE:page * PAGE_SIZE], "total": len(items)}
            table = "departments" if kind == "departments" else f"academic_{kind}"
            where = "r.institution_id=? AND (instr(lower(r.name),lower(?)) OR instr(lower(r.code),lower(?)))"
            params = (institution, q, q)
            if "students:read" not in effective_permissions(db, actor, institution):
                column = "department_id" if kind == "departments" else kind[:-1] + "_id"
                where += f" AND EXISTS (SELECT 1 {DIRECTORY} WHERE {scope} AND e.{column}=r.id)"
                params += args
            names = "name || ' · ' || code"
            if active_only:
                where += " AND r.status='active'"
            if kind == "sections":
                names += """ || (SELECT ' · ' || b.name || ' · ' || p.name || ' · ' || c.name
                              FROM academic_batches b JOIN academic_programs p ON p.id=b.programId
                              JOIN academic_curricula c ON c.id=b.curriculumId WHERE b.id=r.batchId)"""
                if active_only:
                    where += """ AND EXISTS (SELECT 1 FROM academic_batches b
                        JOIN academic_programs p ON p.id=b.programId JOIN academic_curricula c ON c.id=b.curriculumId
                        JOIN departments d ON d.id=p.departmentId WHERE b.id=r.batchId AND b.status='active'
                        AND p.status='active' AND c.status='published' AND d.status='active')"""
            total = db.execute(f"SELECT COUNT(*) FROM {table} r WHERE {where}", params).fetchone()[0]
            items = [dict(row) for row in db.execute(f"""
                SELECT id,{names} AS name,status FROM {table} r WHERE {where}
                ORDER BY name,id LIMIT ? OFFSET ?
            """, (*params, PAGE_SIZE, (page - 1) * PAGE_SIZE))]
            return {"items": items, "total": total}

    def import_csv(self, actor, institution, content, preview):
        reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff")), strict=True)
        try:
            if reader.fieldnames != list(CSV_FIELDS):
                raise AuthorizationError("Use the CSV template and preserve its column headers.", 422)
            rows = []
            for row in reader:
                rows.append(row)
                if len(rows) > IMPORT_LIMIT:
                    raise AuthorizationError(f"Import at most {IMPORT_LIMIT} students at a time.", 422)
        except csv.Error as error:
            raise AuthorizationError("The CSV is malformed.", 422) from error
        if not rows:
            raise AuthorizationError("The CSV contains no students.", 422)
        digest = sha256(content.encode()).hexdigest()
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "students:read", "students:import", "students:create", "students:enroll")
            imported = db.execute("SELECT rows_created FROM student_imports WHERE institution_id=? AND digest=?", (institution, digest)).fetchone()
            if imported:
                return {"rows": imported[0], "imported": imported[0], "alreadyImported": True, "errors": []}
            db.execute("SAVEPOINT import_batch")
            errors = []
            for number, row in enumerate(rows, 2):
                db.execute("SAVEPOINT import_row")
                try:
                    if None in row or any(value is None for value in row.values()):
                        raise AuthorizationError("Incorrect number of columns.", 422)
                    record = StudentAdmission(profile={"name": row["name"], "email": row["email"]},
                                              registrationNumber=row["registrationNumber"], admissionNumber=row["admissionNumber"] or None,
                                              placement={key: row[key] for key in ("sectionId", "semester", "termStart", "effectiveOn", "rollNumber")})
                    self.insert_student(db, actor, institution, record)
                except (ValidationError, AuthorizationError) as error:
                    db.execute("ROLLBACK TO import_row")
                    if isinstance(error, ValidationError):
                        issue = error.errors()[0]
                        message = ".".join(str(field) for field in issue["loc"]) + ": " + issue["msg"]
                    else:
                        message = str(error)
                    errors.append({"row": number, "message": message})
                db.execute("RELEASE import_row")
            imported_count = 0
            if preview or errors:
                db.execute("ROLLBACK TO import_batch")
            else:
                db.execute("INSERT INTO student_imports VALUES (?,?,?)", (institution, digest, len(rows)))
                audit(db, actor, institution, "students.imported", "directory", {"count": len(rows)})
                imported_count = len(rows)
            db.execute("RELEASE import_batch")
            return {"rows": len(rows), "imported": imported_count, "alreadyImported": False, "errors": errors}

    def export(self, actor, institution):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self.require(db, actor, institution, "students:read", "students:export")
            rows = db.execute(f"SELECT {IDENTITY} {DIRECTORY} WHERE s.institution_id=? ORDER BY s.id LIMIT 10001", (institution,)).fetchall()
            if len(rows) > 10000:
                raise AuthorizationError("This institution exceeds the 10,000-record export limit.", 422)
            out = io.StringIO()
            writer = csv.writer(out)
            fields = ("name", "studentNumber", "registrationNumber", "status", "program", "batch", "section", "semester", "admittedOn")
            writer.writerow(fields)
            for row in rows:
                writer.writerow([safe_csv(row[field]) for field in fields])
            audit(db, actor, institution, "students.exported", "directory", {"count": len(rows)})
            return out.getvalue()


def safe_csv(value):
    text = str(value)
    return "'" + text if text.lstrip()[:1] in {"=", "+", "-", "@"} or text.startswith(("\t", "\r", "\n")) else text
