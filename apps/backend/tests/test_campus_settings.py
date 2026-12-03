import tempfile
import unittest
from io import BytesIO
from pathlib import Path

from PIL import Image, PngImagePlugin
from pydantic import ValidationError

from campus360.campus_settings import CampusSettings, sanitize_logo
from campus360.member_management import MemberManagement
from campus360.rbac import AuthorizationError, RoleStore
from campus360.settings_models import Academic, Branding, General, InstitutionSettings, MembershipPolicy, Regional
from campus360.store import AuthStore


class CampusSettingsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = AuthStore(Path(temp.name) / "campus.sqlite3")
        self.store.initialize()
        self.store.initialize()
        self.logic = CampusSettings(self.store)
        with self.store.connect() as db:
            db.executemany("INSERT INTO institutions (id, name) VALUES (?, ?)", [(1, "Campus A"), (2, "Campus B")])
            db.executemany("INSERT INTO users (id,email,name,password_hash) VALUES (?,?,'Fixture','hashed')",
                           [(1, "admin-a@example.test"), (2, "admin-b@example.test"), (3, "student@example.test")])
            db.executemany("INSERT INTO memberships (user_id,institution_id,role) VALUES (?,?,?)",
                           [(1, 1, "administrator"), (2, 2, "administrator"), (3, 1, "student")])

    def test_settings_validate_profile_regional_and_accent(self):
        for build in [
            lambda: General(name=" ", code=".."),
            lambda: General(name="Sample", website="javascript:alert(1)"),
            lambda: Regional(timezone="Invalid/Zone"),
            lambda: Regional(opensAt="18:00", closesAt="09:00"),
            lambda: Branding(accent="#ffffff"),
        ]:
            with self.assertRaises(ValidationError):
                build()

    def test_academic_rejects_overlapping_years_and_out_of_range_terms(self):
        first = {"name": "Year 1", "start": "2026-01-01", "end": "2026-12-31", "current": True}
        second = {"name": "Year 2", "start": "2026-12-30", "end": "2027-12-31"}
        with self.assertRaises(ValidationError):
            Academic(years=[first, second])
        with self.assertRaises(ValidationError):
            Academic(years=[{**first, "terms": [{"name": "Out of range", "start": "2027-01-01", "end": "2027-05-01"}]}])
        with self.assertRaises(ValidationError):
            Academic(years=[first, {**second, "start": "2027-01-01", "current": True}])

    def test_permission_isolation_version_and_audit_redaction(self):
        config = InstitutionSettings(general=General(name="Campus A Updated", code="ca-01", email="office@example.test"))
        with self.assertRaises(AuthorizationError):
            self.logic.save(3, 1, 0, config)
        with self.assertRaises(AuthorizationError):
            self.logic.get(2, 1)
        saved = self.logic.save(1, 1, 0, config)
        self.assertEqual(saved["settings"]["general"]["code"], "CA-01")
        self.assertEqual(saved["version"], 1)
        self.assertEqual(self.logic.get(1, 1), saved)
        with self.assertRaises(AuthorizationError):
            self.logic.save(1, 1, 0, config)
        with self.assertRaises(AuthorizationError):
            self.logic.save(2, 2, 0, InstitutionSettings(general=General(name="Campus B", code="CA-01")))
        rows = RoleStore(self.store).logs(1, 1)
        self.assertEqual(rows[0]["details"]["email"], {"redacted": True})
        self.assertEqual(self.logic.get(2, 2)["settings"]["general"]["name"], "Campus B")

    def test_logo_validation_storage_and_removal(self):
        buffer = BytesIO()
        metadata = PngImagePlugin.PngInfo()
        metadata.add_text("comment", "strip me")
        Image.new("RGB", (64, 64), "blue").save(buffer, "PNG", pnginfo=metadata)
        image = sanitize_logo(buffer.getvalue(), "image/png")
        self.assertNotIn(b"strip me", image)
        with self.assertRaises(AuthorizationError):
            sanitize_logo(buffer.getvalue(), "image/jpeg")
        with self.assertRaises(AuthorizationError):
            sanitize_logo(b"x" * 1048577, "image/png")
        self.assertTrue(self.logic.set_logo(1, 1, 0, image)["hasLogo"])
        self.assertEqual(self.logic.logo(1), image)
        self.assertIsNone(self.logic.logo(2))
        self.assertFalse(self.logic.set_logo(1, 1, 1, None)["hasLogo"])

    def test_membership_policy_applies_in_existing_workflows(self):
        settings = InstitutionSettings(
            general=General(name="Campus A"),
            membership=MembershipPolicy(accessRequestsEnabled=False, invitationHours=4,
                                        defaultRole="faculty", emailDomains=["example.edu"]),
        )
        self.logic.save(1, 1, 0, settings)
        self.store.request_access("Applicant", "applicant@example.edu", "Campus A")
        management = MemberManagement(self.store)
        self.assertEqual(management.request_history(1, 1, "", "", 1)["total"], 0)
        with self.assertRaises(AuthorizationError):
            management.issue(1, 1, email="external@example.com")
        invite, _, _, _ = management.issue(1, 1, email="invite@example.edu")
        with self.store.connect() as db:
            row = db.execute("SELECT role, created_at, expires_at FROM invitations WHERE id = ?", (invite,)).fetchone()
            self.assertEqual(row["role"], "faculty")
            self.assertEqual(row["expires_at"] - row["created_at"], 4 * 3600)
        settings.general.status = "inactive"
        self.logic.save(1, 1, 1, settings)
        with self.assertRaises(AuthorizationError):
            management.issue(1, 1, email="next@example.edu")
