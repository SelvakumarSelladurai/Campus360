# Campus360 authentication API

The first backend milestone covers password sign-in, restoring a session after
refresh, and signing out. A local SQLite database holds users, institution
memberships, and session records. Passwords use Argon2id. Session cookies contain
random opaque tokens and the database stores only their digests. Server-side
sessions expire after 12 hours.

## Run locally

From `apps/backend` on macOS or Linux:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
CAMPUS360_LOCAL_HTTP=1 .venv/bin/python -m campus360.seed_dev demo@example.test
CAMPUS360_LOCAL_HTTP=1 .venv/bin/python -m uvicorn campus360.main:app --host 127.0.0.1 --port 9000
```

The seeder prompts for a password and creates a development institution and
student membership. It refuses to overwrite an existing user. The database
defaults to `data/campus360.sqlite3` relative to the backend working directory.
Set `CAMPUS360_DATABASE` to use a different file.

From `apps/frontend`, run `VITE_AUTH_MODE=server VITE_API_BASE_URL= npm run dev -- --strictPort`
and open `http://localhost:5173/login`. Vite proxies `/api` to port 9000.
Local development accepts both `http://localhost:5173` and
`http://127.0.0.1:5173` unless `CAMPUS360_ORIGIN` selects a single origin.

## API

- `POST /api/auth/login` validates credentials, sets the session cookie and
  returns the next route based on the current memberships.
- `GET /api/auth/session` returns the signed-in account, memberships, and active institution, or
  HTTP 401 when the session is missing, revoked, or expired.
- `POST /api/auth/session/institution` receives `{ institutionId }`. The server
  checks membership before saving the choice in the current session. Accounts
  with a single membership enter that institution automatically.
- `GET /api/workspace/dashboard` returns member counts by role, open and approved
  access request totals, and the five most recent requests. Access is limited to
  administrators of the institution selected in the session.
- `POST /api/auth/logout` revokes the token and clears the cookie.
- `POST /api/auth/password-reset` receives `{ email }` and returns HTTP 202
  without revealing whether the account exists. It emails an eight-digit code
  that expires after 10 minutes and allows five verification attempts.
- `POST /api/auth/password-reset/verify` receives `{ email, code }` and exchanges
  a valid code for a one-time password reset token.
- `POST /api/auth/password-reset/complete` receives `{ token, password }`.
  It returns HTTP 204 after updating the password and revoking all existing
  sessions and reset tokens for the account. An expired or used link returns
  HTTP 410.
- `POST /api/auth/invitations/accept` receives `{ token, name, password }` and
  returns HTTP 204 on activation. HTTP 410 means the invitation is unavailable.
- `POST /api/auth/access-requests` receives `{ name, email, institution }` and
  returns HTTP 202. The institution is matched by name, and duplicate requests
  for the same email and institution are folded into the original request.
- Institution administrators review the active institution’s queue at `GET /api/auth/access-requests`
  and use the corresponding `/{id}/approve` or `/{id}/decline` endpoints.
  Approval accepts a role and sends an expiring invitation.

## Try the access request workflow

Create a development administrator from `apps/backend`:

```sh
CAMPUS360_LOCAL_HTTP=1 .venv/bin/python -m campus360.seed_dev admin@example.test --role administrator
```

Submit a request at `http://localhost:5173/request-access`. With the default
seed settings, use `Campus360 Demo Institution` as the institution name.
Sign in as the administrator, open **Review access requests**, choose a role,
and select **Approve and invite**. In local HTTP mode without SMTP, the email
is written to `data/mail/*.eml` next to the SQLite database. Open the invitation
link from the message to activate the account.

To deliver email through SMTP, set `CAMPUS360_SMTP_HOST`,
`CAMPUS360_SMTP_FROM`, and optionally `CAMPUS360_SMTP_PORT` (default 587).
Set `CAMPUS360_SMTP_USERNAME` and `CAMPUS360_SMTP_PASSWORD` if the relay
requires authentication. The relay must support STARTTLS. Keep the mail
credentials in the backend environment. Failed deliveries stay in the queue
so administrators can retry. A retry replaces the previous unused invite.

## Try password reset

