"""Single-person workstation server: prompt-to-pattern without a database (SPIKE-005).

For trying the platform on one computer where Docker / PostgreSQL are not
available. One process serves the bundled web UI and the endpoints it uses for
the Describe → draft flow:

* ``GET /v1/evaluation/identity`` — the fixed local organisation and user
* ``GET/POST /v1/projects``, ``GET /v1/projects/{id}`` — project names only, in a
  small JSON file (no measurements are stored)
* ``GET /v1/garment-drafts``, ``POST …/assistant/garment-intake``,
  ``POST …/patterns/draft`` — the same core as the control plane
  (``pattern_api.drafting``): mock assistant, pattern kernel, production-blocked
  output.

It listens on 127.0.0.1 only and has no accounts: anyone who can use this
computer can use it. Sharing through a Cloudflare quick tunnel
(``deploy/workstation/share-online.ps1``) is allowed only while a tunnel
password file exists in the data folder: requests addressed to a
``*.trycloudflare.com`` host (or the permanent host named in
``tunnel-hostname.txt`` for a named tunnel) must then give that password (HTTP Basic), and
repeated wrong passwords are slowed down. It is not multi-user, has no audit trail and no
revisions — those need the control plane (Atelier install). Not for customer
data.

    python -m pattern_api.workstation --kernel <pattern-kernel> --drafts <fixtures/drafts>
        --web <apps/web/dist> --data <folder> [--port 8080] [--open]
"""

from __future__ import annotations

import argparse
import base64
import hmac
import json
import os
import pathlib
import re
import threading
import time
import uuid
import webbrowser
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, FastAPI, Header, Request
from fastapi.responses import FileResponse, Response
from pattern_ai.garment_intake import GarmentDraft
from pattern_ai.sizing import SizeChart, load_size_charts
from pydantic import BaseModel, Field, field_validator

from .drafting import (
    DraftPatternRequest,
    DraftPatternResponse,
    DxfExportResponse,
    GarmentDraftsOut,
    GarmentIntakeRequest,
    GarmentIntakeResponse,
    GradedDraftResponse,
    GradedSizesOut,
    PatternEditRequest,
    PatternEditResponse,
    SizeChartOut,
    SuggestRequest,
    SuggestResponse,
    build_catalogue,
    build_pattern_index,
    drafts_out,
    graded_sizes_out,
    mock_gateway,
    run_draft,
    run_dxf_export,
    run_graded_draft,
    run_intake,
    run_pattern_edit,
    run_suggest,
    size_charts_out,
)
from .errors import ApiError, install_error_handlers
from .routers.evaluation import EVALUATION_ACTOR, EVALUATION_ROLES, EvaluationIdentity

