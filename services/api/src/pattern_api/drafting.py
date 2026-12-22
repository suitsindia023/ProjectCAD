"""Prompt-to-pattern core, independent of storage and identity (SPIKE-003/005).

Used by the control-plane routes (``routers/garments.py``: tenancy, RLS, audit)
and by the single-person workstation server (``workstation.py``: no database).
Both therefore read descriptions and draft patterns identically.

Body measurements are sensitive: nothing here logs request bodies or values.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import pathlib
import re
import subprocess
import tempfile
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Literal

from pattern_ai.compose import resolve
from pattern_ai.garment_intake import (
    IMAGE_TYPES,
    MAX_IMAGE_BYTES,
    GarmentDraft,
    ImageInput,
    describe_from_golden,
    intake_garment_request,
    load_catalogue,
)
from pattern_ai.gateway import Gateway, TenantAiPolicy
from pattern_ai.mock_handlers import HANDLERS
from pattern_ai.pattern_edit import MAX_TEXT_CHARS as MAX_EDIT_TEXT_CHARS
from pattern_ai.pattern_edit import propose_pattern_edits
from pattern_ai.pattern_index import PatternIndex
from pattern_ai.providers import MockProvider
from pattern_ai.sizing import SizeChart, grade_all
from pydantic import BaseModel, Field, field_validator

from .errors import ApiError

MAX_TEXT_CHARS = 8000
POLICY = TenantAiPolicy(ai_enabled=True, allowed_providers=frozenset({"mock"}))


def mock_gateway() -> Gateway:
    """The deterministic assistant (no external provider in this phase, R-0016)."""
    return Gateway([MockProvider(handlers=dict(HANDLERS))])


# ---------------------------------------------------------------- catalogue


def _kernel_describe(kernel_cli: str, timeout_s: float) -> Callable[[pathlib.Path], dict[str, Any]]:
    def describe(path: pathlib.Path) -> dict[str, Any]:
        proc = subprocess.run(  # noqa: S603 - fixed binary, argument list, no shell
            [kernel_cli, "draft-describe", str(path)],
            capture_output=True,
            timeout=timeout_s,
            check=False,
        )
        if proc.returncode != 0:
            raise ValueError(f"kernel could not describe {path.name}")
        doc: dict[str, Any] = json.loads(proc.stdout)
        return doc

    return describe


def build_catalogue(drafts_dir: str, kernel_cli: str, kernel_timeout_s: float) -> list[GarmentDraft]:
    if not drafts_dir:
        raise ApiError(503, "drafts_unavailable", "No garment drafts are configured for this deployment.")
    describe = (
        _kernel_describe(kernel_cli, kernel_timeout_s)
        if kernel_cli and pathlib.Path(kernel_cli).is_file()
        else describe_from_golden
    )
    return load_catalogue(pathlib.Path(drafts_dir), describe)


class FieldOut(BaseModel):
    code: str
    label: str
    help: str
    range_mm: list[float] | None = None


class PointLabelOut(BaseModel):
    point: str
    label: str
    out: Literal["left", "right", "up", "down"]


class GarmentDraftOut(BaseModel):
    draft_id: str
    draft_version: int
    garment_family: str
    display_name: str
    description: str
    status: str
    rights_status: str
    source: str
    pieces: list[str]
    measurements: list[FieldOut]
    parameters: list[FieldOut]
    # Points people can name in the editor and chat (empty when the manifest labels none).
    points: list[PointLabelOut] = []
    length_measurement: str | None = None
    # The book example inputs (examples only, never a person's values).
    example: dict[str, dict[str, float]] = {}
    # Mixed garments (SPIKE-013): what it was made from and the joins to check.
    mixed_from: list[str] = []
    checks: list[str] = []


class GarmentDraftsOut(BaseModel):
    drafts: list[GarmentDraftOut]


def drafts_out(catalogue: list[GarmentDraft]) -> GarmentDraftsOut:
    return GarmentDraftsOut(drafts=[GarmentDraftOut(**g.public()) for g in catalogue])


# ---------------------------------------------------------------- intake


class ImageIn(BaseModel):
    media_type: Literal["image/jpeg", "image/png", "image/webp"]
    data_base64: str = Field(max_length=(MAX_IMAGE_BYTES * 4) // 3 + 8)


class GarmentIntakeRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)
    image: ImageIn | None = None
    # The garment the person already chose: the assistant then only reads values for it.
    draft_id: str | None = Field(default=None, pattern=r"^[a-z][a-z0-9_]{1,63}$")


class ValueOut(BaseModel):
    code: str
    label: str
    value_mm: float
    original_value: float
    original_unit: Literal["mm", "cm", "in"]
    evidence: str
    status: Literal["unconfirmed"]


class StyleNoteOut(BaseModel):
    note: str
    source: Literal["text", "image"]


class ImageStatusOut(BaseModel):
    received: bool
    analysed: bool
    note: str | None = None


class GarmentIntakeResponse(BaseModel):
    status: Literal["rejected", "needs_garment", "needs_information", "ready_to_confirm"]
    draft: GarmentDraftOut | None
    measurements: list[ValueOut]
    parameters: list[ValueOut]
    missing_measurements: list[FieldOut]
    missing_parameters: list[FieldOut]
    style_notes: list[StyleNoteOut]
    questions: list[str]
    issues: list[str]
    image: ImageStatusOut
    provider: str | None
    template: str | None


class SuggestRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)
    k: int = Field(default=5, ge=1, le=20)
    # Limit to one garment family when the type is already known.
    family: str | None = Field(default=None, pattern=r"^[a-z][a-z_]{1,31}$")


class SuggestionOut(BaseModel):
    draft_id: str
    display_name: str
    garment_family: str
    score: float
    matched_terms: list[str]


class SuggestResponse(BaseModel):
    items: list[SuggestionOut]


def build_pattern_index(catalogue: list[GarmentDraft]) -> PatternIndex:
    """Build the semantic picker's index once from the loaded catalogue."""
    return PatternIndex.build(catalogue)