Open `http://localhost:5173/forgot-password` and enter the email address of a
seeded user. With SMTP disabled in local HTTP mode, open the reset message in
`data/mail/*.eml`. Enter the eight-digit code on the same page within
10 minutes, then set a new password.
After completing the reset, sign in again on each device. Only token digests
are stored in SQLite. Treat the local mailbox as private because its messages
contain usable links.

## Try an invitation

With the local demo institution seeded and both servers running, issue a link
for a new email address from `apps/backend`:

```sh
CAMPUS360_LOCAL_HTTP=1 .venv/bin/python -m campus360.invite_dev issue invited@example.test --role faculty
```

Open the printed link, choose a password of 15–128 characters, then sign in
using the invited email. The invitation supplies the email, institution, and
role. Links expire after 24 hours by default and are single-use. Reissuing a
link for the same email and institution revokes previously unused links.

To withdraw a link, use the printed invitation ID:

```sh
CAMPUS360_LOCAL_HTTP=1 .venv/bin/python -m campus360.invite_dev revoke 1
```

The command is for local operators. It prints the secret link to the terminal.
Existing accounts need a separate, signed-in flow for joining institutions.

For deployment, serve the UI and API under one HTTPS origin, route `/api` to
FastAPI, and set `CAMPUS360_ORIGIN` to the exact public origin. Leave
`CAMPUS360_LOCAL_HTTP` unset to keep Secure cookies. Login, logout, and
activation require the configured browser Origin. Apply rate limiting before a
public rollout. Production database migrations, deployment-specific SMTP
configuration remain pending.

### Dashboard reporting and directory

`GET /api/workspace/dashboard` returns 60 completed UTC days in
`requestActivity`. Each bucket contains `date` (Unix seconds at UTC midnight)
and a map of request counts by current status. Buckets group by submission
date. Statuses describe the current snapshot of each request. The API does not
record when a request changed status.

`GET /api/workspace/members` supports `q`, `role`, `sort` (name, email, role),
`direction` (asc, desc), and `page`. It returns ten members per page,
the filtered total, and available roles. Both routes require administrator
access for the institution in the session.

Member growth and period comparisons need membership join dates. Active member
counts and engagement trends need an agreed activity definition and recorded
events. Historical reviews and administrative activity need event timestamps.

### Role-based access control

Startup applies an idempotent SQLite migration that adds the permission catalog,
system and custom roles, role-permission mappings, audit records and membership
suspension status. Existing membership rows remain the single role assignment
for each user and institution. Existing `administrator` assignments map to
Campus Admin. The reserved Super Admin role requires trusted provisioning and
has no implicit access to institutions where the user has no membership.
Other system roles receive no administrative capabilities by default.

`GET /api/auth/session` returns effective permissions for the active institution.
Protected APIs re-evaluate permissions on each request. Suspending a membership
removes that institution from the user's session view on the next request.
Other institution memberships remain available.

- `GET/POST /api/workspace/roles` lists the catalog and creates custom roles.
- `PUT/DELETE /api/workspace/roles/{id}` requires the current role version.
  Custom roles must be unassigned before deletion.
- `PATCH /api/workspace/members/{id}` changes role and suspension state using the
  expected current role and status to detect concurrent edits.
- `GET /api/workspace/audit-logs` returns the latest 100 events for the active
  institution. Events record IDs and changes. No passwords, codes or tokens are logged.

Role administration and membership changes cannot be delegated through custom
roles. Campus Admin assignments are managed explicitly and Super Admin
assignments are protected. An administrator cannot change their own membership
and the last Campus Admin cannot be removed or suspended through these APIs.

Department and resource-owner policies require department and resource data.
Member creation, deletion, campus settings and audit export are not exposed as
permissions until those operations exist. Run the backend tests with
`.venv/bin/python -m unittest discover -s tests -v` from `apps/backend`.

### Member lifecycle and invitation history

The additive SQLite migration adds membership display name, archival status
and optional join timestamp, invitation delivery and replacement metadata,
and access-request reviewer, review timestamp and rejection reason. Legacy
join and review dates are left unknown. New memberships get a join timestamp
when the invitation is accepted. No existing account records are deleted.

- `GET /api/workspace/members` also supports archived status and UTC Unix-second
  filters `joinedFrom` (inclusive) and `joinedTo` (exclusive).
