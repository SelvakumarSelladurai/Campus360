# Campus360 Frontend

React, TypeScript, and Vite frontend for Campus360. Tailwind CSS 4 runs
through the Vite plugin. The daisyUI plugin and the `campus360` theme are
defined in `src/styles/globals.css`. Reusable controls in
`src/components/ui` pair daisyUI components with Tailwind utilities.

```sh
npm ci
npm run dev
npm run lint
npm run typecheck
npm run build
```

## Authentication integration

The frontend calls the same origin by default. Vite forwards `/api` to port
9000 in development. For local setup and deployment, see
[the backend guide](../backend/README.md). The authentication contract is:

- `POST /api/auth/login` receives `{ email, password }`. On success, establish
  a server-managed session with an HTTP-only, secure cookie and return
  `{ "next": "workspace" }` or `{ "next": "institution-selection" }`.
- `GET /api/auth/session` reads the cookie and returns `{ user, memberships, activeInstitution }`
  or HTTP 401. The workspace routes use it to restore a session after refresh.
- `POST /api/auth/session/institution` validates and saves the selected institution.
  Users with multiple memberships can switch from the workspace.
- `POST /api/auth/logout` revokes the server session and clears the cookie.
- `POST /api/auth/password-reset` receives `{ email }` and returns HTTP 202
  regardless of account existence. Enter the emailed code on `/forgot-password`.
  `POST /api/auth/password-reset/verify` exchanges the code for a reset token.
  `POST /api/auth/password-reset/complete` consumes the token and revokes
  existing sessions when the new password is saved.
- `POST /api/auth/invitations/accept` receives `{ token, name, password }`.
  The backend creates the account and membership from the invitation and returns
  HTTP 204. An unavailable invite returns HTTP 410. The signup page reads the
  token from the URL fragment and clears it from the address bar after activation.
- `/request-access` submits a name, institutional email, and institution to
  `POST /api/auth/access-requests`. Administrators can review the queue at
  `/workspace/access-requests`, assign a role, and send an invitation.
- Return HTTP 401 for invalid credentials and 429 for rate limits. Enforce
  HTTPS, origin/CSRF protection, session expiry and rotation, and
  tenant membership and authorization on the server. If the API is on a
  different origin, configure credentialed CORS for the frontend origin.

The frontend stores no password or session token and leaves
session lifetime to the server. Serve `index.html` for frontend routes when
deploying. Set the HTTPS support, privacy, and terms destinations listed in
`.env.example` before release.

To preview authentication locally, set `VITE_AUTH_MODE=mock` in `.env.local`
and restart Vite. Use one of these local demo accounts:

- `selvakumardurai5973@gmail.com` with `Campus@123` opens the workspace route.
- `multi@example.test` with `Campus360Demo!` opens the institution-selection route.

`offline@example.test` demonstrates a network error with any nonempty
password. Other email and password combinations return invalid credentials.

The mock is opt-in during Vite development and is excluded from production
bundles. A full reload clears the in-memory mock session.

Invitation activation requires the real backend. Use the local invitation
command in the backend guide with mock mode disabled.
