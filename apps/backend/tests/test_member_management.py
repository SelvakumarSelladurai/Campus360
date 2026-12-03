import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from campus360.member_management import MemberManagement
from campus360.rbac import AuthorizationError
from campus360.store import AuthStore


class MemberManagementTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = AuthStore(Path(temp.name) / "members.sqlite3")
        self.store.initialize()
        self.store.initialize()
        self.logic = MemberManagement(self.store)
        with self.store.connect() as db:
            db.executemany("INSERT INTO institutions (id, name) VALUES (?, ?)", [(1, "One"), (2, "Two")])
            db.executemany("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, 'fixture')", [
                (1, "admin1@example.test", "Administrator"), (2, "student@example.test", "Student"),
                (3, "admin2@example.test", "Other Administrator"), (4, "shared@example.test", "Shared Student"),
            ])
            db.executemany("INSERT INTO memberships (user_id, institution_id, role) VALUES (?, ?, ?)", [
                (1, 1, "administrator"), (2, 1, "student"), (3, 2, "administrator"),
                (4, 1, "student"), (4, 2, "student"),
            ])

    def test_profile_edits_are_local_and_stale_edit_is_rejected(self):
        self.logic.edit_profile(1, 1, 4, "Campus One Name", None)
        self.assertEqual(self.logic.detail(1, 1, 4)["displayName"], "Campus One Name")
        self.assertIsNone(self.logic.detail(3, 2, 4)["displayName"])
        with self.assertRaises(AuthorizationError):
            self.logic.edit_profile(1, 1, 4, "Stale", None)
        with self.assertRaises(AuthorizationError):
            self.logic.detail(1, 1, 3)

    def test_archives_and_restores_without_deleting_role_or_dates(self):
        token = self.store.create_session(2, "fixture", None)
        self.logic.archive(1, 1, 2, True, False)
        self.assertEqual(self.store.resolve_session(token)["memberships"], [])
        self.assertEqual(self.store.member_directory(1, 1, "", 1, status="archived")["total"], 1)
        self.logic.archive(1, 1, 2, False, True)
        self.assertEqual(self.store.resolve_session(token)["activeInstitution"]["role"], "student")
        self.assertIsNone(self.logic.detail(1, 1, 2)["joinedAt"])
        with self.assertRaises(AuthorizationError):
            self.logic.archive(1, 1, 1, True, False)

    def test_bulk_revocation_is_atomic_and_scoped(self):
        token = self.store.create_session(2, "fixture", None)
        independent = self.store.create_session(4, "fixture", None)
        scoped = self.store.create_session(4, "fixture", None)
        self.store.select_institution(independent, 2)
        self.store.select_institution(scoped, 1)
        with self.assertRaises(AuthorizationError):
            self.logic.revoke_sessions(1, 1, [2, 3])
        self.assertIsNotNone(self.store.resolve_session(token))
        self.logic.revoke_sessions(1, 1, [2, 4])
        self.assertIsNone(self.store.resolve_session(token))
        self.assertIsNone(self.store.resolve_session(scoped))
        self.assertEqual(self.store.resolve_session(independent)["activeInstitution"]["id"], 2)

    def test_invitation_duplicate_expiry_and_acceptance(self):
        invite, token, _, _ = self.logic.issue(1, 1, email="new@example.test", role="faculty")
        with self.assertRaises(AuthorizationError):
            self.logic.issue(1, 1, email="new@example.test", role="faculty")
        with self.assertRaises(AuthorizationError):
            self.logic.revoke(3, 2, invite)
        self.assertTrue(self.store.accept_invitation(token, "New Faculty", "development password"))
        self.assertFalse(self.store.accept_invitation(token, "New Faculty", "development password"))
        found = self.store.member_directory(1, 1, "New Faculty", 1)["members"][0]
        self.assertEqual(found["role"], "faculty")
        self.assertIsNotNone(found["joinedAt"])
        old, expired, _, _ = self.logic.issue(1, 1, email="old@example.test", role="student")
        with self.store.connect() as db:
            db.execute("UPDATE invitations SET expires_at = 0, created_at = 1 WHERE id = ?", (old,))
        self.assertFalse(self.store.accept_invitation(expired, "Expired", "development password"))
        replacement, replacement_token, _, _ = self.logic.issue(1, 1, replace_id=old)
        self.assertNotEqual(old, replacement)
        self.assertTrue(self.store.accept_invitation(replacement_token, "Replacement", "development password"))

    def test_concurrent_approval_and_request_history(self):
        self.store.request_access("Applicant", "applicant@example.test", "One")
        self.store.request_access("Duplicate", "applicant@example.test", "One")
        page = self.logic.request_history(1, 1, "pending", "Applicant", 1)
        self.assertEqual(page["total"], 1)
        key = page["items"][0]["id"]
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.store.review_access(1, 1, key, "student"), range(2)))
        tasks = [item for item in results if item is not None]
        self.assertEqual(len(tasks), 1)
        self.store.finish_access_delivery(key, tasks[0]["invitation_id"], 1, 1, sent=True)
        history = self.logic.request_history(1, 1, "approved", "", 1)["items"][0]
        self.assertEqual(history["reviewer"], "Administrator")
        self.assertIsNotNone(history["reviewedAt"])
        self.store.request_access("Declined", "declined@example.test", "One")
        pending = self.logic.request_history(1, 1, "pending", "", 1)["items"][0]
        self.store.review_access(1, 1, pending["id"], None, "Could not confirm affiliation")
        self.assertEqual(self.logic.request_history(1, 1, "declined", "", 1)["items"][0]["reason"], "Could not confirm affiliation")
        self.assertEqual(self.logic.request_history(3, 2, "", "", 1)["total"], 0)