- `GET /api/workspace/members/{id}` shows the institution profile, role, effective
  permissions and, with audit access, membership events.
- `PATCH /api/workspace/members/{id}/profile` edits the institution display name
  using an expected previous value. `PATCH /api/workspace/members/{id}/archive`
  archives or restores a membership using its expected previous state. Restoring
  preserves any suspension that was in effect before archival.
- `POST /api/workspace/members/revoke-sessions` accepts up to 25 member IDs.
  It revokes sessions selected into the active institution and all sessions
  for users with no other available membership. The operation is atomic.
- `GET/POST /api/workspace/invitations` lists or issues member invitations.
  `POST /api/workspace/invitations/{id}/resend` replaces a standalone invitation
  with a fresh 24-hour link. `POST /api/workspace/invitations/{id}/revoke` disables
  unused links. Emails use the existing SMTP or local mailbox configuration.
- `GET /api/workspace/access-requests` supports status, applicant search and
  pagination, and returns reviewer information and counts. Decline accepts
  `{ reason }`. Legacy clients can omit it. Review attempts and outcomes are
  recorded in the institution audit log.

Invitations are limited to 30 per institution per minute, with at most one
standalone invitation per recipient per minute. The public request endpoint
continues returning a generic response and caps inserts at 30 per institution
per minute. Use edge request limits for public endpoints in production.

Accounts are created through invitation activation. Self-service or
administrator-entered passwords, cross-institution account linking, department
assignment, and last-activity tracking are outside the current data model.
Active totals describe enabled memberships. Growth shows recorded joins over
completed UTC days, and legacy memberships with unknown dates are called out.

### Campus settings

Campus360 uses the active institution as its campus and tenant boundary. Campus
Settings extends that record. Independent sites, site administrators and
campus-level access rules need a separate campus model.

- `GET /api/workspace/settings` reads the institution profile and configuration.
  `PUT /api/workspace/settings` saves `{ version, settings }`; a stale version
  returns 409. Institution codes are unique across all institutions.
- `PUT /api/workspace/settings/logo?version=N` accepts a raw PNG, JPEG, or WebP
  body up to 1 MiB and re-encodes it into a PNG without original metadata.
  `DELETE` removes it. `GET /api/workspace/branding/logo?institutionId=ID`
  serves the resulting image only to sessions active in that institution.
- The workspace session exposes presentation settings. The sidebar uses the
  institution logo and accent, and workspace timestamps use regional settings.
  Reporting windows remain UTC. Academic periods, holidays, working days and
  operating hours are stored as configuration for downstream academic modules.
- Access requests can be paused and filtered by exact email domain. Invitation
  issuance enforces institution status and allowed domains. The configured
  expiry applies to new invitations sent from the workspace. The default role
  applies to direct invitations when no role is supplied. Deactivating an
  institution pauses intake and new invitations; existing sign-in, memberships,
  and previously issued invitations continue to work.
- Settings require `settings:read` or `settings:update` as appropriate. Saves
  are versioned and audited. Contact fields and uploaded image content are
  excluded from audit values. The global favicon, authentication and session
  policies, UI language, and notification delivery configuration are unchanged.

### Department management

Departments belong to the active institution. The application uses the
institution as its campus boundary. The additive SQLite migration creates
department, member-assignment, and head-assignment tables. Composite foreign
keys prevent cross-institution links, and partial unique indexes enforce one
open assignment per member and one head per department.

- `GET/POST /api/workspace/departments` lists or creates departments.
  Listing supports name/code search, status, sort, and 15 items per page.
- `GET/PUT /api/workspace/departments/{id}` reads or edits a department.
  Details include 25 current assignments per page and bounded recent history.
- `PATCH /api/workspace/departments/{id}/status` activates, deactivates, or
  archives. Archive requires an inactive department with no open assignments.
  Archived records and history are retained.
- `GET /api/workspace/departments/{id}/candidates` searches eligible institution
  faculty and staff. `POST .../{id}/assignments` assigns a member.
  `DELETE .../{id}/assignments/{assignmentId}?version=N` ends an assignment.
