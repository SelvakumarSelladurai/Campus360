import os
from contextlib import asynccontextmanager
from pathlib import Path
from secrets import token_urlsafe
from typing import Literal

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .store import AuthStore, passwords

COOKIE = "campus360_session"
LOCAL_ORIGINS = {"http://localhost:5173", "http://127.0.0.1:5173"}


class LoginDetails(BaseModel):
    email: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=1024)


class LoginResult(BaseModel):
    next: Literal["workspace", "institution-selection"]


class Account(BaseModel):
    id: int
    name: str
    email: str


class Membership(BaseModel):
    id: int
    name: str
    role: str


class Session(BaseModel):
    user: Account
    memberships: list[Membership]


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

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store.initialize()
        app.state.dummy_hash = passwords.hash(token_urlsafe(32))
        yield

    app = FastAPI(title="Campus360 API", lifespan=lifespan)

    @app.middleware("http")
    async def prevent_auth_caching(request: Request, call_next):
        response = await call_next(request)
        if request.url.path.startswith("/api/auth/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid_body(_request: Request, _error: RequestValidationError):
        return JSONResponse({"detail": "Invalid request."}, status_code=422)

    def require_origin(request: Request):
        if request.headers.get("origin") not in allowed_origins:
            raise HTTPException(status_code=403, detail="Invalid request origin.")

    @app.post("/api/auth/login", response_model=LoginResult)
    def login(details: LoginDetails, request: Request, response: Response):
        require_origin(request)
        user = store.find_user(details.email)
        hashed = user["password_hash"] if user else request.app.state.dummy_hash
        verified = passwords.verify(details.password, hashed)
        if user is None or not verified:
            raise HTTPException(status_code=401, detail="Invalid credentials.")

        token = store.create_session(user["id"], request.cookies.get(COOKIE))
        session = store.resolve_session(token)
        if session is None:
            raise HTTPException(status_code=401, detail="Session unavailable.")
        response.set_cookie(COOKIE, token, httponly=True, secure=secure_cookie, samesite="lax")
        return {"next": "institution-selection" if len(session["memberships"]) > 1 else "workspace"}

    @app.get("/api/auth/session", response_model=Session)
    def current_session(request: Request):
        token = request.cookies.get(COOKIE)
        session = store.resolve_session(token) if token else None
        if session is None:
            raise HTTPException(status_code=401, detail="Sign in required.")
        return session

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
