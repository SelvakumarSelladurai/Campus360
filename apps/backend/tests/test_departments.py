import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from pydantic import ValidationError

from campus360.department_models import DepartmentProfile
from campus360.departments import Departments
from campus360.member_management import MemberManagement
from campus360.rbac import AuthorizationError, RoleStore
from campus360.store import AuthStore


class DepartmentTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = AuthStore(Path(folder.name) / "departments.sqlite")
        self.store.initialize()
        self.logic = Departments(self.store)
        with self.store.connect() as db:
            db.executemany("INSERT INTO institutions (id, name) VALUES (?, ?)", [(1, "Campus A"), (2, "Campus B")])
            db.executemany("INSERT INTO users (id,name,email,password_hash) VALUES (?,?,?,'fixture')",
                           [(n, f"User {n}", f"user{n}@example.test") for n in range(1, 9)])
            db.executemany("INSERT INTO memberships (user_id, institution_id, role) VALUES (?,?,?)", [
                (1, 1, "administrator"), (2, 2, "administrator"), (3, 1, "faculty"), (4, 1, "faculty"),
                (5, 1, "student"), (6, 2, "faculty"), (7, 1, "staff"), (8, 1, "hod"),
            ])

    def create(self, code="CS", institution=1, actor=1):
        return self.logic.save(actor, institution, DepartmentProfile(code=code, name=f"Department {code}"))

    def detail(self, department):
        return self.logic.detail(1, 1, department)

    def version(self, department):
        return self.detail(department)["department"]["version"]

    def assign(self, department, member):
        self.logic.assign(1, 1, department, self.version(department), member)
        return next(row["id"] for row in self.detail(department)["assignments"] if row["userId"] == member)

    def test_validation_updates_unique_codes_search_and_pagination(self):
        key = self.create("cs")
        self.assertEqual(self.detail(key)["department"]["code"], "CS")
        with self.assertRaises(AuthorizationError):
            self.create("CS")
        self.create("CS", 2, 2)
        with self.assertRaises(AuthorizationError):
            self.create("Forbidden", 1, 5)
        with self.assertRaises(ValidationError):
            DepartmentProfile(code="../", name="Invalid")
        updated = DepartmentProfile(code="CSC", name="Computer Science", email="dept@example.test")
        self.logic.save(1, 1, updated, key, 1)
        with self.assertRaises(AuthorizationError):
            self.logic.save(1, 1, updated, key, 1)
        for number in range(17):
            self.create(f"D{number:02d}")
        page = self.logic.list(1, 1, "", "active", 2, "code", "asc")
        self.assertEqual(page["total"], 18)
        self.assertEqual(len(page["items"]), 3)
        self.assertEqual(self.logic.list(1, 1, "computer", "", 1, "name", "asc")["total"], 1)
        self.assertEqual(self.logic.list(2, 2, "", "", 1, "name", "asc")["total"], 1)

    def test_hod_scope_and_cross_department_assignment(self):
        one, two = self.create(), self.create("IT")
        first = self.assign(one, 3)
        staff = self.assign(one, 7)
        other = self.assign(two, 4)
        for assignment in [staff, other]:
            with self.assertRaises(AuthorizationError):
                self.logic.head(1, 1, one, self.version(one), assignment)
        with self.assertRaises(AuthorizationError):
            self.logic.head(3, 1, one, self.version(one), first)
        self.logic.head(1, 1, one, self.version(one), first)
        session = self.store.create_session(3, "fixture", None)
        self.assertEqual(self.store.resolve_session(session)["permissions"], ["departments:read_assigned", "academic:read_assigned", "students:read_assigned", "faculty:read_assigned", "resources:read_assigned"])
        self.assertEqual(self.logic.list(3, 1, "", "", 1, "name", "asc")["total"], 1)
        self.assertEqual(self.logic.detail(3, 1, one)["department"]["id"], one)
        with self.assertRaises(AuthorizationError):
            self.logic.detail(3, 1, two)
        with self.assertRaises(AuthorizationError):
            self.logic.detail(2, 2, one)
        self.assertEqual(self.logic.list(8, 1, "", "", 1, "name", "asc")["total"], 0)
        self.logic.status(1, 1, one, self.version(one), "inactive")
        self.assertEqual(self.store.resolve_session(session)["permissions"], [])

    def test_concurrent_head_updates_allow_one_and_preserve_history(self):
        key = self.create()
        candidates = [self.assign(key, member) for member in (3, 4)]
        version = self.version(key)

        def choose(candidate):
            try:
                self.logic.head(1, 1, key, version, candidate)
                return True
            except AuthorizationError as error:
                self.assertEqual(error.status, 409)
                return False

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(choose, candidates))
        self.assertEqual(sum(outcomes), 1)
        self.assertEqual(len(self.detail(key)["heads"]), 1)
        self.logic.head(1, 1, key, self.version(key), candidates[outcomes.index(False)])
        self.assertEqual(len(self.detail(key)["heads"]), 2)
        self.assertIsNotNone(self.detail(key)["heads"][1]["endedAt"])

    def test_archival_requires_closed_assignments_and_preserves_audit(self):
        key = self.create()
        assignment = self.assign(key, 3)
        with self.assertRaises(AuthorizationError):
            self.assign(key, 3)
        with self.assertRaises(AuthorizationError):
            self.assign(key, 5)
        with self.assertRaises(AuthorizationError):
            self.assign(key, 6)
        self.logic.head(1, 1, key, self.version(key), assignment)
        with self.assertRaises(AuthorizationError):
            RoleStore(self.store).update_member(1, 1, 3, "student", False, "faculty", False)
        with self.assertRaises(AuthorizationError):
            MemberManagement(self.store).archive(1, 1, 3, True, False)
        with self.assertRaises(AuthorizationError):
            self.logic.unassign(1, 1, key, self.version(key), assignment)
        self.logic.status(1, 1, key, self.version(key), "inactive")
        with self.assertRaises(AuthorizationError):
            self.logic.status(1, 1, key, self.version(key), "archived")
        self.logic.head(1, 1, key, self.version(key), None)
        self.logic.unassign(1, 1, key, self.version(key), assignment)
        self.logic.status(1, 1, key, self.version(key), "archived")
        result = self.detail(key)
        self.assertEqual(result["department"]["status"], "archived")
        self.assertEqual(len(result["previousAssignments"]), 1)
        self.assertIn("department.head_removed", {event["action"] for event in result["events"]})
        with self.assertRaises(AuthorizationError):
            self.logic.status(1, 1, key, self.version(key), "active")
        with self.assertRaises(sqlite3.IntegrityError):
            with self.store.connect() as db:
                db.execute("DELETE FROM departments WHERE id = ?", (key,))

    def test_migration_is_repeatable_and_keeps_existing_rows(self):
        key = self.create()
        self.assign(key, 3)
        self.store.initialize()
        self.assertEqual(self.detail(key)["assignmentCount"], 1)
        self.assertIn("departments:create", self.store.resolve_session(self.store.create_session(1, "fixture", None))["permissions"])