- `PUT /api/workspace/departments/{id}/head` assigns or replaces an eligible
  faculty head. Pass a null assignment to remove the head.

Updates use the department version and return 409 on stale edits. Access is
controlled by the `departments:read`, `departments:create`,
`departments:update`, `departments:archive`, `departments:assign_hod`, and
`departments:manage_members` permissions. A current, eligible head derives
read-only access to their active department. This does not change their
institutional role or grant access to other modules. End head assignments
before suspending, archiving, or moving a head to an ineligible membership role.

Faculty and staff counts use enabled, open assignments. A person may be
assigned to multiple departments, so counts describe assignments rather
than unique people across the institution. Separate campuses, student
enrollments, department programs, and primary-assignment designations are
outside the current data model. Department exports are not exposed.

## Academic Structure

The Academic Management workspace is available at `/workspace/academic`.
It uses institution-scoped degree, program, subject, regulation, curriculum,
batch, section, and event tables. The additive startup migration creates the
tables and indexes and adds academic permissions to the permission registry.
Campus Settings remains the source for academic years, scheduled terms,
holidays, and working days. Academic year starts identify years in regulations
and batches. Referenced year dates cannot be removed or changed through either
settings surface.

The workspace API is under `/api/workspace/academic`:

| Method and path | Function |
| --- | --- |
| GET `/overview` | Scoped counts, distributions, current year, and upcoming events |
| GET, PUT `/periods` | Read or update the shared, versioned academic settings |
| GET `/calendar?start=YYYY-MM-DD&end=YYYY-MM-DD` | Terms, holidays, and active events in a bounded range |
| GET `/department-choices?q=` | Institution department search for profile forms |
| GET, POST `/{kind}` | List or create degrees, programs, subjects, regulations, curricula, batches, sections, or events |
| GET, PUT `/{kind}/{id}` | Read or update one record |

Use `q`, `status`, `page`, `sort`, and `direction` on directory requests.
Writes use the current record version and return HTTP 409 for stale versions.
Curricula start as drafts, validate allocations against program semesters and
credit requirements on publication, and snapshot semester names and subject
names, codes, and credits. Revisions create new records. Admission batches
retain their original curriculum association. Archival preserves records and
requires dependent records to be archived first.

Institution-wide access requires `academic:read`. Writes require the matching
`academic:{kind}_manage` permission. Publishing and archiving curricula require
`academic:curricula_publish`. Academic period writes require
`academic:periods_manage`. Active department heads receive derived read access
to the programs, subjects, curricula, batches, and sections in their current
department assignments. These assignments confer read access only.

Campuses use the existing institution boundary. Scheduled terms are institution
calendar periods. Program semester definitions and their curriculum allocations
are separate. Examination events are calendar markers. Student enrollment,
faculty allocation, subject prerequisites, and examination scheduling are
outside this version of the module.

## Student Management

The administrative workspace is at `/workspace/academic/students`. Linked
students use `/workspace/student-portal`. The additive startup migration adds
student identities, enrollment history, lifecycle events, CSV import receipts,
and rate-limit counters. Run the updated backend to apply it.

Profiles are separate from users and memberships. The institution ID and
generated student number identify a permanent profile. Number prefixes use the
institution code and fall back to STU. The per-institution sequence and assigned
number survive profile changes. Registration and optional
admission numbers are institution-unique, while roll numbers are unique among
open enrollments in a section. A section determines its batch, program,
department and published curriculum. Enrollments preserve display snapshots
and previous assignments. Referenced term dates remain available in Campus
Settings. Only open enrollments consume capacity. Administrative progression
is manual and requires an explicit effective date.

The API base is `/api/workspace/students`:

| Method and path | Function |
| --- | --- |
| GET, POST `/` (base without trailing slash) | Search, filter and paginate, or admit |
| GET `/overview` | Scoped analytics and recent admissions |
| GET `/choices/{kind}` | Search departments, programs, batches, sections, and terms |
| GET, PUT `/{id}` | View history and profile, or edit authorized profile fields |
| POST `/{id}/transition` | Transfer, promote, or change enrollment status |
| PUT `/{id}/account?unlink=false` | Link or unlink the matching institutional student membership |
| POST `/{id}/invite` | Send a student invitation through the existing mail service |
| POST `/bulk-archive` | Archive eligible selected records in one transaction |
| GET `/import-template`, POST `/import?preview=true` | Download the strict template and validate or commit |
| GET `/export` | Download a restricted and audited CSV |

