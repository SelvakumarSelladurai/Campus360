import sqlite3
from io import BytesIO

from PIL import Image, ImageOps

from .rbac import AuthorizationError, audit, effective_permissions
from .settings_models import General, InstitutionSettings, MembershipPolicy

LOGO_LIMIT = 1024 * 1024
LOGO_FORMATS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}


def migrate_settings(db):
    db.execute("""
        CREATE TABLE IF NOT EXISTS institution_settings (
            institution_id INTEGER PRIMARY KEY REFERENCES institutions(id) ON DELETE CASCADE,
            code TEXT UNIQUE COLLATE NOCASE CHECK (code IS NULL OR length(code) BETWEEN 2 AND 20),
            body TEXT NOT NULL CHECK (json_valid(body)),
            version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
            logo BLOB CHECK (logo IS NULL OR length(logo) <= 1048576)
        )
    """)


def read_settings(db, institution):
    row = db.execute("""
        SELECT i.name, s.body, s.version, s.logo IS NOT NULL AS has_logo
        FROM institutions i LEFT JOIN institution_settings s ON s.institution_id = i.id
        WHERE i.id = ?
    """, (institution,)).fetchone()
    if row is None:
        raise AuthorizationError("Institution not found.", 404)
    if row["body"] is None:
        return InstitutionSettings(general=General(name=row["name"])), 0, False
    data = InstitutionSettings.model_validate_json(row["body"])
    data.general.name = row["name"]
    return data, row["version"], bool(row["has_logo"])


def protect_referenced_years(db, institution, previous, updated):
    old = {year.start.isoformat(): year for year in previous.years}
    new = {year.start.isoformat(): year for year in updated.years}
    for start, year in old.items():
        replacement = new.get(start)
        new_terms = {term.start: term.end for term in replacement.terms} if replacement else {}
        for term in year.terms:
            if new_terms.get(term.start) != term.end and db.execute("""
                SELECT 1 FROM student_enrollments WHERE institution_id=? AND academic_year=? AND term_start=?
                UNION ALL SELECT 1 FROM teaching_offerings WHERE institution_id=? AND year_start=? AND term_start=? LIMIT 1
            """, (institution, start, term.start.isoformat()) * 2).fetchone():
                raise AuthorizationError("A student enrollment or teaching offering references this term. Its dates must be retained.", 409)
    changed = [start for start, year in old.items() if start not in new or year.end != new[start].end]
    for start in changed:
        for table in ("academic_regulations", "academic_batches"):
            if db.execute(f"""
                SELECT 1 FROM {table} WHERE institution_id=? AND json_extract(body, '$.yearStart')=? LIMIT 1
            """, (institution, start)).fetchone():
                raise AuthorizationError("An academic regulation or batch references this year. Its dates must be retained.", 409)


def membership_rules(db, institution):
    row = db.execute("""
        SELECT json_extract(body, '$.general.status') AS status,
            json_extract(body, '$.membership') AS policy
        FROM institution_settings WHERE institution_id = ?
    """, (institution,)).fetchone()
    if not row:
        return "active", MembershipPolicy()
    return row["status"], MembershipPolicy.model_validate_json(row["policy"])


def workspace_presentation(db, institution):
    row = db.execute("""
        SELECT version, logo IS NOT NULL AS hasLogo,
            json_extract(body, '$.branding.accent') AS accent,
            json_extract(body, '$.regional.timezone') AS timezone,
            json_extract(body, '$.regional.dateFormat') AS dateFormat,
            json_extract(body, '$.regional.timeFormat') AS timeFormat,
            json_extract(body, '$.membership.defaultRole') AS defaultRole
        FROM institution_settings WHERE institution_id = ?
    """, (institution,)).fetchone()
    return dict(row) if row else {
        "version": 0, "hasLogo": False, "accent": "#514acb",
        "timezone": "UTC", "dateFormat": "iso", "timeFormat": "24h", "defaultRole": "student",
    }


def email_allowed(policy, email):
    return not policy.emailDomains or email.rsplit("@", 1)[-1].lower() in policy.emailDomains


