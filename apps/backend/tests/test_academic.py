import json
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

from pydantic import ValidationError

from campus360.academic import AcademicStore
from campus360.academic_models import PeriodsUpdate
from campus360.campus_settings import CampusSettings, read_settings
from campus360.department_models import DepartmentProfile
from campus360.departments import Departments
from campus360.rbac import AuthorizationError
from campus360.store import AuthStore


class AcademicTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.store = AuthStore(Path(directory.name) / "academic.sqlite")
        self.store.initialize()
        self.academic = AcademicStore(self.store)
        self.departments = Departments(self.store)
        with self.store.connect() as db:
            db.executemany("INSERT INTO institutions(id,name) VALUES (?,?)", [(1, "Campus A"), (2, "Campus B")])
            for user, campus, role in [(1, 1, "administrator"), (2, 2, "administrator"), (3, 1, "faculty"), (4, 1, "student")]:
                db.execute("INSERT INTO users(id,name,email,password_hash) VALUES (?,?,?,'fixture')",
                           (user, f"Test {user}", f"test{user}@example.test"))
                db.execute("INSERT INTO memberships(user_id,institution_id,role) VALUES (?,?,?)", (user, campus, role))
        self.department = self.departments.save(1, 1, DepartmentProfile(code="CS", name="Computing"))
        self.year = {
            "name": "2026–27", "start": "2026-06-01", "end": "2027-04-30", "current": True,
            "terms": [{"name": "Autumn", "start": "2026-06-10", "end": "2026-11-30"}],
        }
        self.academic.periods(1, 1, PeriodsUpdate(version=0, academic={"years": [self.year]}))

    def add(self, kind, code, *, actor=1, institution=1, **fields):
        return self.academic.save(actor, institution, kind, 0, {"code": code, "name": code, **fields})["id"]

    def record(self, kind, key, actor=1, institution=1):
        return self.academic.get(actor, institution, kind, key)["record"]

    def edit(self, kind, key, **changes):
        current = self.record(kind, key)
        version = current.pop("version")
        for field in ("id", "createdAt", "updatedAt"):
            current.pop(field)
        if kind == "curricula":
            current.pop("semesterNames", None)

            current["allocations"] = [{field: item[field] for field in ("semester", "subjectId", "category")}
                                      for item in current["allocations"]]
        return self.academic.save(1, 1, kind, version, {**current, **changes}, key)

    def create_program(self, department=None, code="BSC"):
        degree = self.add("degrees", f"{code}DG", level="undergraduate")
        return self.add("programs", code, degreeId=degree, departmentId=department or self.department,
                        durationMonths=12, semesterCount=2)

    def curriculum(self):
        program = self.create_program()
        regulation = self.add("regulations", "R26", yearStart=self.year["start"])
        subjects = [self.add("subjects", f"CS{i}", departmentId=self.department, category="theory", credits=3) for i in (1, 2)]
        allocations = [{"semester": i, "subjectId": subject, "category": "core"} for i, subject in enumerate(subjects, 1)]
        curriculum = self.add("curricula", "CV1", programId=program, regulationId=regulation,
                              requiredCredits=6, revision=1, allocations=allocations)
        return program, regulation, subjects, allocations, curriculum

    def test_scope_relationship_and_migration(self):
        program = self.create_program()
        with self.assertRaises(AuthorizationError):
            self.add("degrees", "BSCDG", level="undergraduate")
        with self.assertRaises(AuthorizationError):
            self.add("programs", "INVALID", actor=2, institution=2, degreeId=1,
                     departmentId=self.department, durationMonths=12, semesterCount=2)
        with self.assertRaises(AuthorizationError):
            self.record("programs", program, 2, 2)
        with self.assertRaises(AuthorizationError):
            self.add("degrees", "DENIED", actor=4, level="undergraduate")
        other = self.departments.save(1, 1, DepartmentProfile(code="EE", name="Electronics"))
        other_program = self.create_program(other, "EE")
        self.departments.assign(1, 1, self.department, 1, 3)
        assignment = self.departments.detail(1, 1, self.department)["assignments"][0]["id"]
        self.departments.head(1, 1, self.department, 2, assignment)
        self.assertEqual(self.record("programs", program, 3)["name"], "BSC")
        with self.assertRaises(AuthorizationError):
            self.record("programs", other_program, 3)
        self.assertEqual(self.academic.overview(3, 1)["stats"]["programs"]["total"], 1)
        self.store.initialize()
        self.assertEqual(self.record("programs", program)["version"], 1)
        with self.store.connect() as db:
            self.assertEqual(list(db.execute("PRAGMA foreign_key_check")), [])

    def test_curriculum_publication_snapshot_and_archival(self):
        program, regulation, subjects, allocations, curriculum = self.curriculum()
        with self.assertRaises(AuthorizationError):
            self.edit("curricula", curriculum, status="published", allocations=allocations[:1])
        with self.assertRaises(AuthorizationError):
            self.edit("curricula", curriculum, allocations=[{**allocations[0], "semester": 3}])
        with self.assertRaises(AuthorizationError):
            self.edit("curricula", curriculum, allocations=allocations + allocations[:1])
        self.edit("curricula", curriculum, status="published")
        self.edit("subjects", subjects[0], name="Changed", credits=4)
        self.assertEqual(self.record("curricula", curriculum)["allocations"][0]["credits"], 3)
        with self.assertRaises(AuthorizationError):
            self.edit("curricula", curriculum, requiredCredits=5)
        with self.assertRaises(AuthorizationError):
            self.add("curricula", "DUPLICATE", programId=program, regulationId=regulation, requiredCredits=7, revision=1)
        self.add("curricula", "CV2", programId=program, regulationId=regulation, requiredCredits=7, revision=2, allocations=allocations)
        batch = self.add("batches", "B26", programId=program, curriculumId=curriculum,
                         yearStart=self.year["start"], graduationYear=2027)
        section = self.add("sections", "A", batchId=batch, capacity=30)
        with self.assertRaises(AuthorizationError):
            self.add("sections", "a", batchId=batch, capacity=10)
        with self.assertRaises(AuthorizationError):
            self.edit("curricula", curriculum, status="archived")
        with self.assertRaises(AuthorizationError):
            self.edit("batches", batch, status="archived")
        self.edit("sections", section, status="archived")
        self.edit("batches", batch, status="archived")
        self.edit("curricula", curriculum, status="archived")
        self.assertEqual(self.record("batches", batch)["curriculumId"], curriculum)
        self.assertEqual(self.record("curricula", curriculum)["allocations"][0]["credits"], 3)
        with self.store.connect() as db:
            audits = db.execute("SELECT details FROM audit_logs WHERE action='academic.curricula.updated'").fetchall()
            self.assertTrue(any(json.loads(row[0]).get("status", {}).get("after") == "published" for row in audits))

    def test_period_integrity_calendar_and_versions(self):
        self.add("regulations", "REG", yearStart=self.year["start"])
        with self.assertRaises(ValidationError):
            PeriodsUpdate(version=1, academic={"years": [self.year, self.year]})
        with self.assertRaises(AuthorizationError):
            self.academic.periods(1, 1, PeriodsUpdate(version=0, academic={}))
        with self.store.connect() as db:
            settings, version, _ = read_settings(db, 1)
        settings.academic.years = []
        with self.assertRaises(AuthorizationError):
            CampusSettings(self.store).save(1, 1, version, settings)
        with self.assertRaises(AuthorizationError):
            self.add("events", "EVENT", start="2026-06-22", end="2026-06-21", category="academic")
        self.add("events", "WELCOME", start="2026-06-15", end="2026-06-16", category="academic")
        snapshot = self.academic.calendar(1, date(2026, 6, 1), date(2026, 6, 30))
        self.assertEqual([item["category"] for item in snapshot["items"]], ["term", "academic"])

    def test_concurrent_updates_and_database_tenant_constraint(self):
        program = self.create_program()
        data = self.record("programs", program)
        for field in ("id", "createdAt", "updatedAt", "version"):
            data.pop(field)

        def update(name):
            try:
                self.academic.save(1, 1, "programs", 1, {**data, "name": name}, program)
                return 200
            except AuthorizationError as error:
                return error.status

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(update, ["Version A", "Version B"])), [200, 409])
        with self.store.connect() as db, self.assertRaises(sqlite3.IntegrityError):
            db.execute("UPDATE academic_programs SET institution_id=2 WHERE id=?", (program,))

    def test_directory_filters_and_pagination(self):
        for i in range(17):
            self.add("degrees", f"DEG{i:02d}", level="undergraduate", status="active" if i % 2 else "inactive")
        page = self.academic.list(1, 1, "degrees", "deg", "", 2, "code", "desc")
        self.assertEqual([item["code"] for item in page["items"]], ["DEG01", "DEG00"])
        self.assertEqual(page["total"], 17)
        self.assertEqual(self.academic.list(1, 1, "degrees", "", "active", 1, "name", "asc")["total"], 8)

    def test_publishing_is_separate_from_draft_management(self):
        _, _, _, allocations, curriculum = self.curriculum()
        with self.store.connect() as db:
            db.execute("INSERT INTO roles(id, institution_id, name) VALUES ('curriculum-editor', 1, 'Curriculum editor')")
            db.executemany("INSERT INTO role_permissions(role_id, permission_id) VALUES ('curriculum-editor', ?)",
                           [("academic:read",), ("academic:curricula_manage",)])
            db.execute("UPDATE memberships SET role='curriculum-editor' WHERE user_id=4 AND institution_id=1")
        snapshot = self.record("curricula", curriculum)
        payload = {key: snapshot[key] for key in
                   ("code", "name", "programId", "regulationId", "revision", "requiredCredits", "status")}
        self.academic.save(4, 1, "curricula", 1, {**payload, "name": "Revised draft", "allocations": allocations}, curriculum)
        with self.assertRaises(AuthorizationError) as forbidden:
            self.academic.save(4, 1, "curricula", 2,
                               {**payload, "allocations": allocations, "status": "published"}, curriculum)
        self.assertEqual(forbidden.exception.status, 403)
        self.assertEqual(self.record("curricula", curriculum)["status"], "draft")
