import json
import sqlite3
from datetime import datetime
from time import time
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from .academic_models import MODELS
from .campus_settings import CampusSettings, protect_referenced_years, read_settings
from .departments import HEAD_SCOPE
from .rbac import AuthorizationError, audit, effective_permissions

# Identifiers are selected exclusively from the resource registry.
RELATIONS = {
    "degrees": {},
    "programs": {"degreeId": "degrees", "departmentId": "departments"},
    "subjects": {"departmentId": "departments"},
    "regulations": {},
    "curricula": {"programId": "programs", "regulationId": "regulations"},
    "batches": {"programId": "programs", "curriculumId": "curricula"},
    "sections": {"batchId": "batches"},
    "events": {},
}
DEPARTMENT = {
    "programs": "r.departmentId",
    "subjects": "r.departmentId",
    "curricula": "(SELECT p.departmentId FROM academic_programs p WHERE p.id=r.programId)",
    "batches": "(SELECT p.departmentId FROM academic_programs p WHERE p.id=r.programId)",
    "sections": """(SELECT p.departmentId FROM academic_batches b
                    JOIN academic_programs p ON p.id=b.programId WHERE b.id=r.batchId)""",
}
PAGE_SIZE = 15


def migrate_academic(db):
    for kind, relations in RELATIONS.items():
        keys = [f"{field} INTEGER NOT NULL" for field in relations]
        # Composite foreign keys also protect the tenant boundary outside the service.
        constraints = [
            f"FOREIGN KEY ({field}, institution_id) REFERENCES "
            f"{'departments' if target == 'departments' else 'academic_' + target}(id, institution_id)"
            for field, target in relations.items()
        ]
        scope = ", batchId" if kind == "sections" else ""
        statuses = "'draft','published','archived'" if kind == "curricula" else "'active','inactive','archived'"
        db.execute(f"""
            CREATE TABLE IF NOT EXISTS academic_{kind} (
                id INTEGER PRIMARY KEY,
                institution_id INTEGER NOT NULL REFERENCES institutions(id) ON DELETE RESTRICT,
                code TEXT NOT NULL COLLATE NOCASE,
                name TEXT NOT NULL COLLATE NOCASE,
                status TEXT NOT NULL CHECK (status IN ({statuses})),
                body TEXT NOT NULL CHECK (json_valid(body)),
                version INTEGER NOT NULL CHECK (version > 0),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                {''.join(key + ', ' for key in keys)}
                UNIQUE (id, institution_id),
                UNIQUE (institution_id{scope}, code)
                {''.join(', ' + constraint for constraint in constraints)}
            )
        """)
        db.execute(f"CREATE INDEX IF NOT EXISTS academic_{kind}_directory ON academic_{kind}(institution_id, status, name)")
        for field in relations:
            db.execute(f"CREATE INDEX IF NOT EXISTS academic_{kind}_{field} ON academic_{kind}({field}, institution_id)")
    db.execute("""
        CREATE UNIQUE INDEX IF NOT EXISTS academic_curriculum_revision
        ON academic_curricula(programId, regulationId, json_extract(body, '$.revision'))
    """)
    for table in ("academic_regulations", "academic_batches"):
        db.execute(f"CREATE INDEX IF NOT EXISTS {table}_year ON {table}(institution_id, json_extract(body, '$.yearStart'))")
    db.execute("""
        CREATE INDEX IF NOT EXISTS academic_events_dates ON academic_events(
            institution_id, status, json_extract(body, '$.start'), json_extract(body, '$.end')
        )
    """)