`GET /api/workspace/student-portal` returns only the signed-in user's linked
profile, and `GET /api/workspace/student-portal/calendar` returns the
institution academic calendar for the requested bounded date range.

Directory search uses `q`, `status`, `departmentId`, `programId`, `batchId`,
`sectionId`, `semester`, `sort`, `direction`, and `page`. Mutations on existing
students require the current version. Student membership suspension and
reactivation use the existing Members module. Invitations create or activate
memberships through the existing signup flow. An administrator then links the
matching student email.

An import is atomic and limited to 100 rows. Use academic section IDs from
the section details or choices API and the exact term start date. Preview
rolls back all provisional writes. Commit revalidates all rows and protects
against replay of the same CSV. The export omits email, phone, address,
guardians, and authentication information.

Account linking, personal contact access, lifecycle operations, and import and
export have separate permissions. Current department heads have academic
read access scoped to their departments. Guardian contact designation confers
no portal access. Student documents require private file storage and remain
outside this implementation. Attendance, marks, fees, announcements, and
automatic academic promotion require their own supported modules.

## Faculty Management

The faculty workspace is at `/workspace/academic/faculty` and the linked
account workspace is at `/workspace/faculty-portal`. Start the updated
backend to apply the additive SQLite migration for faculty profiles,
employment options, employee-number sequences, department history, teaching
offerings and assignments, and CSV import receipts.

Employee numbers use a per-institution sequence and the institution code
(or FAC when the code is unset). Employment profiles are separate from
memberships. Each faculty profile has one current employment department and
retains its prior assignments. Manage HOD appointments in Departments.
Unlinking, transferring, or retiring a linked HOD requires resolving the
existing appointment first.

A teaching offering is unique for its institution, section, subject,
semester, and term. Its section determines the batch, program, department,
and published curriculum. Teachers must belong to the offering's
department. Workload is the sum of open assignment minutes per week within
each term. Exceeding the configured limit produces a warning and leaves the
assignment available for review. Enter weekly availability and unavailability windows or
specific-date exceptions in institution-local time.

The API base is `/api/workspace/faculty`:

| Method and path | Function |
| --- | --- |
| GET, POST (base) | Directory and onboarding |
| GET `/overview`, `/choices/{kind}` | Dashboard and lookup options |
| GET, PUT `/options` | Versioned designation and employment-type lists |
| GET, PUT `/{id}` | Faculty details and profile edits |
| POST `/{id}/movement`, `/bulk-archive` | Transfer, change status, or archive |
| PUT `/{id}/account`, POST `/{id}/invite` | Link accounts and send existing activation invitations |
| PUT `/{id}/availability` | Update a faculty member's unavailable windows |
| GET, POST `/offerings` | Search and create offerings |
| POST `/offerings/{id}/assignments`, `/offerings/{id}/archive` | Assign faculty or archive an offering |
| POST `/assignments/{id}/end` | Close an assignment and remove roster access |
| GET `/import-template`, POST `/import?preview=true`, GET `/export` | Template, atomic CSV import, and restricted export |

The portal API at `/api/workspace/faculty-portal` serves the caller's linked
profile, term calendar, availability updates, and `/groups/{assignmentId}`.
A group returns names and roll numbers only when the caller owns the open
assignment and the term is in progress. Directory access does not confer
roster access. Contact and qualification details require the personal-read
permission or ownership. Existing membership suspension also revokes portal
access. Audit events omit contact details and employment form values.

### Manual website test

1. Start the backend on port 9000 and the frontend on port 5173 using the
   local commands above. Sign in with an existing campus administrator.
2. Ensure the institution has an active department and a configured term.
   For teaching, also configure an active section with a published curriculum
   that includes a subject in the selected semester.
3. Open **Faculty** under **Academic Management**. Select **Onboard faculty**,
   complete the three steps, and verify the generated employee number on the profile.
4. Open **Teaching offerings**, create an offering for that term and section,
   and assign the new faculty member. Return to the profile to verify the
   assignment and the weekly workload. To verify an overload warning, use
   an assignment above the saved weekly limit.
