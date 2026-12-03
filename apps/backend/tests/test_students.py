import asyncio

import csv
import io
import json

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from campus360.academic import AcademicStore
from campus360.academic_models import PeriodsUpdate
from campus360.department_models import DepartmentProfile
from campus360.departments import Departments
from campus360.main import create_app

from campus360.rbac import AuthorizationError, RoleStore
from campus360.store import AuthStore
from campus360.student_models import StudentAdmission, StudentBulkArchive, StudentChange
from campus360.students import CSV_FIELDS, Students, safe_csv


class StudentTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.store = AuthStore(Path(temporary.name) / "students.sqlite")
        self.store.initialize()
        self.sis = Students(self.store)
        self.academic = AcademicStore(self.store)
        self.departments = Departments(self.store)
        self.start = "2022-08-01"
        self.second = "2023-01-02"
        with self.store.connect() as db:
            db.executemany("INSERT INTO institutions(id,name) VALUES (?,?)", [(1, "Campus A"), (2, "Campus B")])
            users = [(1, 1, "administrator"), (2, 2, "administrator"), (3, 1, "faculty"), (4, 1, "student"), (5, 1, "student")]
            for user, institution, role in users:
                db.execute("INSERT INTO users(id,name,email,password_hash) VALUES (?,?,?,'fixture')",
                           (user, f"User {user}", f"test{user}@example.test"))
                db.execute("INSERT INTO memberships(user_id,institution_id,role) VALUES (?,?,?)", (user, institution, role))
        years = [{"name": "2022–23", "start": self.start, "end": "2023-06-01", "current": True,
                  "terms": [{"name": "Fall", "start": self.start, "end": "2022-12-01"},
                            {"name": "Spring", "start": self.second, "end": "2023-05-20"}]}]
        self.academic.periods(1, 1, PeriodsUpdate(version=0, academic={"years": years}))
        self.academic.periods(2, 2, PeriodsUpdate(version=0, academic={"years": years}))
        self.department, self.section, self.other_section = self.setup_program(1, "CS", 2)
        self.department_two, self.section_two, _ = self.setup_program(1, "EE", 2)
        _, self.other_campus, _ = self.setup_program(2, "CS", 2)

    def setup_program(self, institution, code, capacity):
        def create(kind, suffix, **fields):
            return self.academic.save(institution, institution, kind, 0,
                                      {"name": code + suffix, "code": code + suffix, **fields})["id"]

        department = self.departments.save(institution, institution, DepartmentProfile(code=code, name=code))
        degree = create("degrees", "D", level="undergraduate")
        program = create("programs", "P", degreeId=degree, departmentId=department, semesterCount=2, durationMonths=12)
        subject_ids = [create("subjects", str(i), departmentId=department, category="theory", credits=3) for i in (1, 2)]
        regulation = create("regulations", "R", yearStart=self.start)
        allocations = [{"semester": semester, "subjectId": key, "category": "core"} for semester, key in enumerate(subject_ids, 1)]
        curriculum = create("curricula", "C", programId=program, regulationId=regulation, revision=1,
                            requiredCredits=6, allocations=allocations)
        self.academic.save(institution, institution, "curricula", 1, {
            "name": code + "C", "code": code + "C", "programId": program, "regulationId": regulation,
            "revision": 1, "requiredCredits": 6, "allocations": allocations, "status": "published",
        }, curriculum)
        batch = create("batches", "B", programId=program, curriculumId=curriculum, yearStart=self.start, graduationYear=2023)
        section = create("sections", "A", batchId=batch, capacity=capacity)
        other = create("sections", "Z", batchId=batch, capacity=capacity)
        return department, section, other

    def placement(self, number, section=None, semester=1, term=None):
        return {"sectionId": section or self.section, "semester": semester, "rollNumber": f"R{number}",
                "termStart": term or self.start, "effectiveOn": term or self.start}

    def payload(self, number, section=None, email=None):
        return StudentAdmission(profile={"name": f"Student {number}", "email": email or f"student{number}@example.test",
                                         "phone": "+1 555 0120", "guardians": [{"name": "Test contact", "relationship": "Guardian"}]},
                                registrationNumber=f"REG{number}", admissionNumber=f"ADM{number}",
                                placement=self.placement(number, section))

    def admit(self, number, section=None, email=None):
        return self.sis.admit(1, 1, self.payload(number, section, email))["id"]

    def detail(self, student):
        return self.sis.detail(1, 1, student)

    def change(self, student, action, version, date=None, placement=None):
        return self.sis.change(1, 1, student, StudentChange(version=version, action=action,
                                                           effectiveOn=date or self.start, placement=placement))

    def test_admission_identity_isolation_search_and_audit(self):
        first = self.admit(1)
        self.assertEqual(self.detail(first)["student"]["studentNumber"], "STU-000001")
        with self.assertRaises(AuthorizationError):
            self.admit(1)
        with self.assertRaises(AuthorizationError):
            self.admit(2, self.other_campus)
        with self.assertRaises(AuthorizationError):
            self.sis.admit(4, 1, self.payload(2))
        with self.assertRaises(AuthorizationError):
            self.sis.detail(2, 2, first)
        other = self.admit(2, self.section_two)
        self.departments.assign(1, 1, self.department, 1, 3)
        assignment = self.departments.detail(1, 1, self.department)["assignments"][0]["id"]
        self.departments.head(1, 1, self.department, 2, assignment)
        self.assertIsNone(self.sis.detail(3, 1, first)["student"]["profile"])
        with self.assertRaises(AuthorizationError):
            self.sis.detail(3, 1, other)
        self.assertEqual(self.sis.list(3, 1, "student1@example.test", "", {}, 1, "name", "asc")["total"], 0)
        self.assertEqual(self.sis.list(1, 1, "student1@example.test", "", {}, 1, "name", "asc")["total"], 1)
        self.assertEqual(self.sis.list(3, 1, "", "", {}, 1, "name", "asc")["total"], 1)
        self.assertEqual(self.sis.references(3, 1, "sections", "", 1)["total"], 1)
        self.assertEqual(self.sis.overview(1, 1)["stats"]["active"], 2)
        with self.store.connect() as db:
            audit = db.execute("SELECT details FROM audit_logs WHERE action='students.admitted'").fetchone()[0]
            self.assertNotIn("example.test", audit)
            self.assertNotIn("Guardian", audit)
            self.assertEqual(list(db.execute("PRAGMA foreign_key_check")), [])
        self.store.initialize()
        self.assertEqual(self.detail(first)["historyTotal"], 1)

    def test_capacity_is_serialized_and_roll_is_scoped(self):
        self.admit(0)
        def try_admission(number):
            try:
                self.admit(number)
                return 201
            except AuthorizationError as error:
                return error.status
        with ThreadPoolExecutor(2) as executor:
            self.assertEqual(sorted(executor.map(try_admission, [1, 2])), [201, 409])
        second = self.payload(3, self.other_section)
        second.placement.rollNumber = "R0"
        self.sis.admit(1, 1, second)
        again = self.payload(4, self.other_section)
        again.placement.rollNumber = "R0"
        with self.assertRaises(AuthorizationError):
            self.sis.admit(1, 1, again)
        self.assertEqual(self.sis.overview(1, 1)["stats"]["total"], 3)

    def test_progression_transfer_and_completion_history(self):
        key = self.admit(1)
        with self.assertRaises(AuthorizationError):
            self.change(key, "complete", 1)
        with self.assertRaises(AuthorizationError):
            self.change(key, "promote", 1, placement=self.placement(1, semester=2))
        self.change(key, "transfer", 1, placement=self.placement(1, self.other_section))
        with self.assertRaises(AuthorizationError):
            self.change(key, "withdraw", 1)
        self.change(key, "promote", 2, self.second, self.placement(1, self.other_section, 2, self.second))
        self.change(key, "complete", 3, self.second)
        self.change(key, "graduate", 4, self.second)
        snapshot = self.detail(key)
        self.assertEqual(snapshot["student"]["status"], "graduated")
        self.assertEqual([row["semester"] for row in snapshot["history"]], [2, 1, 1])
        self.assertEqual(snapshot["history"][2]["endsOn"], self.start)
        self.assertEqual(snapshot["history"][0]["revision"], 1)
        with self.assertRaises(AuthorizationError):
            self.academic.periods(1, 1, PeriodsUpdate(version=1, academic={}))

    def test_linked_student_can_only_access_own_record(self):
        first = self.admit(4, email="test4@example.test")
        second = self.admit(5, email="test5@example.test")
        with self.assertRaises(AuthorizationError):
            self.sis.account(4, 1, first, 1)
        self.sis.account(1, 1, first, 1)
        self.sis.account(1, 1, second, 1)
        token = self.store.create_session(4, "fixture", None)
        self.assertIn("students:read_self", self.store.resolve_session(token)["permissions"])
        self.assertEqual(self.sis.detail(4, 1)["student"]["id"], first)
        with self.assertRaises(AuthorizationError):
            self.sis.detail(4, 1, second)
        RoleStore(self.store).update_member(1, 1, 4, "student", True, "student", False)
        with self.assertRaises(AuthorizationError):
            self.sis.detail(4, 1)
        access = self.store.resolve_session(token)
        self.assertTrue(access is None or "students:read_self" not in access["permissions"])

    def test_preview_atomic_import_retry_and_export(self):
        def content(*numbers):
            out = io.StringIO()
            writer = csv.writer(out)
            writer.writerow(CSV_FIELDS)
            for number in numbers:
                writer.writerow([f"=Student {number}", f"student{number}@example.test", f"REG{number}", "",
                                 self.other_section, 1, self.start, self.start, f"R{number}"])
            return out.getvalue()
        valid = content(1, 2)
        self.assertEqual(self.sis.import_csv(1, 1, valid, True)["errors"], [])
        self.assertEqual(self.sis.overview(1, 1)["stats"]["total"], 0)
        self.assertEqual(len(self.sis.import_csv(1, 1, content(1, 1), False)["errors"]), 1)
        self.assertEqual(self.sis.overview(1, 1)["stats"]["total"], 0)
        self.assertEqual(self.sis.import_csv(1, 1, valid, False)["imported"], 2)
        self.assertTrue(self.sis.import_csv(1, 1, valid, False)["alreadyImported"])
        exported = self.sis.export(1, 1)
        self.assertIn("'=Student", exported)
        self.assertNotIn("@example.test", exported)
        self.assertEqual(safe_csv("  +123"), "'  +123")

    def test_bulk_archive_rolls_back_if_any_record_is_ineligible(self):
        first, second = self.admit(1), self.admit(2)
        self.change(first, "withdraw", 1)
        batch = StudentBulkArchive(effectiveOn=self.start, students=[{"id": first, "version": 2}, {"id": second, "version": 1}])
        with self.assertRaises(AuthorizationError):
            self.sis.bulk_archive(1, 1, batch)
        self.assertEqual(self.detail(first)["student"]["status"], "withdrawn")
        self.change(second, "withdraw", 1)
        batch.students[1].version = 2
        self.assertEqual(self.sis.bulk_archive(1, 1, batch)["archived"], 2)
        self.assertEqual(self.detail(first)["historyTotal"], 1)

    def test_http_admission_and_student_portal_authorization(self):
        app = create_app(self.store.path, secure_cookie=False)
        admin = self.store.create_session(1, "fixture", None)
        student = self.store.create_session(4, "fixture", None)

        async def request(method, path, *, token=None, body=None, origin="http://localhost:5173"):
            messages = []
            sent = False

            async def receive():
                nonlocal sent
                if sent:
                    await asyncio.Event().wait()
                sent = True
                return {"type": "http.request", "body": json.dumps(body).encode(), "more_body": False}

            async def send(message):
                messages.append(message)

            headers = [(b"content-type", b"application/json"), (b"origin", origin.encode())]
            if token:
                headers.append((b"cookie", f"campus360_session={token}".encode()))
            scope = {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"},
                     "method": method, "scheme": "http", "path": path, "root_path": "",
                     "query_string": b"", "headers": headers, "server": ("localhost", 9000)}
            await app(scope, receive, send)
            start = next(message for message in messages if message["type"] == "http.response.start")
            data = b"".join(message["body"] for message in messages if message["type"] == "http.response.body")
            return start["status"], json.loads(data) if data else None

        async def run():
            api = "/api/workspace/students"
            profile = self.payload(4, email="test4@example.test").model_dump(mode="json")
            self.assertEqual((await request("POST", api, token=student, body=profile))[0], 403)
            self.assertEqual((await request("POST", api, token=admin, body=profile, origin="https://other.test"))[0], 403)
            status, response = await request("POST", api, token=admin, body=profile)
            self.assertEqual(status, 201)
            key = response["id"]
            self.assertEqual((await request("PUT", f"{api}/{key}/account", token=admin, body={"version": 1}))[0], 204)
            self.assertEqual((await request("GET", f"{api}/{key}", token=student))[0], 403)
            status, response = await request("GET", "/api/workspace/student-portal", token=student)
            self.assertEqual(status, 200)
            self.assertEqual(response["student"]["id"], key)

        asyncio.run(run())