class AcademicStore:
    def __init__(self, store):
        self.store = store

    @staticmethod
    def scope(db, actor, institution, kind):
        if "academic:read" in effective_permissions(db, actor, institution):
            return "r.institution_id=?", (institution,)
        if kind in DEPARTMENT:
            return f"r.institution_id=? AND EXISTS (SELECT 1 FROM departments d WHERE d.id={DEPARTMENT[kind]} AND {HEAD_SCOPE})", (institution, actor)
        return "r.institution_id=? AND 0", (institution,)

    @staticmethod
    def unpack(row):
        return {**json.loads(row["body"]), "id": row["id"], "version": row["version"],
                "updatedAt": row["updated_at"], "createdAt": row["created_at"]}

    def list(self, actor, institution, kind, q, status, page, sort, direction):
        order = {"name": "name", "code": "code", "updated": "updated_at"}[sort]
        direction_sql = "DESC" if direction == "desc" else "ASC"
        with self.store.connect() as db:
            db.execute("BEGIN")
            scope, args = self.scope(db, actor, institution, kind)
            where = f"{scope} AND (?='' OR r.status=?) AND (instr(lower(r.name), lower(?)) OR instr(lower(r.code), lower(?)))"
            params = (*args, status, status, q, q)
            total = db.execute(f"SELECT COUNT(*) FROM academic_{kind} r WHERE {where}", params).fetchone()[0]
            rows = db.execute(f"""
                SELECT r.* FROM academic_{kind} r WHERE {where}
                ORDER BY r.{order} {direction_sql}, r.id LIMIT ? OFFSET ?
            """, (*params, PAGE_SIZE, (page - 1) * PAGE_SIZE))
            return {"institutionId": institution, "total": total, "items": [self.unpack(row) for row in rows]}

    def get(self, actor, institution, kind, record_id):
        with self.store.connect() as db:
            db.execute("BEGIN")
            scope, args = self.scope(db, actor, institution, kind)
            row = db.execute(f"SELECT r.* FROM academic_{kind} r WHERE {scope} AND r.id=?", (*args, record_id)).fetchone()
            if row is None:
                raise AuthorizationError("Academic record not found.", 404)
            record = self.unpack(row)
            labels = {}
            for field, target in RELATIONS[kind].items():
                reference = self.reference(db, institution, target, record[field])
                labels[field] = f"{reference['name']} ({reference['code']})"
            if kind == "curricula":
                program = json.loads(self.reference(db, institution, "programs", record["programId"])["body"])
                record["semesterNames"] = record.get("semesterNames", program.get("semesterNames", []))
                # Scoped readers see draft subject names only when they also have the subject's department scope.
                subject_scope, subject_args = self.scope(db, actor, institution, "subjects")
                if record["status"] == "draft":
                    for item in record["allocations"]:
                        subject = db.execute(f"SELECT name FROM academic_subjects r WHERE {subject_scope} AND id=?",
                                             (*subject_args, item["subjectId"])).fetchone()
                        if subject:
                            item["name"] = subject["name"]
            return {"institutionId": institution, "record": record, "labels": labels}

    def save(self, actor, institution, kind, version, data, record_id=None):
        try:
            record = MODELS[kind].model_validate(data).model_dump(mode="json")
        except ValidationError as error:
            issue = error.errors()[0]
            field = ".".join(str(part) for part in issue["loc"])
            raise AuthorizationError(f"{field}: {issue['msg']}" if field else issue["msg"], 422) from error
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            permissions = effective_permissions(db, actor, institution)
            permission = f"academic:{kind}_manage"
            if "academic:read" not in permissions or permission not in permissions:
                raise AuthorizationError("Academic management permission required.")
            previous = None
            if record_id is not None:
                row = self.reference(db, institution, kind, record_id)
                if row["version"] != version:
                    raise AuthorizationError("This record changed. Reload before saving.", 409)
                previous = json.loads(row["body"])
                if previous["status"] == "archived":
                    raise AuthorizationError("Archived records are read-only.", 409)
                comparable = dict(previous)
                if kind == "curricula":
                    comparable["allocations"] = [{key: entry[key] for key in ("semester", "subjectId", "category")}
                                                 for entry in previous["allocations"]]
                if previous["status"] == "published" and (
                    record["status"] != "archived" or any(record[key] != comparable[key] for key in record if key != "status")
                ):
                    raise AuthorizationError("Create a new revision to change a published curriculum.", 409)
            elif version or record["status"] not in ({"draft"} if kind == "curricula" else {"active", "inactive"}):
                raise AuthorizationError("Invalid initial academic state.", 422)
            if kind == "curricula" and record["status"] in {"published", "archived"} and "academic:curricula_publish" not in permissions:
                raise AuthorizationError("Curriculum publishing permission required.")
            self.validate(db, institution, kind, record, previous, record_id)
            if previous == record:
                return {"id": record_id}
            fields = ["institution_id", "code", "name", "status", "body", *RELATIONS[kind]]
            values = [institution, record["code"], record["name"], record["status"], json.dumps(record),
                      *(record[field] for field in RELATIONS[kind])]
            now = int(time())
            try:
                if record_id is None:
                    fields += ["created_at", "updated_at", "version"]
                    record_id = db.execute(
                        f"INSERT INTO academic_{kind} ({','.join(fields)}) VALUES ({','.join('?' for _ in fields)})",
                        (*values, now, now, 1),
                    ).lastrowid
                else:
                    assignments = ", ".join(f"{field}=?" for field in fields)
                    db.execute(f"UPDATE academic_{kind} SET {assignments}, updated_at=?, version=version+1 WHERE id=? AND institution_id=?",
                               (*values, now, record_id, institution))
            except sqlite3.IntegrityError as error:
                raise AuthorizationError("The code or curriculum revision is already in use in this scope.", 409) from error
            changes = {key: {"before": previous.get(key), "after": value}
                       for key, value in record.items() if previous is not None and previous.get(key) != value}
            audit(db, actor, institution, f"academic.{kind}.{'updated' if previous else 'created'}", str(record_id),
                  changes if previous else {"code": record["code"], "status": record["status"]})
            return {"id": record_id}

    @staticmethod
    def reference(db, institution, kind, record_id):
        table = "departments" if kind == "departments" else f"academic_{kind}"
        row = db.execute(f"SELECT * FROM {table} WHERE id=? AND institution_id=?", (record_id, institution)).fetchone()
        if row is None:
            raise AuthorizationError("Academic record or association is unavailable.", 404)
        return row

    def validate(self, db, institution, kind, record, previous, record_id):
        parents = {field: self.reference(db, institution, target, record[field])
                   for field, target in RELATIONS[kind].items()}
        for field, row in parents.items():
            if previous and previous[field] != record[field]:
                raise AuthorizationError("Parent associations are fixed after creation.", 409)
            if row["status"] == "archived" and (previous is None or record["status"] in {"active", "published"}):
                raise AuthorizationError("An associated record is archived.", 409)

        if "yearStart" in record:
            settings, _, _ = read_settings(db, institution)
            if not any(year.start.isoformat() == record["yearStart"] for year in settings.academic.years):
                raise AuthorizationError("Select an existing academic year.", 422)
            if previous and record["yearStart"] != previous["yearStart"]:
                raise AuthorizationError("The associated academic year is fixed after creation.", 409)

        if kind == "programs" and previous and record["semesterCount"] != previous["semesterCount"]:
            if db.execute("SELECT 1 FROM academic_curricula WHERE programId=? LIMIT 1", (record_id,)).fetchone():
                raise AuthorizationError("Semester count is fixed once a curriculum exists.", 409)

        if kind == "curricula" and record["status"] == "published" and any(row["status"] != "active" for row in parents.values()):
            raise AuthorizationError("Activate the program and regulation before publishing.", 409)

        if previous and kind == "sections":
            occupied = db.execute(
                "SELECT COUNT(*) FROM student_enrollments WHERE section_id=? AND ends_on IS NULL", (record_id,)
            ).fetchone()[0]
            if occupied > record["capacity"]:
                raise AuthorizationError("Section capacity cannot be lower than active enrollment.", 409)
        enrollment_columns = {"programs": "program_id", "curricula": "curriculum_id", "batches": "batch_id", "sections": "section_id"}
        enrollment_column = enrollment_columns.get(kind)
        if previous and enrollment_column and record["status"] in {"inactive", "archived"} and db.execute(
            f"SELECT 1 FROM student_enrollments WHERE {enrollment_column}=? AND ends_on IS NULL LIMIT 1", (record_id,)
        ).fetchone():
            raise AuthorizationError("Resolve active student enrollments before retiring this academic record.", 409)
        teaching_column = "subject_id" if kind == "subjects" else enrollment_column
        if previous and teaching_column and record["status"] in {"inactive", "archived"} and db.execute(
            f"SELECT 1 FROM teaching_offerings WHERE {teaching_column}=? AND archived=0 LIMIT 1", (record_id,)
        ).fetchone():
            raise AuthorizationError("Archive open teaching offerings before retiring this academic record.", 409)
        if previous and record["status"] == "archived":
            for child, relations in RELATIONS.items():
                for field, target in relations.items():
                    if target == kind and db.execute(
                        f"SELECT 1 FROM academic_{child} WHERE {field}=? AND status!='archived' LIMIT 1", (record_id,)
                    ).fetchone():
                        raise AuthorizationError("Archive dependent records first.", 409)

        if kind == "curricula" and previous and record["revision"] != previous["revision"]:
            raise AuthorizationError("Revision number is fixed after creation.", 409)
        if kind == "curricula" and (not previous or previous["status"] == "draft") and record["status"] != "archived":
            self.validate_curriculum(db, institution, record, json.loads(parents["programId"]["body"]))
        elif kind == "curricula" and previous and previous["status"] == "published":
            record["allocations"] = previous["allocations"]
            record["semesterNames"] = previous.get("semesterNames", [])
        if kind == "batches":
            curriculum = parents["curriculumId"]
            if curriculum["programId"] != record["programId"] or (not previous and curriculum["status"] != "published"):
                raise AuthorizationError("Select a published curriculum for this program.", 422)
            regulation = self.reference(db, institution, "regulations", curriculum["regulationId"])
            if record["yearStart"] < json.loads(regulation["body"])["yearStart"]:
                raise AuthorizationError("The curriculum regulation is not effective for this admission year.", 422)
            if record["graduationYear"] <= int(record["yearStart"][:4]):
                raise AuthorizationError("Graduation year must follow admission year.", 422)

    def validate_curriculum(self, db, institution, record, program):
        semesters = set()
        subjects = set()
        core = total = 0
        for allocation in record["allocations"]:
            semester, subject_id = allocation["semester"], allocation["subjectId"]
            if semester > program["semesterCount"] or subject_id in subjects:
                raise AuthorizationError("Use a valid semester and map each subject once.", 422)
            subject = self.reference(db, institution, "subjects", subject_id)
            if subject["status"] != "active":
                raise AuthorizationError("Only active subjects may be allocated.", 422)
            snapshot = json.loads(subject["body"])
            semesters.add(semester)
            subjects.add(subject_id)
            total += snapshot["credits"]
            if allocation["category"] == "core":
                core += snapshot["credits"]
            if record["status"] == "published":
                allocation.update({key: snapshot[key] for key in ("name", "code", "credits")})
        if record["status"] == "published":
            record["semesterNames"] = program.get("semesterNames", [])
        if record["status"] == "published" and (
            semesters != set(range(1, program["semesterCount"] + 1)) or not core <= record["requiredCredits"] <= total
        ):
            raise AuthorizationError("Map subjects in every semester and set required credits between core and available credits.", 422)

    def periods(self, actor, institution, update=None):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE" if update else "BEGIN")
            permissions = effective_permissions(db, actor, institution)
            if "academic:read" not in permissions or (update and "academic:periods_manage" not in permissions):
                raise AuthorizationError("Academic period permission required.")
            data, version, _ = read_settings(db, institution)
            if update:
                if version != update.version:
                    raise AuthorizationError("Calendar settings changed. Reload before saving.", 409)
                protect_referenced_years(db, institution, data.academic, update.academic)
                if data.academic != update.academic:
                    before = data.academic.model_dump(mode="json")
                    data.academic = update.academic
                    CampusSettings.write(db, institution, data)
                    audit(db, actor, institution, "academic.periods.updated", str(institution),
                          {"before": before, "after": data.academic.model_dump(mode="json")})
                    version += 1
            today = datetime.now(ZoneInfo(data.regional.timezone)).date()
            return {"institutionId": institution, "version": version, "today": today.isoformat(),
                    "workingDays": data.regional.workingDays, "academic": data.academic.model_dump(mode="json")}

    def department_choices(self, institution, query):
        with self.store.connect() as db:
            return {"institutionId": institution, "items": [dict(row) for row in db.execute("""
                SELECT id, name, code FROM departments WHERE institution_id=? AND status!='archived'
                AND (instr(lower(name), lower(?)) OR instr(lower(code), lower(?)))
                ORDER BY name LIMIT 20
            """, (institution, query, query))]}

    def calendar(self, institution, start, end):
        if end < start or (end - start).days > 366:
            raise AuthorizationError("Select an ordered date range of at most 367 days.", 422)
        with self.store.connect() as db:
            db.execute("BEGIN")
            settings, _, _ = read_settings(db, institution)
            items = [
                {"name": term.name, "start": term.start.isoformat(), "end": term.end.isoformat(), "category": "term"}
                for year in settings.academic.years for term in year.terms
                if term.start <= end and term.end >= start
            ]
            items.extend({"name": holiday.name, "start": holiday.date.isoformat(), "end": holiday.date.isoformat(),
                          "category": "holiday"} for holiday in settings.academic.holidays if start <= holiday.date <= end)
            for row in db.execute("""
                SELECT body FROM academic_events WHERE institution_id=? AND status='active'
                AND json_extract(body, '$.start')<=? AND json_extract(body, '$.end')>=?
                ORDER BY json_extract(body, '$.start'), id
            """, (institution, end.isoformat(), start.isoformat())):
                event = json.loads(row["body"])
                items.append({key: event[key] for key in ("name", "start", "end", "category")})
            return {"institutionId": institution, "workingDays": settings.regional.workingDays,
                    "items": sorted(items, key=lambda item: (item["start"], item["name"]))}

    def overview(self, actor, institution):
        with self.store.connect() as db:
            db.execute("BEGIN")
            settings, _, _ = read_settings(db, institution)
            stats = {}
            for kind in ("programs", "subjects", "batches", "sections"):
                scope, params = self.scope(db, actor, institution, kind)
                stats[kind] = dict(db.execute(f"""
                    SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status='active') AS active
                    FROM academic_{kind} r WHERE {scope}
                """, params).fetchone())
            distributions = {}
            for kind, label, join in (
                ("programs", "d.name", "JOIN departments d ON d.id=r.departmentId"),
                ("subjects", "json_extract(r.body, '$.category')", ""),
            ):
                scope, params = self.scope(db, actor, institution, kind)
                distributions[kind] = [dict(row) for row in db.execute(f"""
                    SELECT {label} AS label, COUNT(*) AS count FROM academic_{kind} r {join}
                    WHERE {scope} AND r.status!='archived' GROUP BY {label} ORDER BY count DESC, label LIMIT 12
                """, params)]
            scope, params = self.scope(db, actor, institution, "events")
            today = datetime.now(ZoneInfo(settings.regional.timezone)).date().isoformat()
            events = [self.unpack(row) for row in db.execute(f"""
                SELECT r.* FROM academic_events r WHERE {scope} AND r.status='active'
                AND json_extract(r.body, '$.end')>=? ORDER BY json_extract(r.body, '$.start') LIMIT 5
            """, (*params, today))]
            return {"institutionId": institution, "stats": stats, "distributions": distributions, "events": events,
                    "currentYear": next((year.name for year in settings.academic.years if year.current), None)}