5. In the faculty profile, record an unavailable window and verify it after
   reload. Link an existing faculty membership with a matching email, or send
   an invitation if mail delivery is configured and link it after activation.
   Sign in as that faculty member to verify the portal. A current-term
   assignment gives access to its corresponding student group.
6. Use **Import CSV** to download the template and preview test rows with
   department IDs from the Departments directory. Import is capped at 100
   rows and rolls back the whole file if any row fails. End open teaching
   assignments before transferring or deactivating a profile. Inactive
   faculty can be archived individually or in bulk.

## Classroom and Resource Management

Open `/workspace/academic/resources` from Academic Management. The additive
SQLite startup migration creates buildings, floors, rooms, room department
eligibility, maintenance history, room-type settings, and CSV import receipts.
The existing institution is the campus boundary. Building codes are unique
per institution, floor codes and levels are unique per building, and room
numbers are unique per building across floors. Archived room numbers remain
reserved.

Rooms can be dedicated to a department, shared across the institution, or
shared with specified departments. Optional activity restrictions and equipment
quantities factor into the suitability check alongside seating and availability.
A HOD can read rooms available to departments they lead. Institution-wide
reads, facilities, room editing, eligibility, equipment, availability,
maintenance, room types, imports, exports, and archival have separate
permissions. Changes use version checks and transactions. Availability
revisions and cancelled maintenance periods remain auditable.

| Method and path under `/api/workspace/resources` | Function |
| --- | --- |
| GET `/overview`, `/facilities/{kind}` | Scoped statistics, buildings, floors, and eligible department choices |
| POST `/buildings`, PUT `/buildings/{id}` | Create or edit a building |
| POST `/buildings/{id}/floors`, PUT `/floors/{id}` | Create or edit a floor |
| GET, PUT `/types` | Read or update the institution room-type list |
| GET, POST `/rooms` | Filter and paginate rooms, or create a room |
| GET, PUT `/rooms/{id}` | Read or edit a room |
| PUT `/rooms/{id}/{eligibility,equipment,availability}` | Replace room eligibility, equipment, or availability rules |
| POST `/rooms/{id}/maintenance`, `/rooms/{id}/maintenance/{period}/cancel` | Record or cancel a closure |
| POST `/rooms/{id}/check` | Check a same-day time range and requested resources |
| POST `/rooms/{id}/archive`, `/bulk-archive` | Archive inactive rooms after resolving pending closures |
| GET `/import-template`, POST `/import?preview=true`, GET `/export` | Atomic CSV import with preview and restricted export |

Times are institution-local. Date exceptions override the overlapping part
of recurring rules. On a weekday with an explicit available window, times
outside its available windows are closed by default. A weekday with no
available window defaults to open outside explicit unavailability.
Maintenance and closures always take precedence. The suitability check
evaluates the saved rules for a proposed use. It does not create reservations
or check an external timetable.

### Manual website test

1. Start the updated backend and its frontend proxy with the local commands
   above. Sign in as an existing campus administrator.
2. Open **Academic Management → Classrooms and Resources → Buildings and
   Floors**. Create a building, then a floor within it. Note the floor ID
   displayed in the list for CSV imports.
3. Open **Classrooms and Laboratories**. Create a room and try adding the same
   number to another floor in the building to verify the duplicate error.
4. Open the room. Set a dedicated department or shared eligibility, enter
   seating and accessibility information, and add equipment such as a projector.
5. Add a recurring window and an overlapping date-specific exception. Use
   **Check suitability** to verify that the exception changes the result.
   Schedule a temporary closure and verify that it overrides availability.
   Cancel it and confirm that the cancelled period stays in the history.
6. Download the CSV template and preview a file with valid floor IDs and
   configured room types. Include a duplicate room number to confirm the
   row-level error and full rollback. Then import a corrected file.
7. Set a room to inactive, resolve current or future closures, and archive
   it. Verify that it remains accessible in the archived directory filter.
8. Sign in as a HOD and verify that the directory shows eligible shared rooms
   and rooms dedicated to their department. Try the direct URL for a room
   dedicated to another department and verify that access is denied.
