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
CAMPUS360_LOCAL_HTTP=1 .venv/bin/python -m uvicorn campus360.main:app --host 127.0.0.1 --port 8000
```

The seeder prompts for a password and creates a development institution and
student membership. It refuses to overwrite an existing user. The database
defaults to `data/campus360.sqlite3` relative to the backend working directory.
Set `CAMPUS360_DATABASE` to use a different file.

From `apps/frontend`, run `VITE_AUTH_MODE=server VITE_API_BASE_URL= npm run dev -- --strictPort`
and open `http://localhost:5173/login`. Vite proxies `/api` to port 8000.
Local development accepts both `http://localhost:5173` and
`http://127.0.0.1:5173` unless `CAMPUS360_ORIGIN` selects a single origin.

## API

- `POST /api/auth/login` validates credentials, sets the session cookie and
  returns the next route based on the current memberships.
- `GET /api/auth/session` returns the signed-in account and memberships, or
  HTTP 401 when the session is missing, revoked, or expired.
- `POST /api/auth/logout` revokes the token and clears the cookie.

For deployment, serve the UI and API under one HTTPS origin, route `/api` to
FastAPI, and set `CAMPUS360_ORIGIN` to the exact public origin. Leave
`CAMPUS360_LOCAL_HTTP` unset to keep Secure cookies. Login and logout require
the configured browser Origin. Apply login rate limiting before a public
rollout. Production database migrations and provisioning, registration and
email verification, password reset, and institution switching are pending
subsequent milestones.
