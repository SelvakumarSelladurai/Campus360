import logging
import os
import smtplib
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from secrets import token_urlsafe
from typing import Annotated, Literal

from fastapi import BackgroundTasks, FastAPI, HTTPException, Path as ApiPath, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StringConstraints

from starlette.concurrency import run_in_threadpool

from .academic import AcademicStore
from .academic_models import AcademicMutation, PeriodsUpdate
from .campus_settings import CampusSettings, LOGO_LIMIT, sanitize_logo
from .settings_models import BasicRole, SettingsUpdate, WorkspacePresentation
from .auth_mail import auth_mail_sender
from .department_models import DepartmentHead, DepartmentMember, DepartmentProfile, DepartmentStatus, DepartmentUpdate
from .departments import Departments
from .faculty import HEADERS as FACULTY_CSV_HEADERS, Faculty
from .faculty_models import (
    AvailabilityUpdate, EmploymentOptions, FacultyBulk, FacultyMovement, FacultyOnboarding, FacultyStatus,
    FacultyUpdate, FacultyVersion, TeachingAllocation, TeachingOffering,
)
from .member_management import MemberManagement
from .rbac import AuthorizationError, RoleStore, audit
from .resource_models import (
    Availability, Building, BuildingUpdate, Eligibility, Equipment, Floor, FloorUpdate, Maintenance,
    ResourceBulk, Room, RoomStatus, RoomUpdate, Suitability, TypeOptions, Version as ResourceVersion,
)
from .resources import HEADERS as RESOURCE_CSV_HEADERS, Resources
from .store import AuthStore, passwords
from .student_models import StudentAdmission, StudentBulkArchive, StudentChange, StudentCsv, StudentEdit, StudentLink, StudentStatus
from .students import CSV_FIELDS, Students

AcademicKind = Literal["degrees", "programs", "subjects", "regulations", "curricula", "batches", "sections", "events"]
DepartmentId = Annotated[int, ApiPath(gt=0, le=9_007_199_254_740_991)]

COOKIE = "campus360_session"
LOCAL_ORIGINS = {"http://localhost:5173", "http://127.0.0.1:5173"}
logger = logging.getLogger(__name__)
EmailLinkToken = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{43}$")]
NewPassword = Annotated[str, StringConstraints(min_length=15, max_length=128)]
InstitutionalEmail = Annotated[str, StringConstraints(
    strip_whitespace=True, to_lower=True, max_length=254,
    pattern=r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$",
)]


class LoginDetails(BaseModel):
    email: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=1024)


class LoginResult(BaseModel):
    next: Literal["workspace", "institution-selection"]


class InvitationAcceptance(BaseModel):
    token: EmailLinkToken
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    password: NewPassword


class PasswordResetRequest(BaseModel):
    email: InstitutionalEmail


class PasswordResetVerification(PasswordResetRequest):
    code: str = Field(pattern=r"^[0-9]{8}$")


class PasswordResetCompletion(BaseModel):
    token: EmailLinkToken
    password: NewPassword


class AccessRequest(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    email: InstitutionalEmail
    institution: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


class ApproveAccess(BaseModel):
    role: Literal["faculty", "student", "parent", "staff", "principal", "hod"]


class Account(BaseModel):
    id: int
    name: str
    email: str


class Membership(BaseModel):
    id: int
    name: str
    role: str
    roleName: str


class Session(BaseModel):
    user: Account
    memberships: list[Membership]
    activeInstitution: Membership | None
    permissions: list[str]
    presentation: WorkspacePresentation | None


class RoleDefinition(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=400)] = ""
    permissions: list[Annotated[str, StringConstraints(max_length=80)]] = Field(max_length=30)


class RoleUpdate(RoleDefinition):
    version: int = Field(ge=1)


class MemberUpdate(BaseModel):
    role: str = Field(min_length=1, max_length=80)
    suspended: bool
    expectedRole: str = Field(min_length=1, max_length=80)
    expectedSuspended: bool


class MemberProfileUpdate(BaseModel):
    displayName: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)] | None
    expectedDisplayName: str | None


class MemberArchive(BaseModel):
    archived: bool
    expectedArchived: bool


class SessionRevocation(BaseModel):
    memberIds: list[Annotated[int, Field(gt=0, le=9_007_199_254_740_991)]] = Field(min_length=1, max_length=25)


class DirectInvite(BaseModel):
    email: InstitutionalEmail
    role: BasicRole | None = None


class DeclineAccess(BaseModel):
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=400)]


class InstitutionSelection(BaseModel):
    institutionId: int = Field(strict=True, gt=0, le=9_007_199_254_740_991)


class DashboardRole(BaseModel):
    role: str
    count: int


class DashboardRequest(BaseModel):
    id: int
    name: str
    email: str
    status: Literal["pending", "sending", "failed", "approved", "declined"]
    createdAt: int


class DashboardActivity(BaseModel):
    date: int
    statuses: dict[str, int]


class DashboardGrowth(BaseModel):
    date: int
    count: int


class AdministratorDashboard(BaseModel):
    institutionId: int
    memberCount: int
    activeDepartmentCount: int | None
    activeMemberCount: int
    suspendedMemberCount: int
    unknownJoinDates: int
    memberGrowth: list[DashboardGrowth]
    openRequestCount: int
    approvedRequestCount: int
    failedRequestCount: int
    roles: list[DashboardRole]
    recentRequests: list[DashboardRequest]
    requestActivity: list[DashboardActivity]