class SizeChartOut(BaseModel):
    name: str
    display_name: str
    sizes: list[str]
    base_size: str
    status: str
    note: str


class GradedSizeOut(BaseModel):
    size: str
    measurements_mm: dict[str, float]
    graded_codes: list[str]
    ungraded_codes: list[str]


class GradedSizesOut(BaseModel):
    draft_id: str
    chart: SizeChartOut
    base_size: str
    sizes: list[GradedSizeOut]


def size_charts_out(charts: dict[str, SizeChart]) -> list[SizeChartOut]:
    return [
        SizeChartOut(
            name=c.name,
            display_name=c.display_name,
            sizes=list(c.sizes),
            base_size=c.base_size,
            status=c.status,
            note=c.note,
        )
        for c in charts.values()
    ]


class GradedDraftItem(BaseModel):
    size: str
    ok: bool
    error: str | None = None
    result: DraftPatternResponse | None = None


class GradedDraftResponse(BaseModel):
    draft_id: str
    chart: SizeChartOut
    base_size: str
    items: list[GradedDraftItem]


class DxfExportResponse(BaseModel):
    draft_id: str
    filename: str
    size_bytes: int
    data_base64: str
    media_type: Literal["application/dxf"] = "application/dxf"


def run_dxf_export(
    kernel_cli: str, kernel_timeout_s: float, catalogue: list[GarmentDraft], body: DraftPatternRequest
) -> DxfExportResponse:
    """Draft the pattern, then export it to AAMA/ASTM-style DXF for other CAD tools.

    Reuses the exact draft inputs (measurements, edits, overrides), so the DXF is
    the same pattern the editor shows. The kernel's ``dxf-export`` reads the
    ``.pattx`` package and writes the DXF.
    """
    resp, g = run_draft(kernel_cli, kernel_timeout_s, catalogue, body)
    pattx = base64.b64decode(resp.package.data_base64)
    with tempfile.TemporaryDirectory(prefix="pcad-dxf-") as tmp:
        t = pathlib.Path(tmp)
        (t / "in.pattx").write_bytes(pattx)
        try:
            proc = subprocess.run(  # noqa: S603 - fixed binary, argument list, no shell
                [kernel_cli, "dxf-export", str(t / "in.pattx"), "--out", str(t / "out.dxf")],
                capture_output=True,
                timeout=kernel_timeout_s,
                check=False,
            )
        except subprocess.TimeoutExpired as e:
            raise ApiError(504, "kernel_timeout", "The pattern kernel did not finish in time.") from e
        if proc.returncode != 0:
            raise ApiError(422, "dxf_failed", "Could not export this pattern to DXF.")
        dxf = (t / "out.dxf").read_bytes()
    return DxfExportResponse(
        draft_id=g.draft_id,
        filename=f"{g.draft_id}.dxf",
        size_bytes=len(dxf),
        data_base64=base64.b64encode(dxf).decode(),
    )


