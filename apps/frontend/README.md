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
8000 in development. For local setup and deployment, see
[the backend guide](../backend/README.md). The authentication contract is:

- `POST /api/auth/login` receives `{ email, password }`. On success, establish
  a server-managed session with an HTTP-only, secure cookie and return
  `{ "next": "workspace" }` or `{ "next": "institution-selection" }`.
- `GET /api/auth/session` reads the cookie and returns `{ user, memberships }`
  or HTTP 401. The workspace routes use it to restore a session after refresh.
- `POST /api/auth/logout` revokes the server session and clears the cookie.
- `POST /api/auth/password-reset` receives `{ email }` and returns a generic
  success status regardless of account existence. The server sends and
  verifies expiring reset links.
- `POST /api/auth/register` receives `{ name, email, password }` and returns
  a generic HTTP 202 for accepted requests, including existing or ineligible
  accounts. The server validates the 15–128 character password policy,
  determines institution eligibility, and sends and verifies expiring email
  links before activating eligible accounts. Roles and memberships are
  assigned by the server.
- Return HTTP 401 for invalid credentials and 429 for rate limits. Enforce
  HTTPS, origin/CSRF protection, session expiry and rotation, and
  tenant membership and authorization on the server. If the API is on a
  different origin, configure credentialed CORS for the frontend origin.

Password reset and signup still require their backend endpoints. Institution
switching is pending. The frontend stores no password or authentication token and leaves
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

The signup preview shows a confirmation for a valid form without creating an
account or sending email. Use `offline@example.test` to preview a network error.