def create_app(
    database: Path,
    *,
    origin: str | None = None,
    secure_cookie: bool = True,
) -> FastAPI:
    allowed_origins = {origin} if origin else LOCAL_ORIGINS
    if not secure_cookie and not allowed_origins.issubset(LOCAL_ORIGINS):
        raise ValueError("HTTP cookies are only available for local development origins.")

    store = AuthStore(database)
    roles = RoleStore(store)
    management = MemberManagement(store)
    campus = CampusSettings(store)
    departments = Departments(store)
    academics = AcademicStore(store)
    students = Students(store)
    faculty = Faculty(store)
    resources = Resources(store)
    frontend_origin = origin or "http://localhost:5173"
    deliver_mail = auth_mail_sender(database=database, local=not secure_cookie) if origin or not secure_cookie else None

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store.initialize()
        app.state.dummy_hash = passwords.hash(token_urlsafe(32))
        yield

    app = FastAPI(title="Campus360 API", lifespan=lifespan)

    @app.middleware("http")
    async def prevent_auth_caching(request: Request, call_next):
        response = await call_next(request)
        if request.url.path.startswith(("/api/auth/", "/api/workspace/")):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid_body(request: Request, error: RequestValidationError):
        if request.url.path.startswith(("/api/workspace/settings", "/api/workspace/departments", "/api/workspace/academic", "/api/workspace/students", "/api/workspace/student-portal", "/api/workspace/faculty", "/api/workspace/resources")):
            issues = error.errors()
            if issues:
                issue = issues[0]
                field = ".".join(str(part) for part in issue["loc"] if part not in ("body", "settings"))
                return JSONResponse({"detail": f"{field} — {issue['msg']}" if field else issue["msg"]}, status_code=422)
        return JSONResponse({"detail": "Invalid request."}, status_code=422)

    def require_origin(request: Request):
        if request.headers.get("origin") not in allowed_origins:
            raise HTTPException(status_code=403, detail="Invalid request origin.")

    @app.exception_handler(AuthorizationError)
    async def authorization_failure(request: Request, error: AuthorizationError):
        scope = getattr(request.state, "permission_scope", None)
        if scope and error.status == 403:
            actor, institution, permission = scope
            with store.connect() as db:
                audit(db, actor, institution, "authorization.denied", permission, {"method": request.method})
        return JSONResponse({"detail": str(error)}, status_code=error.status)

    def require_permission(request: Request, permission: str, alternative: str | None = None):
        session = current_session(request)
        active = session["activeInstitution"]
        if active is None:
            raise AuthorizationError("An active institution membership is required.")
        actor, institution = session["user"]["id"], active["id"]
        request.state.permission_scope = (actor, institution, permission)
        if permission not in session["permissions"] and alternative not in session["permissions"]:
            raise AuthorizationError("Permission required.")
        return actor, institution

    @app.post("/api/auth/login", response_model=LoginResult)
    def login(details: LoginDetails, request: Request, response: Response):
        require_origin(request)
        user = store.find_user(details.email)
        hashed = user["password_hash"] if user else request.app.state.dummy_hash
        verified = passwords.verify(details.password, hashed)
        if user is None or not verified:
            raise HTTPException(status_code=401, detail="Invalid credentials.")

        token = store.create_session(user["id"], hashed, request.cookies.get(COOKIE))
        session = store.resolve_session(token) if token else None
        if session is None:
            raise HTTPException(status_code=401, detail="Session unavailable.")
        response.set_cookie(COOKIE, token, httponly=True, secure=secure_cookie, samesite="lax")
        needs_selection = len(session["memberships"]) > 1 and session["activeInstitution"] is None
        return {"next": "institution-selection" if needs_selection else "workspace"}

    @app.get("/api/auth/session", response_model=Session)
    def current_session(request: Request):
        token = request.cookies.get(COOKIE)
        session = store.resolve_session(token) if token else None
        if session is None:
            raise HTTPException(status_code=401, detail="Sign in required.")
        return session

    @app.post("/api/auth/session/institution", response_model=Session)
    def select_institution(details: InstitutionSelection, request: Request):
        require_origin(request)
        current_session(request)
        token = request.cookies[COOKIE]
        if not store.select_institution(token, details.institutionId):
            raise HTTPException(status_code=403, detail="Institution access denied.")
        return current_session(request)

    @app.get("/api/workspace/members")
    def list_member_directory(
        request: Request,
        q: str = Query(default="", max_length=120),
        page: int = Query(default=1, ge=1, le=100000),
        role: str = Query(default="", max_length=80),
        sort: Literal["name", "email", "role", "joined"] = "name",
        direction: Literal["asc", "desc"] = "asc",
        status: Literal["", "active", "suspended", "archived"] = "",
        joinedFrom: int | None = Query(default=None, ge=0),
        joinedTo: int | None = Query(default=None, ge=0),
    ):
        actor, institution = require_permission(request, "members:read")
        if joinedFrom is not None and joinedTo is not None and joinedFrom >= joinedTo:
            raise HTTPException(status_code=422, detail="Invalid joining date range.")
        return store.member_directory(actor, institution, q.strip(), page, role, sort, direction, status, joinedFrom, joinedTo)

    @app.post("/api/workspace/members/revoke-sessions", status_code=204)
    def revoke_member_sessions(details: SessionRevocation, request: Request):
        require_origin(request)
        management.revoke_sessions(*require_permission(request, "members:update"), details.memberIds)
        return Response(status_code=204)

    @app.get("/api/workspace/members/{member_id}")
    def member_detail(member_id: int, request: Request):
        return management.detail(*require_permission(request, "members:read"), member_id)

    @app.patch("/api/workspace/members/{member_id}/profile", status_code=204)
    def member_profile(member_id: int, details: MemberProfileUpdate, request: Request):
        require_origin(request)
        management.edit_profile(*require_permission(request, "members:update"), member_id,
                                details.displayName, details.expectedDisplayName)
        return Response(status_code=204)

    @app.patch("/api/workspace/members/{member_id}/archive", status_code=204)
    def member_archive(member_id: int, details: MemberArchive, request: Request):
        require_origin(request)
        management.archive(*require_permission(request, "members:update"), member_id, details.archived, details.expectedArchived)
        return Response(status_code=204)

    @app.get("/api/workspace/invitations")
    def member_invitations(request: Request, page: int = Query(default=1, ge=1, le=10000)):
        return management.invitations(*require_permission(request, "members:invite"), page)

    def send_direct_invitation(actor, institution, **options):
        if deliver_mail is None:
            raise HTTPException(status_code=503, detail="Invitation delivery is unavailable.")
        invite, token, email, name = management.issue(actor, institution, **options)
        try:
            deliver_mail(email, "Your Campus360 invitation",
                         f"You have been invited to {name}. Set your password before the invitation expires:\n"
                         f"{frontend_origin}/signup#invite={token}\n")
        except (OSError, smtplib.SMTPException, ValueError, KeyError):
            management.record_delivery(actor, institution, invite, False)
            raise HTTPException(status_code=503, detail="Invitation delivery failed. Retry from the invitation history.") from None
        management.record_delivery(actor, institution, invite, True)
        return {"id": invite}

    @app.post("/api/workspace/invitations", status_code=201)
    def invite_member(details: DirectInvite, request: Request):
        require_origin(request)
        return send_direct_invitation(*require_permission(request, "members:invite"), email=details.email, role=details.role)

    @app.post("/api/workspace/invitations/{invite}/resend", status_code=201)
    def resend_member_invitation(invite: int, request: Request):
        require_origin(request)
        return send_direct_invitation(*require_permission(request, "members:invite"), replace_id=invite)

    @app.post("/api/workspace/invitations/{invite}/revoke", status_code=204)
    def revoke_member_invitation(invite: int, request: Request):
        require_origin(request)
        management.revoke(*require_permission(request, "members:invite"), invite)
        return Response(status_code=204)

    @app.get("/api/workspace/access-requests")
    def request_history(
        request: Request, status: Literal["", "pending", "approved", "declined", "failed", "sending"] = "",
        q: str = Query(default="", max_length=120), page: int = Query(default=1, ge=1, le=10000),
    ):
        return management.request_history(*require_permission(request, "access_requests:read"), status, q.strip(), page)

    def resource_read(request):
        return require_permission(request, "resources:read", "resources:read_assigned")

    def resource_write(request, permission):
        require_origin(request)
        return require_permission(request, f"resources:{permission}")

    @app.get("/api/workspace/resources/overview")
    def resource_overview(request: Request):
        return resources.overview(*resource_read(request))

    @app.get("/api/workspace/resources/facilities/{kind}")
    def resource_facilities(kind: Literal["buildings", "floors", "departments"], request: Request,
                            q: str = Query(default="", max_length=120), page: int = Query(default=1, ge=1, le=10000),
                            building: int | None = Query(default=None, gt=0, le=9_007_199_254_740_991)):
        scope = resource_read(request) if kind == "departments" else require_permission(request, "resources:read")
        return resources.facilities(*scope,kind,q.strip(),page,building)

    @app.post("/api/workspace/resources/buildings", status_code=201)
    def resource_create_building(data: Building, request: Request):
        return resources.save_facility(*resource_write(request,"manage_facilities"),"buildings",data)

    @app.put("/api/workspace/resources/buildings/{key}")
    def resource_update_building(key: DepartmentId, data: BuildingUpdate, request: Request):
        return resources.save_facility(*resource_write(request,"manage_facilities"),"buildings",data,key)

    @app.post("/api/workspace/resources/buildings/{key}/floors", status_code=201)
    def resource_create_floor(key: DepartmentId, data: Floor, request: Request):
        return resources.save_facility(*resource_write(request,"manage_facilities"),"floors",data,building=key)

    @app.put("/api/workspace/resources/floors/{key}")
    def resource_update_floor(key: DepartmentId, data: FloorUpdate, request: Request):
        return resources.save_facility(*resource_write(request,"manage_facilities"),"floors",data,key)

    @app.get("/api/workspace/resources/types")
    def resource_room_types(request: Request):
        return resources.options(*require_permission(request,"resources:read"))

    @app.put("/api/workspace/resources/types")
    def resource_update_types(data: TypeOptions, request: Request):
        return resources.options(*resource_write(request,"configure"),data)

    @app.get("/api/workspace/resources/rooms")
    def resource_directory(
        request: Request, q: str = Query(default="", max_length=120),
        status: RoomStatus | Literal[""] = "", room_type: str = Query(default="", max_length=160, alias="type"),
        building: int | None = Query(default=None, gt=0, le=9_007_199_254_740_991),
        department: int | None = Query(default=None, gt=0, le=9_007_199_254_740_991),
        capacity: int | None = Query(default=None, ge=1, le=50000),
        equipment: str = Query(default="", max_length=160), allocation: Literal["","shared","dedicated"] = "",
        sort: Literal["name","number","capacity","building"] = "name", direction: Literal["asc","desc"] = "asc",
        page: int = Query(default=1, ge=1, le=10000),
    ):
        filters = {"status":status,"type":room_type,"building":building,"department":department,
                   "capacity":capacity,"equipment":equipment.strip(),"allocation":allocation}
        return resources.directory(*resource_read(request),q.strip(),filters,sort,direction,page)

    @app.post("/api/workspace/resources/rooms", status_code=201)
    def resource_create_room(data: Room, request: Request):
        return resources.save_room(*resource_write(request,"manage_rooms"),data)

    @app.get("/api/workspace/resources/rooms/{key}")
    def resource_room_details(key: DepartmentId, request: Request, page: int = Query(default=1, ge=1, le=10000)):
        return resources.detail(*resource_read(request),key,page)

    @app.put("/api/workspace/resources/rooms/{key}")
    def resource_update_room(key: DepartmentId, data: RoomUpdate, request: Request):
        return resources.save_room(*resource_write(request,"manage_rooms"),data,key)

    @app.put("/api/workspace/resources/rooms/{key}/eligibility", status_code=204)
    def resource_eligibility(key: DepartmentId, data: Eligibility, request: Request):
        resources.change(*resource_write(request,"manage_eligibility"),key,"eligibility",data)
        return Response(status_code=204)

    @app.put("/api/workspace/resources/rooms/{key}/equipment", status_code=204)
    def resource_equipment(key: DepartmentId, data: Equipment, request: Request):
        resources.change(*resource_write(request,"manage_equipment"),key,"equipment",data)
        return Response(status_code=204)

    @app.put("/api/workspace/resources/rooms/{key}/availability", status_code=204)
    def resource_availability(key: DepartmentId, data: Availability, request: Request):
        resources.change(*resource_write(request,"manage_availability"),key,"availability",data)
        return Response(status_code=204)

    @app.post("/api/workspace/resources/rooms/{key}/maintenance", status_code=201)
    def resource_add_maintenance(key: DepartmentId, data: Maintenance, request: Request):
        return resources.maintenance(*resource_write(request,"manage_maintenance"),key,data)

    @app.post("/api/workspace/resources/rooms/{key}/maintenance/{period}/cancel")
    def resource_cancel_maintenance(key: DepartmentId, period: DepartmentId, data: ResourceVersion, request: Request):
        return resources.maintenance(*resource_write(request,"manage_maintenance"),key,data,cancel=period)

    @app.post("/api/workspace/resources/rooms/{key}/check")
    def resource_check(key: DepartmentId, data: Suitability, request: Request):
        require_origin(request)
        return resources.suitability(*resource_read(request),key,data)

    @app.post("/api/workspace/resources/rooms/{key}/archive")
    def resource_archive(key: DepartmentId, data: ResourceVersion, request: Request):
        target = ResourceBulk(rooms=[{"id":key,"version":data.version}])
        return resources.archive(*resource_write(request,"archive"),target.rooms)

    @app.post("/api/workspace/resources/bulk-archive")
    def resource_bulk_archive(data: ResourceBulk, request: Request):
        return resources.archive(*resource_write(request,"archive"),data.rooms)

    @app.get("/api/workspace/resources/import-template")
    def resource_import_template(request: Request):
        require_permission(request,"resources:import")
        return Response(",".join(RESOURCE_CSV_HEADERS) + "\n",media_type="text/csv",
                        headers={"Content-Disposition": 'attachment; filename="rooms-import-template.csv"'})

    @app.post("/api/workspace/resources/import")
    def resource_import(data: StudentCsv, request: Request, preview: bool = True):
        scope = resource_write(request,"import")
        students.rate(*scope,"resource_import",6)
        return resources.import_csv(*scope,data.csv,preview)

    @app.get("/api/workspace/resources/export")
    def resource_export(request: Request):
        scope = require_permission(request,"resources:export")
        students.rate(*scope,"resource_export",6)
        return Response(resources.export(*scope),media_type="text/csv",
                        headers={"Content-Disposition": 'attachment; filename="rooms.csv"'})

    def faculty_read(request):
        return require_permission(request, "faculty:read", "faculty:read_assigned")

    def faculty_write(request, permission):
        require_origin(request)
        return require_permission(request, permission)

    @app.get("/api/workspace/faculty")
    def faculty_directory(request: Request, q: str = Query(default="", max_length=120),
                          status: FacultyStatus | Literal[""] = "",
                          department: int | None = Query(default=None, gt=0, le=9_007_199_254_740_991),
                          designation: str = Query(default="", max_length=160), employment: str = Query(default="", max_length=160),
                          sort: Literal["name", "employee", "joined"] = "name", direction: Literal["asc", "desc"] = "asc",
                          page: int = Query(default=1, ge=1, le=10000)):
        return faculty.directory(*faculty_read(request), q.strip(), status, department, designation, employment, sort, direction, page)

    @app.post("/api/workspace/faculty", status_code=201)
    def faculty_create(data: FacultyOnboarding, request: Request):
        scope = faculty_write(request, "faculty:create")
        students.rate(*scope, "faculty_create", 30)
        return faculty.onboard(*scope, data)

    @app.get("/api/workspace/faculty/overview")
    def faculty_overview(request: Request):
        return faculty.overview(*faculty_read(request))

    @app.get("/api/workspace/faculty/options")
    def faculty_options(request: Request):
        return faculty.employment_options(*require_permission(request, "faculty:read"))

    @app.put("/api/workspace/faculty/options")
    def save_faculty_options(data: EmploymentOptions, request: Request):
        return faculty.employment_options(*faculty_write(request, "faculty:configure"), data)

    @app.get("/api/workspace/faculty/choices/{kind}")
    def faculty_choices(kind: Literal["departments","terms","sections","subjects"], request: Request,
                        q: str = Query(default="", max_length=120), page: int = Query(default=1, ge=1, le=10000)):
        return faculty.choices(*require_permission(request, "faculty:read"), kind, q.strip(), page)

    @app.get("/api/workspace/faculty/offerings")
    def faculty_offerings(request: Request, q: str = Query(default="", max_length=120),
                          term: date | None = None, page: int = Query(default=1, ge=1, le=10000)):
        return faculty.offerings(*faculty_read(request), q.strip(), term.isoformat() if term else "", page)

    @app.post("/api/workspace/faculty/offerings", status_code=201)
    def faculty_create_offering(data: TeachingOffering, request: Request):
        return faculty.create_offering(*faculty_write(request, "faculty:teaching_manage"), data)

    @app.post("/api/workspace/faculty/offerings/{key}/archive", status_code=204)
    def faculty_archive_offering(key: DepartmentId, request: Request):
        faculty.archive_offering(*faculty_write(request, "faculty:teaching_manage"), key)
        return Response(status_code=204)

    @app.post("/api/workspace/faculty/offerings/{key}/assignments", status_code=201)
    def faculty_teaching_assign(key: DepartmentId, data: TeachingAllocation, request: Request):
        return faculty.assign(*faculty_write(request, "faculty:teaching_manage"), key, data)

    @app.post("/api/workspace/faculty/assignments/{key}/end", status_code=204)
    def faculty_teaching_end(key: DepartmentId, request: Request):
        faculty.end_assignment(*faculty_write(request, "faculty:teaching_manage"), key)
        return Response(status_code=204)

    @app.get("/api/workspace/faculty/import-template")
    def faculty_import_template(request: Request):
        require_permission(request, "faculty:import")
        return Response(",".join(FACULTY_CSV_HEADERS) + "\n",media_type="text/csv",
                        headers={"Content-Disposition": 'attachment; filename="faculty-import-template.csv"'})

    @app.post("/api/workspace/faculty/import")
    def faculty_import(data: StudentCsv, request: Request, preview: bool = True):
        scope = faculty_write(request, "faculty:import")
        students.rate(*scope, "faculty_import", 6)
        return faculty.import_csv(*scope, data.csv, preview)

    @app.get("/api/workspace/faculty/export")
    def faculty_export(request: Request):
        scope = require_permission(request, "faculty:export")
        students.rate(*scope, "faculty_export", 6)
        return Response(faculty.export(*scope),media_type="text/csv",
                        headers={"Content-Disposition": 'attachment; filename="faculty.csv"'})

    @app.post("/api/workspace/faculty/bulk-archive")
    def faculty_bulk_archive(data: FacultyBulk, request: Request):
        scope = faculty_write(request, "faculty:archive")
        students.rate(*scope, "faculty_archive", 6)
        return faculty.bulk(*scope, data)

    @app.get("/api/workspace/faculty/{key}")
    def faculty_detail(key: DepartmentId, request: Request, page: int = Query(default=1, ge=1, le=10000)):
        return faculty.detail(*faculty_read(request), key, page)

    @app.put("/api/workspace/faculty/{key}", status_code=204)
    def faculty_edit(key: DepartmentId, data: FacultyUpdate, request: Request):
        faculty.update(*faculty_write(request, "faculty:update"), key, data)
        return Response(status_code=204)

    @app.post("/api/workspace/faculty/{key}/movement", status_code=204)
    def faculty_movement(key: DepartmentId, data: FacultyMovement, request: Request):
        permission = "faculty:archive" if data.status == "archived" else "faculty:assign_departments"
        faculty.movement(*faculty_write(request, permission), key, data)
        return Response(status_code=204)

    @app.put("/api/workspace/faculty/{key}/availability", status_code=204)
    def faculty_admin_availability(key: DepartmentId, data: AvailabilityUpdate, request: Request):
        faculty.availability(*faculty_write(request, "faculty:availability_manage"), key, data)
        return Response(status_code=204)

    @app.put("/api/workspace/faculty/{key}/account", status_code=204)
    def faculty_link(key: DepartmentId, data: FacultyVersion, request: Request, unlink: bool = False):
        faculty.account(*faculty_write(request, "faculty:accounts_manage"), key, data.version, unlink)
        return Response(status_code=204)

    @app.post("/api/workspace/faculty/{key}/invite", status_code=201)
    def faculty_invite(key: DepartmentId, request: Request):
        actor, institution = faculty_write(request, "members:invite")
        require_permission(request, "faculty:accounts_manage")
        require_permission(request, "faculty:read")
        students.rate(actor,institution,"faculty_invite",12)
        record = faculty.detail(actor,institution,key)["faculty"]
        if record["status"] != "active" or not record["profile"] or record["account"]:
            raise AuthorizationError("Only active, unlinked faculty are eligible for invitations.",409)
        return send_direct_invitation(actor,institution,email=record["profile"]["email"],role="faculty")

    @app.get("/api/workspace/faculty-portal")
    def faculty_portal(request: Request, page: int = Query(default=1, ge=1, le=10000)):
        return faculty.detail(*require_permission(request,"faculty:read_self"),page=page)

    @app.put("/api/workspace/faculty-portal/availability", status_code=204)
    def faculty_own_availability(data: AvailabilityUpdate, request: Request):
        faculty.availability(*faculty_write(request,"faculty:read_self"),None,data)
        return Response(status_code=204)

    @app.get("/api/workspace/faculty-portal/calendar")
    def faculty_calendar(start: date, end: date, request: Request):
        actor, institution = require_permission(request,"faculty:read_self")
        with store.connect() as db:
            faculty.owned(db,actor,institution)
        return academics.calendar(institution,start,end)

    @app.get("/api/workspace/faculty-portal/groups/{key}")
    def faculty_group(key: DepartmentId, request: Request, page: int = Query(default=1, ge=1, le=10000)):
        return faculty.group(*require_permission(request,"faculty:read_self"),key,page)

    @app.get("/api/workspace/students/overview")
    def student_overview(request: Request):
        return students.overview(*require_permission(request, "students:read", "students:read_assigned"))

    @app.get("/api/workspace/students")
    def student_directory(
        request: Request, q: str = Query(default="", max_length=120),
        status: StudentStatus | Literal[""] = "", page: int = Query(default=1, ge=1, le=10000),
        sort: Literal["name", "registration", "admission"] = "name", direction: Literal["asc", "desc"] = "asc",
        department_id: int | None = Query(default=None, gt=0, le=9_007_199_254_740_991, alias="departmentId"),
        program_id: int | None = Query(default=None, gt=0, le=9_007_199_254_740_991, alias="programId"),
        batch_id: int | None = Query(default=None, gt=0, le=9_007_199_254_740_991, alias="batchId"),
        section_id: int | None = Query(default=None, gt=0, le=9_007_199_254_740_991, alias="sectionId"),
        semester: int | None = Query(default=None, ge=1, le=24),
    ):
        filters = {"departmentId": department_id, "programId": program_id, "batchId": batch_id,
                   "sectionId": section_id, "semester": semester}
        return students.list(*require_permission(request, "students:read", "students:read_assigned"),
                             q.strip(), status, filters, page, sort, direction)

    @app.post("/api/workspace/students", status_code=201)
    def admit_student(details: StudentAdmission, request: Request):
        require_origin(request)
        scope = require_permission(request, "students:create")
        students.rate(*scope, "admit", 30)
        return students.admit(*scope, details)

    @app.get("/api/workspace/students/choices/{kind}")
    def student_choices(kind: Literal["departments", "programs", "batches", "sections", "terms"], request: Request,
                        q: str = Query(default="", max_length=120), page: int = Query(default=1, ge=1, le=10000),
                        active_only: bool = Query(default=False, alias="activeOnly")):
        return students.references(*require_permission(request, "students:read", "students:read_assigned"), kind, q.strip(), page, active_only)

    @app.get("/api/workspace/students/import-template")
    def student_import_template(request: Request):
        require_permission(request, "students:import")
        return Response(",".join(CSV_FIELDS) + "\n", media_type="text/csv",
                        headers={"Content-Disposition": 'attachment; filename="student-import-template.csv"'})

    @app.post("/api/workspace/students/import")
    def import_students(details: StudentCsv, request: Request, preview: bool = True):
        require_origin(request)
        scope = require_permission(request, "students:import")
        students.rate(*scope, "import", 6)
        return students.import_csv(*scope, details.csv, preview)

    @app.get("/api/workspace/students/export")
    def export_students(request: Request):
        scope = require_permission(request, "students:export")
        students.rate(*scope, "export", 6)
        return Response(students.export(*scope), media_type="text/csv",
                        headers={"Content-Disposition": 'attachment; filename="students.csv"'})

    @app.post("/api/workspace/students/bulk-archive")
    def bulk_archive_students(details: StudentBulkArchive, request: Request):
        require_origin(request)
        scope = require_permission(request, "students:archive")
        students.rate(*scope, "bulk_archive", 6)
        return students.bulk_archive(*scope, details)

    @app.get("/api/workspace/students/{student}")
    def student_detail(student: DepartmentId, request: Request, page: int = Query(default=1, ge=1, le=10000)):
        return students.detail(*require_permission(request, "students:read", "students:read_assigned"), student, page)

    @app.put("/api/workspace/students/{student}", status_code=204)
    def update_student(student: DepartmentId, details: StudentEdit, request: Request):
        require_origin(request)
        students.edit(*require_permission(request, "students:update"), student, details)
        return Response(status_code=204)

    @app.post("/api/workspace/students/{student}/transition", status_code=204)
    def transition_student(student: DepartmentId, details: StudentChange, request: Request):
        require_origin(request)
        students.change(*require_permission(request, "students:read"), student, details)
        return Response(status_code=204)

    @app.put("/api/workspace/students/{student}/account", status_code=204)
    def link_student(student: DepartmentId, details: StudentLink, request: Request, unlink: bool = False):
        require_origin(request)
        students.account(*require_permission(request, "students:accounts_manage"), student, details.version, unlink)
        return Response(status_code=204)

    @app.post("/api/workspace/students/{student}/invite", status_code=201)
    def invite_student(student: DepartmentId, request: Request):
        require_origin(request)
        actor, institution = require_permission(request, "members:invite")
        require_permission(request, "students:accounts_manage")
        require_permission(request, "students:read")
        students.rate(actor, institution, "invite", 12)
        record = students.detail(actor, institution, student)["student"]
        if record["status"] in {"archived", "withdrawn", "graduated"} or not record["profile"]:
            raise AuthorizationError("This student is not eligible for an account invitation.", 409)
        return send_direct_invitation(actor, institution, email=record["profile"]["email"], role="student")

    @app.get("/api/workspace/student-portal")
    def student_portal(request: Request, page: int = Query(default=1, ge=1, le=10000)):
        return students.detail(*require_permission(request, "students:read_self"), page=page)

    @app.get("/api/workspace/student-portal/calendar")
    def student_calendar(start: date, end: date, request: Request):
        actor, institution = require_permission(request, "students:read_self")
        students.detail(actor, institution)
        return academics.calendar(institution, start, end)

    @app.get("/api/workspace/academic/overview")
    def academic_overview(request: Request):
        return academics.overview(*require_permission(request, "academic:read", "academic:read_assigned"))

    @app.get("/api/workspace/academic/periods")
    def academic_periods(request: Request):
        return academics.periods(*require_permission(request, "academic:read"))

    @app.put("/api/workspace/academic/periods")
    def update_academic_periods(update: PeriodsUpdate, request: Request):
        require_origin(request)
        return academics.periods(*require_permission(request, "academic:periods_manage"), update)

    @app.get("/api/workspace/academic/department-choices")
    def academic_departments(request: Request, q: str = Query(default="", max_length=120)):
        _, institution = require_permission(request, "academic:read")
        return academics.department_choices(institution, q.strip())

    @app.get("/api/workspace/academic/calendar")
    def academic_calendar(start: date, end: date, request: Request):
        _, institution = require_permission(request, "academic:read")
        return academics.calendar(institution, start, end)

    @app.get("/api/workspace/academic/{kind}")
    def list_academic(
        kind: AcademicKind, request: Request, q: str = Query(default="", max_length=120),
        status: Literal["", "active", "inactive", "draft", "published", "archived"] = "",
        page: int = Query(default=1, ge=1, le=10000),
        sort: Literal["name", "code", "updated"] = "name", direction: Literal["asc", "desc"] = "asc",
    ):
        return academics.list(*require_permission(request, "academic:read", "academic:read_assigned"),
                              kind, q.strip(), status, page, sort, direction)

    @app.get("/api/workspace/academic/{kind}/{record_id}")
    def academic_detail(kind: AcademicKind, record_id: DepartmentId, request: Request):
        return academics.get(*require_permission(request, "academic:read", "academic:read_assigned"), kind, record_id)

    @app.post("/api/workspace/academic/{kind}", status_code=201)
    def create_academic(kind: AcademicKind, details: AcademicMutation, request: Request):
        require_origin(request)
        return academics.save(*require_permission(request, f"academic:{kind}_manage"), kind, details.version, details.record)

    @app.put("/api/workspace/academic/{kind}/{record_id}")
    def update_academic(kind: AcademicKind, record_id: DepartmentId, details: AcademicMutation, request: Request):
        require_origin(request)
        return academics.save(*require_permission(request, f"academic:{kind}_manage"),
                              kind, details.version, details.record, record_id)

    @app.get("/api/workspace/departments")
    def list_departments(
        request: Request, q: str = Query(default="", max_length=120),
        status: Literal["", "active", "inactive", "archived"] = "",
        page: int = Query(default=1, ge=1, le=10000),
        sort: Literal["name", "code", "updated"] = "name",
        direction: Literal["asc", "desc"] = "asc",
    ):
        return departments.list(*require_permission(request, "departments:read", "departments:read_assigned"),
                                q.strip(), status, page, sort, direction)

    @app.post("/api/workspace/departments", status_code=201)
    def create_department(details: DepartmentProfile, request: Request):
        require_origin(request)
        return {"id": departments.save(*require_permission(request, "departments:create"), details)}

    @app.get("/api/workspace/departments/{department}")
    def department_detail(department: DepartmentId, request: Request, page: int = Query(default=1, ge=1, le=10000)):
        return departments.detail(*require_permission(request, "departments:read", "departments:read_assigned"), department, page)

    @app.put("/api/workspace/departments/{department}")
    def update_department(department: DepartmentId, details: DepartmentUpdate, request: Request):
        require_origin(request)
        profile = DepartmentProfile.model_validate(details.model_dump(exclude={"version"}))
        return {"id": departments.save(*require_permission(request, "departments:update"), profile, department, details.version)}

    @app.patch("/api/workspace/departments/{department}/status", status_code=204)
    def department_status(department: DepartmentId, details: DepartmentStatus, request: Request):
        require_origin(request)
        permission = "departments:archive" if details.status == "archived" else "departments:update"
        departments.status(*require_permission(request, permission), department, details.version, details.status)
        return Response(status_code=204)

    @app.get("/api/workspace/departments/{department}/candidates")
    def department_candidates(department: DepartmentId, request: Request, q: str = Query(default="", max_length=120)):
        return departments.candidates(*require_permission(request, "departments:manage_members"), department, q.strip())

    @app.post("/api/workspace/departments/{department}/assignments", status_code=204)
    def assign_department_member(department: DepartmentId, details: DepartmentMember, request: Request):
        require_origin(request)
        departments.assign(*require_permission(request, "departments:manage_members"),
                           department, details.version, details.memberId)
        return Response(status_code=204)

    @app.delete("/api/workspace/departments/{department}/assignments/{assignment}", status_code=204)
    def end_department_assignment(department: DepartmentId, assignment: DepartmentId, request: Request,
                                  version: int = Query(ge=1, le=9_007_199_254_740_991)):
        require_origin(request)
        departments.unassign(*require_permission(request, "departments:manage_members"),
                             department, version, assignment)
        return Response(status_code=204)

    @app.put("/api/workspace/departments/{department}/head", status_code=204)
    def department_head(department: DepartmentId, details: DepartmentHead, request: Request):
        require_origin(request)
        departments.head(*require_permission(request, "departments:assign_hod"),
                         department, details.version, details.assignmentId)
        return Response(status_code=204)

    @app.get("/api/workspace/settings")
    def get_campus_settings(request: Request):
        return campus.get(*require_permission(request, "settings:read"))

    @app.put("/api/workspace/settings")
    def update_campus_settings(details: SettingsUpdate, request: Request):
        require_origin(request)
        return campus.save(*require_permission(request, "settings:update"), details.version, details.settings)

    @app.get("/api/workspace/branding/logo")
    def institution_logo(request: Request, institutionId: int = Query(gt=0)):
        active = current_session(request)["activeInstitution"]
        if active is None or active["id"] != institutionId:
            raise HTTPException(status_code=404, detail="Logo not found.")
        image = campus.logo(institutionId)
        if image is None:
            raise HTTPException(status_code=404, detail="Logo not found.")
        return Response(image, media_type="image/png", headers={"X-Content-Type-Options": "nosniff"})

    @app.put("/api/workspace/settings/logo")
    async def replace_logo(request: Request, version: int = Query(ge=0)):
        require_origin(request)
        scope = await run_in_threadpool(require_permission, request, "settings:update")
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > LOGO_LIMIT:
                raise HTTPException(status_code=413, detail="Logo must be 1 MiB or smaller.")
            data.extend(chunk)
        logo = await run_in_threadpool(sanitize_logo, bytes(data), request.headers.get("content-type", ""))
        return await run_in_threadpool(campus.set_logo, *scope, version, logo)

    @app.delete("/api/workspace/settings/logo")
    def remove_logo(request: Request, version: int = Query(ge=0)):
        require_origin(request)
        return campus.set_logo(*require_permission(request, "settings:update"), version, None)

    @app.get("/api/workspace/dashboard", response_model=AdministratorDashboard)
    def get_administrator_dashboard(request: Request):
        actor, institution = require_permission(request, "dashboard:read")
        overview = store.administrator_dashboard(actor, institution)
        if overview is None:
            raise HTTPException(status_code=403, detail="Administrator access required.")
        return {"institutionId": institution, **overview}

    @app.get("/api/workspace/roles")
    def list_roles(request: Request):
        return roles.roles(*require_permission(request, "roles:manage"))

    @app.post("/api/workspace/roles", status_code=201)
    def create_role(details: RoleDefinition, request: Request):
        require_origin(request)
        actor, institution = require_permission(request, "roles:manage")
        return {"id": roles.save(actor, institution, None, details.name, details.description, details.permissions, None)}

    @app.put("/api/workspace/roles/{key}")
    def update_role(key: str, details: RoleUpdate, request: Request):
        require_origin(request)
        actor, institution = require_permission(request, "roles:manage")
        return {"id": roles.save(actor, institution, key, details.name, details.description, details.permissions, details.version)}

    @app.delete("/api/workspace/roles/{key}", status_code=204)
    def delete_role(key: str, request: Request, version: int = Query(ge=1)):
        require_origin(request)
        actor, institution = require_permission(request, "roles:manage")
        roles.delete(actor, institution, key, version)
        return Response(status_code=204)

    @app.patch("/api/workspace/members/{member_id}", status_code=204)
    def update_member(member_id: int, details: MemberUpdate, request: Request):
        require_origin(request)
        actor, institution = require_permission(request, "members:update")
        roles.update_member(actor, institution, member_id, details.role, details.suspended,
                            details.expectedRole, details.expectedSuspended)
        return Response(status_code=204)

    @app.get("/api/workspace/audit-logs")
    def audit_logs(request: Request):
        return roles.logs(*require_permission(request, "audit_logs:read"))

    @app.post("/api/auth/invitations/accept", status_code=204)
    def accept_invitation(details: InvitationAcceptance, request: Request):
        require_origin(request)
        if not store.accept_invitation(details.token, details.name, details.password):
            raise HTTPException(status_code=410, detail="This invitation is unavailable.")
        return Response(status_code=204)

    def send_reset_code(email: str):
        if deliver_mail is None:
            return
        issued = store.issue_password_reset_code(email)
        if issued is None:
            return
        code, code_hash = issued
        try:
            deliver_mail(
                email,
                "Reset your Campus360 password",
                "A password reset was requested for your Campus360 account.\n\n"
                f"Your one-time verification code is {code}.\n"
                "Enter it on the password reset page within 10 minutes.\n\n"
                "If you did not request a reset, you can ignore this message.\n",
            )
        except (OSError, smtplib.SMTPException, ValueError, KeyError):
            store.discard_password_reset_code(email, code_hash)
            logger.warning("Campus360 password reset mail delivery failed.")

    @app.post("/api/auth/password-reset", status_code=202)
    def request_reset(details: PasswordResetRequest, request: Request, background: BackgroundTasks):
        require_origin(request)
        if deliver_mail is None:
            raise HTTPException(status_code=503, detail="Password reset delivery is unavailable.")
        background.add_task(send_reset_code, details.email)
        return Response(status_code=202)

    @app.post("/api/auth/password-reset/verify")
    def verify_reset(details: PasswordResetVerification, request: Request):
        require_origin(request)
        token = store.verify_password_reset_code(details.email, details.code)
        if token is None:
            raise HTTPException(status_code=410, detail="The verification code is unavailable.")
        return {"token": token}

    @app.post("/api/auth/password-reset/complete", status_code=204)
    def complete_reset(details: PasswordResetCompletion, request: Request):
        require_origin(request)
        if not store.complete_password_reset(details.token, details.password):
            raise HTTPException(status_code=410, detail="This reset link is unavailable.")
        return Response(status_code=204)

    @app.post("/api/auth/access-requests", status_code=202)
    def submit_access_request(details: AccessRequest, request: Request):
        require_origin(request)
        store.request_access(details.name, details.email, details.institution)
        return Response(status_code=202)

    @app.get("/api/auth/access-requests")
    def list_access_requests(request: Request):
        return store.access_queue(*require_permission(request, "access_requests:read"))

    @app.post("/api/auth/access-requests/{request_id}/approve", status_code=204)
    def approve_access_request(request_id: int, details: ApproveAccess, request: Request):
        require_origin(request)
        actor, institution = require_permission(request, "access_requests:approve")
        if deliver_mail is None:
            raise HTTPException(status_code=503, detail="Invitation delivery is unavailable.")
        item = store.review_access(actor, institution, request_id, details.role)
        if item is None:
            raise HTTPException(status_code=409, detail="This request cannot be approved.")
        try:
            deliver_mail(
                item["email"],
                "Your Campus360 invitation",
                f"Your request to join {item['institution']} on Campus360 was approved.\n\n"
                "Set your password using this one-time link before it expires:\n"
                f"{frontend_origin}/signup#invite={item['token']}\n",
            )
        except (OSError, smtplib.SMTPException, ValueError, KeyError):
            store.finish_access_delivery(request_id, item["invitation_id"], actor, institution, sent=False)
            raise HTTPException(status_code=503, detail="Invitation delivery failed.") from None
        store.finish_access_delivery(request_id, item["invitation_id"], actor, institution, sent=True)
        return Response(status_code=204)

    @app.post("/api/auth/access-requests/{request_id}/decline", status_code=204)
    def decline_access_request(request_id: int, request: Request, details: DeclineAccess | None = None):
        require_origin(request)
        actor, institution = require_permission(request, "access_requests:reject")
        if store.review_access(actor, institution, request_id, None, details.reason if details else None) is None:
            raise HTTPException(status_code=409, detail="This request cannot be declined.")
        return Response(status_code=204)

    @app.post("/api/auth/logout", status_code=204)
    def logout(request: Request):
        require_origin(request)
        token = request.cookies.get(COOKIE)
        if token:
            store.revoke_session(token)
        response = Response(status_code=204)
        response.delete_cookie(COOKIE, httponly=True, secure=secure_cookie, samesite="lax")
        return response

    return app


app = create_app(
    Path(os.getenv("CAMPUS360_DATABASE", "data/campus360.sqlite3")),
    origin=os.getenv("CAMPUS360_ORIGIN"),
    secure_cookie=os.getenv("CAMPUS360_LOCAL_HTTP") != "1",
)