def run_graded_draft(
    kernel_cli: str, kernel_timeout_s: float, catalogue: list[GarmentDraft], draft_id: str, chart: SizeChart
) -> GradedDraftResponse:
    """Draft a garment at every size of a chart, from its book-example inputs.

    Each size is a full, deterministic draft from the chart's measurements (sample
    data, not an AI guess), so every item is a real, downloadable pattern. One
    size failing does not stop the others; its error is reported in place.
    """
    g = find_draft(catalogue, draft_id)
    base_m = {k: float(v) for k, v in g.example.get("measurements_mm", {}).items()}
    base_p = {k: float(v) for k, v in g.example.get("params_mm", {}).items()}
    if not base_m:
        raise ApiError(422, "no_base", "This garment has no example measurements to grade from.")
    items: list[GradedDraftItem] = []
    for gs in grade_all(base_m, chart):
        req = DraftPatternRequest(
            draft_id=draft_id, measurements_mm=dict(gs.measurements_mm), params_mm=base_p, confirmed=True
        )
        try:
            resp, _ = run_draft(kernel_cli, kernel_timeout_s, catalogue, req)
            items.append(GradedDraftItem(size=gs.size, ok=True, result=resp))
        except ApiError as e:
            items.append(GradedDraftItem(size=gs.size, ok=False, error=e.message))
    return GradedDraftResponse(
        draft_id=draft_id,
        chart=size_charts_out({chart.name: chart})[0],
        base_size=chart.base_size,
        items=items,
    )


def graded_sizes_out(draft: GarmentDraft, chart: SizeChart) -> GradedSizesOut:
    """Grade one garment across a chart's sizes, from its book-example measurements."""
    base = {k: float(v) for k, v in draft.example.get("measurements_mm", {}).items()}
    if not base:
        raise ApiError(422, "no_base", "This garment has no example measurements to grade from.")
    graded = grade_all(base, chart)
    return GradedSizesOut(
        draft_id=draft.draft_id,
        chart=size_charts_out({chart.name: chart})[0],
        base_size=chart.base_size,
        sizes=[
            GradedSizeOut(
                size=g.size,
                measurements_mm=dict(g.measurements_mm),
                graded_codes=list(g.graded_codes),
                ungraded_codes=list(g.ungraded_codes),
            )
            for g in graded
        ],
    )


def run_suggest(index: PatternIndex, body: SuggestRequest) -> SuggestResponse:
    """Rank the library by how near each garment is to the free-text request.

    Retrieval only: it proposes garments to pick from; the structured checks in
    ``run_intake`` and the kernel still gate what is actually drafted.
    """
    hits = index.search(body.text, k=body.k, family=body.family, min_score=0.0)
    return SuggestResponse(
        items=[
            SuggestionOut(
                draft_id=s.draft_id,
                display_name=s.display_name,
                garment_family=s.garment_family,
                score=s.score,
                matched_terms=list(s.matched_terms),
            )
            for s in hits
        ]
    )


