import json
from time import time

from .campus_settings import membership_rules
from .rbac import AuthorizationError, audit, effective_permissions, protect_department_head

INVITABLE_ROLES = frozenset({"faculty", "student", "parent", "staff", "principal", "hod"})


def require(db, actor, institution, permission):
    if permission not in effective_permissions(db, actor, institution):
        raise AuthorizationError("Permission required.")


def target_member(db, institution, member):
    result = db.execute("""
        SELECT u.id, u.name AS accountName, u.email, m.role, m.suspended, m.archived,
               m.joined_at AS joinedAt, m.display_name AS displayName, COALESCE(r.name, m.role) AS roleName
        FROM memberships m JOIN users u ON u.id = m.user_id LEFT JOIN roles r ON r.id = m.role
        WHERE m.institution_id = ? AND m.user_id = ?
    """, (institution, member)).fetchone()
    if result is None:
        raise AuthorizationError("Member not found.", 404)
    return result


class MemberManagement:
    def __init__(self, store):
        self.store = store

    def detail(self, actor, institution, member):
        with self.store.connect() as db:
            db.execute("BEGIN")
            require(db, actor, institution, "members:read")
            row = target_member(db, institution, member)
            events = []
            if "audit_logs:read" in effective_permissions(db, actor, institution):
                events = [{**dict(e), "details": json.loads(e["details"])} for e in db.execute("""
                    SELECT id, actor_id, action, created_at, details FROM audit_logs
                    WHERE institution_id = ? AND resource = ? AND action LIKE 'member.%'
                    ORDER BY id DESC LIMIT 30
                """, (institution, str(member)))]
            return {
                **dict(row), "institutionId": institution,
                "permissions": sorted(effective_permissions(db, member, institution)),
                "events": events,
            }

    def edit_profile(self, actor, institution, member, display_name, expected):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            require(db, actor, institution, "members:update")
            row = target_member(db, institution, member)
            if row["role"] == "super_admin":
                raise AuthorizationError("This membership is protected.")
            if row["archived"] or row["displayName"] != expected:
                raise AuthorizationError("Member changed or was archived. Reload before editing.", 409)
            if row["displayName"] != display_name:
                db.execute("UPDATE memberships SET display_name = ? WHERE user_id = ? AND institution_id = ?",
                           (display_name, member, institution))
                audit(db, actor, institution, "member.profile_updated", str(member), {"field": "displayName"})

    def archive(self, actor, institution, member, archive, expected):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            require(db, actor, institution, "members:update")
            row = target_member(db, institution, member)
            if actor == member or row["role"] in ("administrator", "super_admin"):
                raise AuthorizationError("Protected memberships must be reassigned before archiving.")
            if bool(row["archived"]) != expected:
                raise AuthorizationError("Membership changed. Reload and try again.", 409)
            if archive == expected:
                return
            protect_department_head(db, institution, member, row["role"], archive)
            db.execute("UPDATE memberships SET archived = ? WHERE user_id = ? AND institution_id = ?",
                       (archive, member, institution))
            audit(db, actor, institution, "member.archived" if archive else "member.restored", str(member))

    def revoke_sessions(self, actor, institution, members):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            require(db, actor, institution, "members:update")
            for member in set(members):
                row = target_member(db, institution, member)
                if member == actor or row["role"] in ("administrator", "super_admin"):
                    raise AuthorizationError("This membership is protected.")
                count = db.execute("""
                    DELETE FROM sessions WHERE user_id = ? AND (
                        digest IN (SELECT session_digest FROM session_institutions WHERE institution_id = ?)
                        OR NOT EXISTS (
                            SELECT 1 FROM memberships WHERE user_id = ? AND institution_id <> ?
                                AND suspended = 0 AND archived = 0
                        )
                    )
                """, (member, institution, member, institution)).rowcount
                audit(db, actor, institution, "member.sessions_revoked", str(member), {"count": count})

    def invitations(self, actor, institution, page):
        with self.store.connect() as db:
            db.execute("BEGIN")
            require(db, actor, institution, "members:invite")
            total = db.execute("SELECT COUNT(*) FROM invitations WHERE institution_id = ?", (institution,)).fetchone()[0]
            rows = db.execute("""
                SELECT v.id, v.email, v.role, v.expires_at AS expiresAt, v.created_at AS createdAt,
                    v.delivery, v.replaces_id AS replacesId,
                    EXISTS (SELECT 1 FROM access_requests WHERE invitation_id = v.id) AS linked,
                    EXISTS (SELECT 1 FROM invitations WHERE replaces_id = v.id) AS replaced,
                    CASE WHEN v.used_at IS NOT NULL THEN 'accepted' WHEN v.revoked_at IS NOT NULL THEN 'revoked'
                        WHEN v.expires_at <= ? THEN 'expired' ELSE 'pending' END AS status
                FROM invitations v WHERE v.institution_id = ? ORDER BY v.id DESC LIMIT 20 OFFSET ?
            """, (int(time()), institution, (page - 1) * 20)).fetchall()
            return {"total": total, "items": [dict(row) for row in rows]}

    def issue(self, actor, institution, email=None, role=None, replace_id=None):
        now = int(time())
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            require(db, actor, institution, "members:invite")
            if replace_id is not None:
                prior = db.execute("""
                    SELECT v.* FROM invitations v WHERE id = ? AND institution_id = ?
                    AND used_at IS NULL AND NOT EXISTS (
                        SELECT 1 FROM access_requests WHERE invitation_id = v.id
                    ) AND NOT EXISTS (SELECT 1 FROM invitations WHERE replaces_id = v.id)
                """, (replace_id, institution)).fetchone()
                if prior is None:
                    raise AuthorizationError("Invitation unavailable for resend.", 409)
                email, role = prior["email"], prior["role"]
            _, policy = membership_rules(db, institution)
            role = role or policy.defaultRole
            if role not in INVITABLE_ROLES:
                raise AuthorizationError("This role cannot be invited.")
            if db.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
                raise AuthorizationError("This email belongs to an existing account.", 409)
            pending = db.execute("""
                SELECT id FROM invitations WHERE institution_id = ? AND email = ?
                AND revoked_at IS NULL AND used_at IS NULL AND expires_at > ?
            """, (institution, email, now)).fetchone()
            if pending is not None and pending["id"] != replace_id:
                raise AuthorizationError("An active invitation already exists.", 409)
            recent = db.execute("""
                SELECT COUNT(*) FROM invitations WHERE institution_id = ? AND created_at >= ?
            """, (institution, now - 60)).fetchone()[0]
            if recent >= 30 or db.execute("""
                SELECT 1 FROM invitations WHERE institution_id = ? AND email = ? AND created_at > ?
            """, (institution, email, now - 60)).fetchone():
                raise AuthorizationError("Invitation limit reached. Try again in a minute.", 429)
            invite, token = self.store._new_invitation(db, email, institution, role, None)
            db.execute("UPDATE invitations SET replaces_id = ?, delivery = 'sending' WHERE id = ?", (replace_id, invite))
            audit(db, actor, institution, "invitation.resent" if replace_id else "invitation.created", str(invite), {"role": role})
            name = db.execute("SELECT name FROM institutions WHERE id = ?", (institution,)).fetchone()[0]
        return invite, token, email, name

    def record_delivery(self, actor, institution, invite, sent):
        with self.store.connect() as db:
            db.execute("UPDATE invitations SET delivery = ? WHERE id = ? AND institution_id = ?",
                       ("sent" if sent else "failed", invite, institution))
            audit(db, actor, institution, "invitation.sent" if sent else "invitation.delivery_failed", str(invite))

    def revoke(self, actor, institution, invite):
        with self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            require(db, actor, institution, "members:invite")
            result = db.execute("""
                UPDATE invitations SET revoked_at = ? WHERE id = ? AND institution_id = ?
                AND used_at IS NULL AND revoked_at IS NULL
            """, (int(time()), invite, institution))
            if not result.rowcount:
                raise AuthorizationError("Invitation is unavailable for revocation.", 409)
            audit(db, actor, institution, "invitation.revoked", str(invite))

    def request_history(self, actor, institution, status, search, page):
        with self.store.connect() as db:
            db.execute("BEGIN")
            require(db, actor, institution, "access_requests:read")
            source = """
                FROM access_requests r LEFT JOIN users u ON u.id = r.reviewer_id
                LEFT JOIN invitations v ON v.id = r.invitation_id WHERE r.institution_id = ?
            """
            criteria = " AND (? = '' OR r.status = ?) AND (instr(lower(r.name), lower(?)) > 0 OR instr(lower(r.email), lower(?)) > 0)"
            params = (institution, status, status, search, search)
            counts = {row["status"]: row["count"] for row in db.execute(
                "SELECT r.status, COUNT(*) AS count " + source + " GROUP BY r.status", (institution,))}
            total = db.execute("SELECT COUNT(*) " + source + criteria, params).fetchone()[0]
            items = db.execute("""
                SELECT r.id, r.name, r.email, r.status, r.created_at AS createdAt, r.reviewed_at AS reviewedAt,
                    u.name AS reviewer, r.rejection_reason AS reason, v.role AS assignedRole
            """ + source + criteria + " ORDER BY r.created_at DESC, r.id DESC LIMIT 20 OFFSET ?",
                               (*params, (page - 1) * 20)).fetchall()
            return {"counts": counts, "total": total, "items": [dict(row) for row in items]}