SYNTHETIC = "SYNTHETIC_NOT_FOR_PRODUCTION"
MAX_PROJECTS = 500
MAX_BODY_BYTES = 8 * 1024 * 1024
LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1")
TUNNEL_HOST = re.compile(r"^[a-z0-9-]{1,63}\.trycloudflare\.com$")
TUNNEL_PASSWORD_FILE = "tunnel-password.txt"  # noqa: S105 - a file name, not a password
TUNNEL_HOSTNAME_FILE = "tunnel-hostname.txt"  # the permanent link's host, e.g. cad.example.com
HOSTNAME = re.compile(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
MAX_FAILURES = 10
FAILURE_WINDOW_S = 600.0


class TunnelGate:
    """HTTP Basic password for visitors coming through a Cloudflare quick tunnel."""

    def __init__(self, data_dir: pathlib.Path) -> None:
        self.file = data_dir / TUNNEL_PASSWORD_FILE
        self.host_file = data_dir / TUNNEL_HOSTNAME_FILE
        self.failures: dict[str, list[float]] = {}

    def password(self) -> str | None:
        try:
            pw = self.file.read_text(encoding="utf-8-sig").strip()
        except OSError:
            return None
        return pw if len(pw) >= 8 else None

    def is_tunnel_host(self, host: str) -> bool:
        """A quick-tunnel host, or the permanent host set up for a named tunnel."""
        if TUNNEL_HOST.match(host):
            return True
        try:
            own = self.host_file.read_text(encoding="utf-8-sig").strip().lower()
        except OSError:
            return False
        return bool(HOSTNAME.match(own)) and host == own

    def check(self, request: Request) -> Response | None:
        """None when the visitor may pass, else the response to send."""
        pw = self.password()
        if pw is None:
            return Response(status_code=421)  # not sharing: only this computer
        who = request.headers.get("cf-connecting-ip") or "unknown"
        now = time.monotonic()
        recent = [t for t in self.failures.get(who, []) if now - t < FAILURE_WINDOW_S]
        self.failures[who] = recent
        if len(recent) >= MAX_FAILURES:
            return Response("Too many wrong passwords - wait 10 minutes.", status_code=429)
        given = ""
        auth = request.headers.get("authorization", "")
        if auth.lower().startswith("basic "):
            try:
                given = base64.b64decode(auth[6:], validate=True).decode("utf-8").split(":", 1)[-1]
            except (ValueError, UnicodeDecodeError):
                given = ""
        if hmac.compare_digest(given.encode(), pw.encode()):
            return None
        if auth:
            recent.append(now)
        return Response(
            "Pattern CAD: enter the password you were given (any user name).",
            status_code=401,
            headers={"WWW-Authenticate": 'Basic realm="Pattern CAD", charset="UTF-8"'},
        )


class WorkstationConfig(BaseModel):
    kernel_cli: str
    drafts_dir: str
    web_dir: str | None = None
    data_dir: str
    # Size charts for grading; defaults to a "size_charts" folder beside the drafts.
    size_charts_dir: str | None = None
    kernel_timeout_s: float = 30.0


class Project(BaseModel):
    project_id: uuid.UUID
    name: str
    garment_family: str
    restriction_labels: list[str]
    row_version: int
    created_at: datetime


class ProjectPage(BaseModel):
    items: list[Project]
    next_cursor: str | None


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    garment_family: str = Field(pattern=r"^[a-z][a-z0-9_.-]{1,63}$")
    synthetic: bool = False


# A reusable customer measurement profile: enter the measurements once, then fit
# any picked pattern to them (made-to-measure). Codes match the garment manifests.
_CODE = r"^[a-z][a-z0-9_]{1,63}$"
MAX_MEASUREMENT_MM = 5000.0


class GradedDraftRequest(BaseModel):
    draft_id: str = Field(pattern=r"^[a-z][a-z0-9_:;=.-]{1,127}$")
    chart: str = Field(pattern=_CODE)


class MeasurementProfileIn(BaseModel):
    measurements_mm: dict[str, float] = Field(default_factory=dict)

    @field_validator("measurements_mm")
    @classmethod
    def _check(cls, v: dict[str, float]) -> dict[str, float]:
        if len(v) > 200:
            raise ValueError("too many measurements")
        for code, mm in v.items():
            if not re.fullmatch(_CODE, code):
                raise ValueError(f"invalid measurement code {code!r}")
            if not (0.0 < mm <= MAX_MEASUREMENT_MM):
                raise ValueError(f"measurement {code} out of range")
        return v


class MeasurementProfile(BaseModel):
    measurements_mm: dict[str, float]
    updated_at: datetime | None


class Store:
    """Projects (names and garment family only) in ``<data>/workstation.json``."""

    def __init__(self, data_dir: pathlib.Path) -> None:
        data_dir.mkdir(parents=True, exist_ok=True)
        self.path = data_dir / "workstation.json"
        self.lock = threading.Lock()
        if self.path.exists():
            doc = json.loads(self.path.read_text(encoding="utf-8"))
        else:
            doc = {"schema_version": "pattern-workstation/0.1", "tenant_id": str(uuid.uuid4()), "projects": []}
            self._write(doc)
        self.tenant_id = uuid.UUID(doc["tenant_id"])
        self.projects: list[dict[str, Any]] = list(doc.get("projects", []))

    def _write(self, doc: dict[str, Any]) -> None:
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(doc, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)

    def add(self, body: ProjectCreate) -> Project:
        with self.lock:
            if len(self.projects) >= MAX_PROJECTS:
                raise ApiError(409, "too_many_projects", "This workstation holds at most 500 projects.")
            p = Project(
                project_id=uuid.uuid4(),
                name=body.name,
                garment_family=body.garment_family,
                restriction_labels=[SYNTHETIC] if body.synthetic else [],
                row_version=1,
                created_at=datetime.now(UTC),
            )
            self.projects.insert(0, json.loads(p.model_dump_json()))
            self._write(
                {
                    "schema_version": "pattern-workstation/0.1",
                    "tenant_id": str(self.tenant_id),
                    "projects": self.projects,
                }
            )
            return p

    def all(self) -> list[Project]:
        return [Project.model_validate(p) for p in self.projects]

    def get(self, project_id: uuid.UUID) -> Project:
        for p in self.projects:
            if p["project_id"] == str(project_id):
                return Project.model_validate(p)
        raise ApiError(404, "not_found", "Project not found.")

    def _row(self, project_id: uuid.UUID) -> dict[str, Any]:
        for p in self.projects:
            if p["project_id"] == str(project_id):
                return p
        raise ApiError(404, "not_found", "Project not found.")

    def measurements(self, project_id: uuid.UUID) -> MeasurementProfile:
        row = self._row(project_id)
        return MeasurementProfile(
            measurements_mm=dict(row.get("measurements_mm", {})),
            updated_at=row.get("measurements_updated_at"),
        )

    def save_measurements(self, project_id: uuid.UUID, mm: dict[str, float]) -> MeasurementProfile:
        with self.lock:
            row = self._row(project_id)
            row["measurements_mm"] = dict(mm)
            row["measurements_updated_at"] = datetime.now(UTC).isoformat()
            self._write(
                {
                    "schema_version": "pattern-workstation/0.1",
                    "tenant_id": str(self.tenant_id),
                    "projects": self.projects,
                }
            )
            return MeasurementProfile(measurements_mm=dict(mm), updated_at=row["measurements_updated_at"])


def _tenant(request: Request, x_tenant_id: Annotated[str | None, Header()] = None) -> uuid.UUID:
    store: Store = request.app.state.store
    if x_tenant_id is None or x_tenant_id.lower() != str(store.tenant_id):
        raise ApiError(404, "tenant_not_found", "Unknown organisation.")
    return store.tenant_id


Tenant = Annotated[uuid.UUID, Depends(_tenant)]


def create_app(cfg: WorkstationConfig) -> FastAPI:
    app = FastAPI(title="Pattern CAD Workstation", docs_url=None, redoc_url=None, openapi_url=None)
    install_error_handlers(app)
    store = Store(pathlib.Path(cfg.data_dir))
    app.state.store = store
    catalogue: list[GarmentDraft] = build_catalogue(cfg.drafts_dir, cfg.kernel_cli, cfg.kernel_timeout_s)
    pattern_index = build_pattern_index(catalogue)
    charts_dir = cfg.size_charts_dir or str(pathlib.Path(cfg.drafts_dir).parent / "size_charts")
    size_charts: dict[str, SizeChart] = load_size_charts(pathlib.Path(charts_dir))
    gateway = mock_gateway()
    gate = TunnelGate(pathlib.Path(cfg.data_dir))

    @app.middleware("http")
    async def local_only(request: Request, call_next: Any) -> Response:
        # Refuse requests addressed to another host name (DNS rebinding) and big bodies;
        # a Cloudflare quick-tunnel host passes only with the tunnel password.
        host = (request.headers.get("host") or "").rsplit(":", 1)[0].strip("[]").lower()
        if host not in LOCAL_HOSTS:
            if not gate.is_tunnel_host(host):
                return Response(status_code=421)
            refused = gate.check(request)
            if refused is not None:
                return refused
        length = request.headers.get("content-length")
        if length is not None and (not length.isdigit() or int(length) > MAX_BODY_BYTES):
            return Response(status_code=413)
        resp: Response = await call_next(request)
        return resp

    api = APIRouter(prefix="/v1")

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "mode": "workstation"}

    @api.get("/evaluation/identity", response_model=EvaluationIdentity)
    def identity() -> EvaluationIdentity:
        return EvaluationIdentity(
            tenant_id=store.tenant_id,
            display_name="This computer (workstation)",
            actor_id=EVALUATION_ACTOR,
            roles=EVALUATION_ROLES,
            notice="Workstation mode: this computer only, no accounts or audit trail — not for customer data.",
            mode="workstation",
        )

    @api.get("/projects", response_model=ProjectPage)
    def list_projects(t: Tenant) -> ProjectPage:
        return ProjectPage(items=store.all(), next_cursor=None)

    @api.post("/projects", status_code=201, response_model=Project)
    def create_project(body: ProjectCreate, t: Tenant) -> Project:
        return store.add(body)

    @api.get("/projects/{project_id}", response_model=Project)
    def get_project(project_id: uuid.UUID, t: Tenant) -> Project:
        return store.get(project_id)

    @api.get("/garment-drafts", response_model=GarmentDraftsOut)
    def garment_drafts(t: Tenant) -> GarmentDraftsOut:
        return drafts_out(catalogue)

    @api.post("/assistant/suggest", response_model=SuggestResponse)
    def suggest(body: SuggestRequest, t: Tenant) -> SuggestResponse:
        return run_suggest(pattern_index, body)

    @api.get("/size-charts", response_model=list[SizeChartOut])
    def list_size_charts(t: Tenant) -> list[SizeChartOut]:
        return size_charts_out(size_charts)

    @api.get("/garment-drafts/{draft_id}/sizes/{chart}", response_model=GradedSizesOut)
    def graded_sizes(draft_id: str, chart: str, t: Tenant) -> GradedSizesOut:
        sc = size_charts.get(chart)
        if sc is None:
            raise ApiError(404, "not_found", "Size chart not found.")
        for d in catalogue:
            if d.draft_id == draft_id:
                return graded_sizes_out(d, sc)
        raise ApiError(404, "not_found", "Garment draft not found.")

    @api.post("/projects/{project_id}/patterns/export-dxf", response_model=DxfExportResponse)
    def export_dxf(project_id: uuid.UUID, body: DraftPatternRequest, t: Tenant) -> DxfExportResponse:
        store.get(project_id)
        return run_dxf_export(cfg.kernel_cli, cfg.kernel_timeout_s, catalogue, body)

    @api.post("/projects/{project_id}/patterns/draft-graded", response_model=GradedDraftResponse)
    def draft_graded(project_id: uuid.UUID, body: GradedDraftRequest, t: Tenant) -> GradedDraftResponse:
        store.get(project_id)
        sc = size_charts.get(body.chart)
        if sc is None:
            raise ApiError(404, "not_found", "Size chart not found.")
        return run_graded_draft(cfg.kernel_cli, cfg.kernel_timeout_s, catalogue, body.draft_id, sc)

    @api.post("/projects/{project_id}/assistant/garment-intake", response_model=GarmentIntakeResponse)
    def garment_intake(project_id: uuid.UUID, body: GarmentIntakeRequest, t: Tenant) -> GarmentIntakeResponse:
        store.get(project_id)
        resp, _, _ = run_intake(gateway, t, body, catalogue)
        return resp

    @api.get("/projects/{project_id}/measurements", response_model=MeasurementProfile)
    def get_measurements(project_id: uuid.UUID, t: Tenant) -> MeasurementProfile:
        store.get(project_id)
        return store.measurements(project_id)

    @api.put("/projects/{project_id}/measurements", response_model=MeasurementProfile)
    def put_measurements(project_id: uuid.UUID, body: MeasurementProfileIn, t: Tenant) -> MeasurementProfile:
        store.get(project_id)
        return store.save_measurements(project_id, body.measurements_mm)

    @api.post("/projects/{project_id}/patterns/draft", response_model=DraftPatternResponse)
    def draft_pattern(project_id: uuid.UUID, body: DraftPatternRequest, t: Tenant) -> DraftPatternResponse:
        store.get(project_id)
        resp, _ = run_draft(cfg.kernel_cli, cfg.kernel_timeout_s, catalogue, body)
        return resp

    @api.post("/projects/{project_id}/assistant/pattern-edit", response_model=PatternEditResponse)
    def pattern_edit(project_id: uuid.UUID, body: PatternEditRequest, t: Tenant) -> PatternEditResponse:
        store.get(project_id)
        resp, _, _ = run_pattern_edit(gateway, t, body, catalogue)
        return resp

    @api.api_route("/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def not_in_workstation(rest: str) -> Response:
        raise ApiError(404, "not_available", "Not available in workstation mode (needs the Atelier install).")

    app.include_router(api)

    if cfg.web_dir:
        web = pathlib.Path(cfg.web_dir).resolve()
        index = web / "index.html"
        if not index.is_file():
            raise SystemExit(f"web UI not found: {index}")

        @app.get("/{path:path}", include_in_schema=False)
        def web_ui(path: str) -> Response:
            if path and not re.fullmatch(r"[A-Za-z0-9._/-]{1,300}", path):
                return FileResponse(index)
            f = (web / path).resolve()
            if path and f.is_file() and f.is_relative_to(web):
                return FileResponse(f)
            return FileResponse(index, headers={"Cache-Control": "no-store"})

    return app


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="pattern_api.workstation", description=__doc__.split("\n\n")[0])
    ap.add_argument("--kernel", required=True, help="path to the pattern-kernel executable")
    ap.add_argument("--drafts", required=True, help="garment drafts catalogue (fixtures/drafts)")
    ap.add_argument("--web", help="built web UI (apps/web/dist)")
    ap.add_argument("--data", required=True, help="folder for this workstation's project list")
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--open", action="store_true", help="open the browser when ready")
    a = ap.parse_args(argv)
    if not pathlib.Path(a.kernel).is_file():
        ap.error(f"pattern kernel not found: {a.kernel}")
    import uvicorn

    app = create_app(WorkstationConfig(kernel_cli=a.kernel, drafts_dir=a.drafts, web_dir=a.web, data_dir=a.data))
    url = f"http://127.0.0.1:{a.port}/"
    print(f"Pattern CAD workstation: {url}  (this computer only; internal prototype drafts, not for production)")
    if a.open:
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    uvicorn.run(app, host="127.0.0.1", port=a.port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