def run_intake(
    gateway: Gateway, tenant_id: uuid.UUID, body: GarmentIntakeRequest, catalogue: list[GarmentDraft]
) -> tuple[GarmentIntakeResponse, Any, str]:
    """Read a description: returns the response, the AI call record (for audit) and the status."""
    image = None
    if body.image is not None:
        try:
            raw = base64.b64decode(body.image.data_base64, validate=True)
        except (binascii.Error, ValueError) as e:
            raise ApiError(422, "invalid_image", "The image is not valid base64.") from e
        if body.image.media_type not in IMAGE_TYPES or len(raw) > MAX_IMAGE_BYTES:
            raise ApiError(422, "invalid_image", "Images must be JPEG, PNG or WebP up to 5 MB.")
        image = ImageInput(body.image.media_type, body.image.data_base64, len(raw))
    if body.draft_id is not None:
        catalogue = [g for g in catalogue if g.draft_id == body.draft_id]
        if not catalogue:
            raise ApiError(422, "unknown_draft", "That garment draft is not installed.")
    out = intake_garment_request(
        gateway, tenant_id=tenant_id, policy=POLICY, text=body.text, catalogue=catalogue, image=image
    )
    rec = out.record
    ok = next((a for a in reversed(rec.attempts) if a.outcome == "ok"), None) if rec else None
    resp = GarmentIntakeResponse(
        status=out.status,  # type: ignore[arg-type]
        draft=GarmentDraftOut(**out.draft.public()) if out.draft else None,
        measurements=[ValueOut(**m) for m in out.measurements],
        parameters=[ValueOut(**p) for p in out.parameters],
        missing_measurements=[FieldOut(**m) for m in out.missing_measurements],
        missing_parameters=[FieldOut(**p) for p in out.missing_parameters],
        style_notes=[StyleNoteOut.model_validate(n) for n in out.style_notes],
        questions=out.questions,
        issues=out.issues,
        image=ImageStatusOut(**out.image),
        provider=f"{ok.provider}/{ok.model}" if ok else None,
        template=rec.template if rec else None,
    )
    return resp, rec, out.status


# ---------------------------------------------------------------- drafting


MAX_POINT_EDITS = 200


class PointEditIn(BaseModel):
    """A manual adjustment from the pattern editor: move a named draft point (SPIKE-006)."""

    point: str = Field(pattern=r"^[A-Za-z][A-Za-z0-9_]{0,63}$")
    dx_mm: float = Field(ge=-2000, le=2000)
    dy_mm: float = Field(ge=-2000, le=2000)


# A catalogue draft ID, a mix key composed from catalogue drafts (SPIKE-013), or a
# design key built from drafting blocks (SPIKE-024).
DRAFT_REF = r"^([a-z][a-z0-9_]{0,63}|mix:[a-z0-9_;=,]{1,300}|build:[a-z0-9_;=,]{1,300})$"


def find_draft(catalogue: list[GarmentDraft], draft_id: str) -> GarmentDraft:
    g = resolve(draft_id, catalogue)
    if g is None:
        raise ApiError(404, "draft_not_found", "No such garment draft is installed or can be mixed.")
    return g


class DraftPatternRequest(BaseModel):
    draft_id: str = Field(pattern=DRAFT_REF)
    measurements_mm: dict[str, float]
    params_mm: dict[str, float] = Field(default_factory=dict)
    # Recorded manual adjustments, replayed by the kernel in draft order.
    point_edits: list[PointEditIn] = Field(default_factory=list, max_length=MAX_POINT_EDITS)
    # Overrides of named length constants (e.g. a seam allowance), in mm. The
    # kernel ignores an override that names no length constant, so it is safe.
    scalar_overrides: dict[str, float] = Field(default_factory=dict)

    @field_validator("scalar_overrides")
    @classmethod
    def _check_overrides(cls, v: dict[str, float]) -> dict[str, float]:
        if len(v) > 100:
            raise ValueError("too many overrides")
        for name, mm in v.items():
            if not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", name):
                raise ValueError(f"invalid constant name {name!r}")
            if not (0.0 <= mm <= 100_000):
                raise ValueError(f"override {name} out of range")
        return v

    # The person confirms every value before the kernel drafts (no AI value is used unconfirmed).
    confirmed: Literal[True]


