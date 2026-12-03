import sqlite3
import tempfile
import unittest
from pathlib import Path

from campus360.rbac import AuthorizationError, RoleStore, effective_permissions
from campus360.store import AuthStore


class RoleTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.store = AuthStore(Path(self.directory.name) / "test.sqlite3")
        self.roles = RoleStore(self.store)
        self.store.initialize()
        with self.store.connect() as db:
            db.executemany("INSERT INTO institutions (id, name) VALUES (?, ?)", [(1, "Campus A"), (2, "Campus B")])
            db.executemany(
                "INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)",
                [(user, f"user{user}@example.test", f"User {user}", "fixture-hash") for user in range(1, 5)],
            )
            db.executemany("INSERT INTO memberships (user_id, institution_id, role) VALUES (?, ?, ?)", [
                (1, 1, "administrator"), (2, 1, "faculty"),
                (3, 2, "administrator"), (4, 2, "student"),
            ])

    def create_role(self, permissions=None):
        return self.roles.save(1, 1, None, "Analyst", "", permissions or ["dashboard:read"], None)

    def permissions(self, user, institution):
        with self.store.connect() as db:
            return effective_permissions(db, user, institution)

    def test_assignment_and_permission_changes_are_live_in_existing_session(self):
        token = self.store.create_session(2, "fixture-hash", None)
        self.assertEqual(self.store.resolve_session(token)["permissions"], [])
        role = self.create_role()
        self.roles.update_member(1, 1, 2, role, False, "faculty", False)
        self.assertEqual(self.store.resolve_session(token)["permissions"], ["dashboard:read"])
        self.roles.save(1, 1, role, "Analyst", "Directory access", ["members:read"], 1)
        self.assertEqual(self.store.resolve_session(token)["permissions"], ["members:read"])
        self.assertIsNone(self.store.administrator_dashboard(2, 1))
        self.assertEqual(self.store.member_directory(2, 1, "", 1)["total"], 2)

    def test_cannot_delegate_management_or_assign_platform_role(self):
        with self.assertRaises(AuthorizationError):
            self.create_role(["roles:manage"])
        with self.assertRaises(AuthorizationError):
            self.roles.save(2, 1, None, "Forged", "", ["dashboard:read"], None)
        with self.assertRaises(AuthorizationError):
            self.roles.update_member(1, 1, 2, "super_admin", False, "faculty", False)

    def test_cross_institution_records_and_roles_are_unavailable(self):
        role = self.create_role()
        with self.assertRaises(AuthorizationError):
            self.roles.save(3, 2, role, "Taken", "", [], 1)
        with self.assertRaises(AuthorizationError):
            self.roles.update_member(3, 2, 4, role, False, "student", False)
        with self.assertRaises(AuthorizationError):
            self.roles.update_member(1, 1, 4, "student", False, "student", False)
        with self.assertRaises(sqlite3.IntegrityError):
            with self.store.connect() as db:
                db.execute("UPDATE memberships SET role = ? WHERE user_id = 4", (role,))

    def test_system_role_and_last_admin_are_protected(self):
        with self.assertRaises(AuthorizationError):
            self.roles.delete(1, 1, "administrator", 1)
        with self.assertRaises(AuthorizationError):
            self.roles.save(1, 1, "administrator", "Altered", "", [], 1)
        with self.assertRaises(AuthorizationError):
            self.roles.update_member(1, 1, 1, "faculty", True, "administrator", False)
        self.assertIn("roles:manage", self.permissions(1, 1))

    def test_suspension_and_audit_logs(self):
        role = self.create_role()
        self.roles.update_member(1, 1, 2, role, False, "faculty", False)
        token = self.store.create_session(2, "fixture-hash", None)
        self.roles.update_member(1, 1, 2, role, True, role, False)
        session = self.store.resolve_session(token)
        self.assertEqual(session["permissions"], [])
        self.assertEqual(session["memberships"], [])
        self.assertFalse(self.store.select_institution(token, 1))
        with self.assertRaises(AuthorizationError):
            self.roles.logs(2, 1)
        self.assertEqual(self.roles.logs(3, 2), [])
        self.assertEqual({row["action"] for row in self.roles.logs(1, 1)}, {
            "role.created", "member.role_changed", "member.suspended",
        })
        self.roles.update_member(1, 1, 2, role, False, role, True)
        self.assertEqual(self.store.resolve_session(token)["permissions"], ["dashboard:read"])

    def test_version_conflicts_and_roles_in_use(self):
        role = self.create_role()
        self.roles.save(1, 1, role, "Updated", "", [], 1)
        with self.assertRaises(AuthorizationError):
            self.roles.save(1, 1, role, "Stale", "", [], 1)
        self.roles.update_member(1, 1, 2, role, False, "faculty", False)
        with self.assertRaises(AuthorizationError):
            self.roles.delete(1, 1, role, 2)

    def test_legacy_schema_and_unknown_roles_are_preserved_but_denied(self):
        legacy = AuthStore(Path(self.directory.name) / "legacy.sqlite3")
        with legacy.connect() as db:
            db.executescript("""
                CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, name TEXT, password_hash TEXT);
                CREATE TABLE institutions (id INTEGER PRIMARY KEY, name TEXT);
                CREATE TABLE memberships (user_id INTEGER, institution_id INTEGER, role TEXT,
                    PRIMARY KEY (user_id, institution_id));
                INSERT INTO institutions VALUES (1, 'Legacy');
                INSERT INTO users VALUES (1, 'admin@example.test', 'Admin', 'fixture-hash'),
                                         (2, 'other@example.test', 'Other', 'fixture-hash');
                INSERT INTO memberships VALUES (1, 1, 'administrator'), (2, 1, 'unknown');
            """)
        legacy.initialize()
        legacy.initialize()
        with legacy.connect() as db:
            self.assertIn("roles:manage", effective_permissions(db, 1, 1))
            self.assertEqual(effective_permissions(db, 2, 1), set())
            self.assertEqual(db.execute("SELECT COUNT(*) FROM memberships").fetchone()[0], 2)