def sanitize_logo(raw: bytes, content_type: str):
    if content_type not in LOGO_FORMATS:
        raise AuthorizationError("Use a PNG, JPEG or WebP image.", 415)
    if not raw or len(raw) > LOGO_LIMIT:
        raise AuthorizationError("Logo must be between 1 byte and 1 MiB.", 413)
    try:
        with Image.open(BytesIO(raw), formats=[LOGO_FORMATS[content_type]]) as image:
            if max(image.size) > 2048 or getattr(image, "is_animated", False):
                raise ValueError("Unsupported image dimensions or animation.")
            image.load()
            image = ImageOps.exif_transpose(image).convert("RGBA")
            image.thumbnail((384, 384))
            canonical = Image.new("RGBA", image.size)
            canonical.paste(image)
            output = BytesIO()
            canonical.save(output, format="PNG")
            return output.getvalue()
    except (OSError, ValueError, Image.DecompressionBombError) as cause:
        raise AuthorizationError("Upload a valid still image no larger than 2048 × 2048 pixels.", 422) from cause


class CampusSettings:
    def __init__(self, store):
        self.store = store

    def get(self, actor, institution):
        with self.store.connect() as db:
            db.execute("BEGIN")
            if "settings:read" not in effective_permissions(db, actor, institution):
                raise AuthorizationError("Settings access required.")
            return self.payload(db, institution)

    @staticmethod
    def payload(db, institution):
        data, version, logo = read_settings(db, institution)
        return {"institutionId": institution, "settings": data.model_dump(mode="json"), "version": version, "hasLogo": logo}

    def save(self, actor, institution, version, data):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if "settings:update" not in effective_permissions(db, actor, institution):
                raise AuthorizationError("Settings update permission required.")
            previous, current_version, _ = read_settings(db, institution)
            if version != current_version:
                raise AuthorizationError("Settings changed. Reload before saving.", 409)
            if previous.academic != data.academic:
                protect_referenced_years(db, institution, previous.academic, data.academic)
            if previous == data:
                return self.payload(db, institution)
            if previous.general.name != data.general.name and db.execute("""
                SELECT 1 FROM institutions WHERE id != ? AND name = ? COLLATE NOCASE
            """, (institution, data.general.name)).fetchone():
                raise AuthorizationError("The institution name is already in use.", 409)
            try:
                self.write(db, institution, data)
                if previous.general.name != data.general.name:
                    db.execute("UPDATE institutions SET name = ? WHERE id = ?", (data.general.name, institution))
            except sqlite3.IntegrityError as cause:
                raise AuthorizationError("The institution name or code is already in use.", 409) from cause

            before, after = previous.model_dump(mode="json"), data.model_dump(mode="json")
            redacted = {"email", "phone", "address", "postalCode", "description", "website"}
            for section, snapshot in after.items():
                changes = {key: {"before": before[section][key], "after": value} if key not in redacted else {"redacted": True}
                           for key, value in snapshot.items() if value != before[section][key]}
                if changes:
                    audit(db, actor, institution, f"settings.{section}_updated", str(institution), changes)
            return self.payload(db, institution)

    @staticmethod
    def write(db, institution, data):
        db.execute("""
            INSERT INTO institution_settings(institution_id, code, body) VALUES (?, ?, ?)
            ON CONFLICT(institution_id) DO UPDATE SET code = excluded.code,
                body = excluded.body, version = version + 1
        """, (institution, data.general.code, data.model_dump_json()))

    def set_logo(self, actor, institution, version, logo):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if "settings:update" not in effective_permissions(db, actor, institution):
                raise AuthorizationError("Branding update permission required.")
            data, current_version, existed = read_settings(db, institution)
            if version != current_version:
                raise AuthorizationError("Settings changed. Reload before saving.", 409)
            if logo is None and not existed:
                return self.payload(db, institution)
            self.write(db, institution, data)
            db.execute("UPDATE institution_settings SET logo = ? WHERE institution_id = ?", (logo, institution))
            audit(db, actor, institution, "settings.logo_replaced" if logo else "settings.logo_removed",
                  str(institution), {"before": existed, "after": logo is not None})
            return self.payload(db, institution)

    def logo(self, institution):
        with self.store.connect() as db:
            row = db.execute("SELECT logo FROM institution_settings WHERE institution_id = ?", (institution,)).fetchone()
            return row["logo"] if row else None