class PackageOut(BaseModel):
    sha256: str
    size_bytes: int
    data_base64: str
    media_type: Literal["application/vnd.pattern-cad.pattx+zip"] = "application/vnd.pattern-cad.pattx+zip"


class DraftPatternResponse(BaseModel):
    draft_id: str
    draft_version: int
    status: str
    report: dict[str, Any]
    svg: str
    package: PackageOut
    # Model-space display list (named anchors) for the pattern editor.
    display: dict[str, Any] | None = None
    # Mixed garments: how the borrowed parts fit the base, from the kernel's measures.
    fit_notes: list[str] = []


def _base(code: str) -> bool:
    return not (code[:1] in "xg" and code[1:2].isdigit() and code[2:3] == "_")


def fit_notes(g: GarmentDraft, report: dict[str, Any]) -> list[str]:
    """Compare a swapped-in sleeve/collar with the base body it joins (SPIKE-013)."""
    if not g.mixed_from:
        return []
    m = {x["code"]: float(x["length_mm"]) / 10 for x in report.get("measures", [])}
    notes: list[str] = []
    head = next((v for k, v in m.items() if not _base(k) and k.startswith("x") and k.endswith("sleeve_head")), None)
    arm = [v for k, v in m.items() if _base(k) and "armhole" in k]
    if head is not None and arm:
        ease = head - sum(arm)
        verdict = (
            "within the 2.5 to 4 cm the book asks for"
            if 2.5 <= ease <= 4
            else "outside the 2.5 to 4 cm the book asks for — the pattern maker must adjust the sleeve or armhole"
        )
        notes.append(f"Sleeve head {head:.1f} cm against armhole {sum(arm):.1f} cm: {ease:+.1f} cm, {verdict}.")
    edge = next((v for k, v in m.items() if k.startswith("x") and k.endswith("collar_neck_edge")), None)
    neck = [v for k, v in m.items() if _base(k) and "neck" in k and "collar" not in k]
    if edge is not None and neck:
        d = edge - sum(neck)
        notes.append(
            f"Collar neck edge {edge:.1f} cm against half the neckline {sum(neck):.1f} cm: {d:+.1f} cm "
            "(check before cutting)."
        )
    return notes


def _check_inputs(g: GarmentDraft, body: DraftPatternRequest) -> None:
    want_m = {m.code for m in g.measurements}
    want_p = {p.code for p in g.parameters}
    if set(body.measurements_mm) != want_m:
        missing = sorted(want_m - set(body.measurements_mm))
        extra = sorted(set(body.measurements_mm) - want_m)
        raise ApiError(
            422,
            "inputs_mismatch",
            f"Measurements must be exactly {sorted(want_m)}; missing {missing}, unexpected {extra}.",
        )
    if set(body.params_mm) != want_p:
        raise ApiError(422, "inputs_mismatch", f"Parameters must be exactly {sorted(want_p)}.")
    for code, v in body.measurements_mm.items():
        if not (0 < v < 100_000):
            raise ApiError(422, "invalid_value", f"Measurement '{code}' must be a positive number of mm.")
    for p in g.parameters:
        v = body.params_mm[p.code]
        if p.range_mm is not None and not (p.range_mm[0] <= v <= p.range_mm[1]):
            raise ApiError(422, "out_of_range", f"Parameter '{p.code}' is outside the draft's range.")


def run_draft(
    kernel_cli: str, kernel_timeout_s: float, catalogue: list[GarmentDraft], body: DraftPatternRequest
) -> tuple[DraftPatternResponse, GarmentDraft]:
    """Confirmed inputs → ``pattern-kernel draft`` → package, report and SVG."""
    g = find_draft(catalogue, body.draft_id)
    _check_inputs(g, body)
    if not kernel_cli or not pathlib.Path(kernel_cli).is_file():
        raise ApiError(503, "kernel_unavailable", "The pattern kernel is not configured for this deployment.")
    with tempfile.TemporaryDirectory(prefix="pcad-draft-") as tmp:
        t = pathlib.Path(tmp)
        draft_file = g.draft_path
        if g.draft_text is not None:  # a mixed garment: the composed draft text
            draft_file = t / "composed.draft"
            draft_file.write_text(g.draft_text, encoding="utf-8")
        (t / "inputs.json").write_text(
            json.dumps(
                {
                    "schema_version": "pattern-draft-inputs/0.1",
                    "measurements_mm": body.measurements_mm,
                    "params_mm": body.params_mm,
                    **({"point_edits": [e.model_dump() for e in body.point_edits]} if body.point_edits else {}),
                    **({"scalar_overrides": body.scalar_overrides} if body.scalar_overrides else {}),
                }
            ),
            encoding="utf-8",
        )
        created = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        try:
            proc = subprocess.run(  # noqa: S603 - fixed binary, argument list, no shell
                [
                    kernel_cli,
                    "draft",
                    str(draft_file),
                    str(t / "inputs.json"),
                    "--out",
                    str(t / "out.pattx"),
                    "--report",
                    str(t / "report.json"),
                    "--svg",
                    str(t / "preview.svg"),
                    "--display",
                    str(t / "display.json"),
                    "--created-at",
                    created,
                ],
                capture_output=True,
                timeout=kernel_timeout_s,
                check=False,
            )
        except subprocess.TimeoutExpired as e:
            raise ApiError(504, "kernel_timeout", "The pattern kernel did not finish in time.") from e
        if proc.returncode != 0:
            try:
                msg = str(json.loads(proc.stdout).get("error", "drafting failed"))
            except (json.JSONDecodeError, AttributeError):
                msg = "drafting failed"
            raise ApiError(422, "draft_failed", msg[:500])
        pattx = (t / "out.pattx").read_bytes()
        report = json.loads((t / "report.json").read_text(encoding="utf-8"))
        svg = (t / "preview.svg").read_text(encoding="utf-8")
        display = json.loads((t / "display.json").read_text(encoding="utf-8"))
    digest = hashlib.sha256(pattx).hexdigest()
    resp = DraftPatternResponse(
        draft_id=g.draft_id,
        draft_version=g.draft_version,
        status=g.status,
        report=report,
        svg=svg,
        package=PackageOut(sha256=digest, size_bytes=len(pattx), data_base64=base64.b64encode(pattx).decode()),
        display=display,
        fit_notes=fit_notes(g, report),
    )
    return resp, g


# ---------------------------------------------------------------- chat edits (SPIKE-006)


class PatternEditRequest(BaseModel):
    draft_id: str = Field(pattern=DRAFT_REF)
    text: str = Field(min_length=1, max_length=MAX_EDIT_TEXT_CHARS)
    # The values currently in the editor (for "increase X by 2 cm"); never stored.
    current_mm: dict[str, float] = Field(default_factory=dict, max_length=64)


class EditProposalOut(BaseModel):
    kind: Literal["move_point", "set_value", "undo"]
    summary: str
    evidence: str
    point: str | None = None
    label: str | None = None
    dx_mm: float | None = None
    dy_mm: float | None = None
    code: str | None = None
    value_mm: float | None = None


class PatternEditResponse(BaseModel):
    status: Literal["proposed", "needs_information", "rejected"]
    proposals: list[EditProposalOut]
    questions: list[str]
    issues: list[str]
    provider: str | None


def run_pattern_edit(
    gateway: Gateway, tenant_id: uuid.UUID, body: PatternEditRequest, catalogue: list[GarmentDraft]
) -> tuple[PatternEditResponse, Any, str]:
    g = find_draft(catalogue, body.draft_id)
    out = propose_pattern_edits(
        gateway, tenant_id=tenant_id, policy=POLICY, text=body.text, draft=g, current_mm=dict(body.current_mm)
    )
    rec = out.record
    ok = next((a for a in reversed(rec.attempts) if a.outcome == "ok"), None) if rec else None
    resp = PatternEditResponse(
        status=out.status,  # type: ignore[arg-type]
        proposals=[EditProposalOut(**p) for p in out.proposals],
        questions=out.questions,
        issues=out.issues,
        provider=f"{ok.provider}/{ok.model}" if ok else None,
    )
    return resp, rec, out.status
