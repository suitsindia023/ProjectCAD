/**
 * Pattern editor (SPIKE-006): adjust a drafted pattern by hand or by chat.
 *
 * Every change is recorded, never drawn freehand: a point move becomes a
 * `point_edits` entry and a value change becomes new inputs, and the kernel
 * re-drafts the whole pattern from the draft + inputs + edits. So the result is
 * always a valid, reproducible pattern with the same checks as the first draft,
 * and the list of edits is exactly what a pattern maker reviews.
 *
 * The browser computes no geometry: it only lays the kernel's display list out
 * for viewing and turns a drag into a (dx, dy) in the draft's axes.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { DisplayList, DisplayPiece, DisplaySegment } from "../cad/displayList.ts";
import { distanceMm, mmToCm, seamMatch, segmentLengthMm } from "../cad/measure.ts";
import { collectDarts, matchNotches } from "../cad/darts.ts";
import { packMarker, type Marker, type PieceShape } from "../cad/marker.ts";
import { Notice } from "./Notice.tsx";
import type {
  DraftPatternRequest,
  DraftPatternResult,
  EditProposal,
  GarmentDraft,
  GarmentField,
  PointEdit,
  PointLabel,
  WorkflowServices,
} from "./types.ts";

const GAP_MM = 80;
const MARGIN_MM = 30;
const SNAP_MM = 1;

type Values = Readonly<Record<string, number>>;
interface Snapshot {
  readonly values: Values;
  readonly edits: readonly PointEdit[];
  readonly overrides: Readonly<Record<string, number>>;
  readonly result: DraftPatternResult;
}
interface ChatLine {
  readonly from: "you" | "assistant";
  readonly text: string;
  readonly proposals?: readonly EditProposal[];
  readonly applied?: boolean;
}

const cm = (mm: number) => `${Math.round(mm) / 10}`;
const round = (v: number) => Math.round(v * 1000) / 1000;

/** Combine a move into the recorded edits (one entry per point; zero moves are dropped). */
export function addMove(edits: readonly PointEdit[], point: string, dx: number, dy: number): PointEdit[] {
  const prev = edits.find((e) => e.point === point);
  const next = { point, dx_mm: round((prev?.dx_mm ?? 0) + dx), dy_mm: round((prev?.dy_mm ?? 0) + dy) };
  const rest = edits.filter((e) => e.point !== point);
  return next.dx_mm === 0 && next.dy_mm === 0 ? rest : [...rest, next];
}

/** Side-by-side layout of the pieces (view only; model coordinates are unchanged). */
export function layout(list: DisplayList, order: readonly string[]) {
  const pieces = [...list.pieces].sort((a, b) => {
    const ia = order.indexOf(a.piece_code);
    const ib = order.indexOf(b.piece_code);
    return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
  });
  const placed: { piece: DisplayPiece; dx: number }[] = [];
  let x = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pieces) {
    const [x0, y0, x1, y1] = p.bounds;
    const cut = p.cut_line ?? [];
    const cx0 = Math.min(x0, ...cut.map((q) => q[0]));
    const cx1 = Math.max(x1, ...cut.map((q) => q[0]));
    minY = Math.min(minY, y0, ...cut.map((q) => q[1]));
    maxY = Math.max(maxY, y1, ...cut.map((q) => q[1]));
    placed.push({ piece: p, dx: x - cx0 });
    x += cx1 - cx0 + GAP_MM;
  }
  const width = Math.max(1, x - GAP_MM);
  return { placed, viewBox: `${-MARGIN_MM} ${-maxY - MARGIN_MM} ${width + 2 * MARGIN_MM} ${maxY - minY + 2 * MARGIN_MM}` };
}

const path = (pts: readonly (readonly [number, number])[], dx: number, close = false) =>
  pts.map((p, i) => `${i === 0 ? "M" : "L"}${(p[0] + dx).toFixed(2)} ${(-p[1]).toFixed(2)}`).join(" ") + (close ? " Z" : "");

function download(name: string, mime: string, data: BlobPart) {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function PatternEditor({
  projectId,
  workflow,
  draft,
  request,
  initial,
  onClose,
}: {
  projectId: string;
  workflow: WorkflowServices;
  draft: GarmentDraft;
  request: DraftPatternRequest;
  initial: DraftPatternResult;
  onClose?: () => void;
}) {
  const [current, setCurrent] = useState<Snapshot>({
    values: { ...request.measurements_mm, ...request.params_mm },
    edits: request.point_edits ?? [],
    overrides: request.scalar_overrides ?? {},
    result: initial,
  });
  const [history, setHistory] = useState<readonly Snapshot[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [move, setMove] = useState({ dx: "", dy: "" });
  const [valueText, setValueText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [chat, setChat] = useState<readonly ChatLine[]>([]);
  const [chatText, setChatText] = useState("");
  const [zoom, setZoom] = useState(1);
  const [drag, setDrag] = useState<{ point: string; from: [number, number]; to: [number, number] } | null>(null);
  // Measure tool: pick two points for a straight distance, or a seam for its length.
  const [measuring, setMeasuring] = useState(false);
  const [measurePts, setMeasurePts] = useState<readonly { code: string; xy: [number, number] }[]>([]);
  // One seam shows its length; two seams are "walked" to check they sew together.
  const [measuredSegs, setMeasuredSegs] = useState<readonly { id: string; length: number }[]>([]);
  // Seam allowance: show/hide the cutting line and label each seam's allowance width.
  const [showAllowance, setShowAllowance] = useState(true);
  // Darts & notches: show dart apex/mouth with width×length, and match notches.
  const [showDarts, setShowDarts] = useState(true);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    rootRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, []);

  const labels = useMemo(() => new Map((draft.points ?? []).map((p) => [p.point, p])), [draft]);
  const fields: readonly GarmentField[] = useMemo(() => [...draft.measurements, ...draft.parameters], [draft]);
  const display = current.result.display ?? null;
  const reportPoints = useMemo(() => new Set((current.result.report as { points?: { name: string }[] }).points?.map((p) => p.name) ?? []), [current.result]);
  const view = useMemo(
    () => (display ? layout(display, current.result.report.pieces.map((p) => p.code)) : null),
    [display, current.result],
  );
  const nameOf = (point: string) => labels.get(point)?.label ?? point;

  function toggleMeasure() {
    setMeasuring((on) => {
      if (on) {
        setMeasurePts([]);
        setMeasuredSegs([]);
      }
      return !on;
    });
  }
  function pickMeasureAnchor(code: string, xy: [number, number]) {
    setMeasuredSegs([]);
    setMeasurePts((prev) => (prev.length >= 2 ? [{ code, xy }] : [...prev, { code, xy }]));
  }
  function pickMeasureSeg(seg: DisplaySegment) {
    setMeasurePts([]);
    const next = { id: seg.segment_id, length: segmentLengthMm(seg) };
    // Collect up to two seams to walk them; a third starts over.
    setMeasuredSegs((prev) =>
      prev.length >= 2 ? [next] : prev.some((s) => s.id === next.id) ? prev : [...prev, next],
    );
  }
  const measureDist =
    measurePts.length === 2 ? distanceMm(measurePts[0]!.xy, measurePts[1]!.xy) : null;
  const seamWalk =
    measuredSegs.length === 2 ? seamMatch(measuredSegs[0]!.length, measuredSegs[1]!.length) : null;
  const darting = useMemo(
    () => (display?.pieces ?? []).map((p) => ({ darts: collectDarts(p), notches: matchNotches(p) })),
    [display],
  );
  const allDarts = darting.flatMap((d) => d.darts);
  const allNotches = darting.flatMap((d) => d.notches);
  // The standard seam allowance (the smallest positive one; the hem is wider).
  const standardSaMm = useMemo(() => {
    const widths = (display?.pieces ?? [])
      .flatMap((p) => p.segments)
      .map((s) => s.seam_allowance_mm)
      .filter((w): w is number => w != null && w > 0);
    return widths.length > 0 ? Math.min(...widths) : null;
  }, [display]);
  const overriddenSa = current.overrides["seam_allowance"];
  const [saText, setSaText] = useState("");
  // Marker / lay planning: pack the pieces on a fabric width and estimate usage.
  const [fabricCm, setFabricCm] = useState("112");
  const [marker, setMarker] = useState<Marker | null>(null);

  // A piece's perimeter points in y-down marker axes (same orientation as drawn).
  function perimeterDown(p: DisplayPiece): [number, number][] {
    return p.segments.filter((s) => s.on_perimeter).flatMap((s) => s.points.map(([x, y]) => [x, -y] as [number, number]));
  }
  function layoutMarker() {
    const widthMm = Math.round(Number(fabricCm) * 10);
    if (!(widthMm > 0)) return;
    const shapes: PieceShape[] = (display?.pieces ?? []).map((p) => ({
      id: p.piece_id,
      label: p.piece_code,
      points: perimeterDown(p),
    }));
    setMarker(packMarker(shapes, widthMm, 10));
  }
  const pieceById = new Map((display?.pieces ?? []).map((p) => [p.piece_id, p]));

  /** Re-draft with new values/edits; the change is kept only if the kernel accepts it. */
  async function commit(
    values: Values,
    edits: readonly PointEdit[],
    overrides: Readonly<Record<string, number>> = current.overrides,
  ): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const pick = (fs: readonly GarmentField[]) => Object.fromEntries(fs.map((f) => [f.code, values[f.code] ?? 0]));
      const result = await workflow.draftPattern(projectId, {
        draft_id: draft.draft_id,
        measurements_mm: pick(draft.measurements),
        params_mm: pick(draft.parameters),
        point_edits: edits,
        ...(Object.keys(overrides).length > 0 ? { scalar_overrides: overrides } : {}),
        confirmed: true,
      });
      setHistory((h) => [...h, current].slice(-100));
      setCurrent({ values, edits, overrides, result });
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function undo() {
    const prev = history[history.length - 1];
    if (prev === undefined) return;
    setHistory(history.slice(0, -1));
    setCurrent(prev);
    setError(null);
  }

  const movePoint = (point: string, dx: number, dy: number) => commit(current.values, addMove(current.edits, point, dx, dy));

  async function downloadDxf() {
    setBusy(true);
    setError(null);
    try {
      const pick = (fs: readonly GarmentField[]) =>
        Object.fromEntries(fs.map((f) => [f.code, current.values[f.code] ?? 0]));
      const dxf = await workflow.exportDxf(projectId, {
        draft_id: draft.draft_id,
        measurements_mm: pick(draft.measurements),
        params_mm: pick(draft.parameters),
        point_edits: current.edits,
        ...(Object.keys(current.overrides).length > 0 ? { scalar_overrides: current.overrides } : {}),
        confirmed: true,
      });
      download(dxf.filename, "application/dxf", Uint8Array.from(atob(dxf.data_base64), (c) => c.charCodeAt(0)));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function applyProposals(line: number, proposals: readonly EditProposal[]) {
    let values: Values = current.values;
    let edits: readonly PointEdit[] = current.edits;
    for (const p of proposals) {
      if (p.kind === "undo") {
        undo();
        continue;
      }
      if (p.kind === "move_point" && p.point) edits = addMove(edits, p.point, p.dx_mm ?? 0, p.dy_mm ?? 0);
      if (p.kind === "set_value" && p.code && p.value_mm != null) values = { ...values, [p.code]: p.value_mm };
    }
    const changed = values !== current.values || edits !== current.edits;
    if (!changed || (await commit(values, edits))) {
      setChat((c) => c.map((m, i) => (i === line ? { ...m, applied: true } : m)));
    }
  }

  async function send() {
    const text = chatText.trim();
    if (text === "") return;
    setChatText("");
    setChat((c) => [...c, { from: "you", text }]);
    try {
      const r = await workflow.patternEdit(projectId, { draft_id: draft.draft_id, text, current_mm: current.values });
      const lines = [...r.issues, ...r.questions];
      const say =
        r.proposals.length > 0
          ? `I can do this — check and apply:${lines.length ? " " + lines.join(" ") : ""}`
          : lines.join(" ") || "I could not find an edit in that.";
      setChat((c) => [...c, { from: "assistant", text: say, proposals: r.proposals }]);
    } catch (e) {
      setChat((c) => [...c, { from: "assistant", text: e instanceof Error ? e.message : "The assistant is not available." }]);
    }
  }

  function svgPoint(ev: ReactPointerEvent): [number, number] | null {
    const svg = svgRef.current;
    const m = svg?.getScreenCTM?.();
    if (!svg || !m) return null;
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse());
    return [p.x, p.y];
  }

  const sel: PointLabel | undefined = selected ? labels.get(selected) : undefined;
  const editRows = current.edits;

  return (
    <section ref={rootRef} className="pattern-editor" aria-label="Pattern editor">
      <header className="pe-head">
        <h3>Edit pattern — {draft.display_name}</h3>
        <div className="actions">
          <button
            type="button"
            className={measuring ? "" : "ghost"}
            aria-pressed={measuring}
            onClick={toggleMeasure}
          >
            {measuring ? "Measuring…" : "Measure"}
          </button>
          <button
            type="button"
            className="ghost"
            aria-pressed={showAllowance}
            onClick={() => setShowAllowance((s) => !s)}
          >
            {showAllowance ? "Seam allowance: on" : "Seam allowance: off"}
          </button>
          <button
            type="button"
            className="ghost"
            aria-pressed={showDarts}
            onClick={() => setShowDarts((s) => !s)}
          >
            {showDarts ? "Darts & notches: on" : "Darts & notches: off"}
          </button>
          <button type="button" onClick={undo} disabled={history.length === 0 || busy}>
            Undo
          </button>
          <button
            type="button"
            className="ghost"
            disabled={busy || (editRows.length === 0 && history.length === 0)}
            onClick={() => void commit({ ...request.measurements_mm, ...request.params_mm }, [], {})}
          >
            Reset to the draft
          </button>
          {onClose && (
            <button type="button" className="ghost" onClick={onClose}>
              Close editor
            </button>
          )}
        </div>
      </header>
      <p className="muted">
        Drag a point, type an exact move, change a value or ask in the chat. Every change is recorded and the kernel
        re-drafts the whole pattern, so it stays valid and checkable. {initial.report.notice}
      </p>
      {measuring && (
        <p className="pe-measure" role="status" aria-label="Measurement">
          {measureDist !== null ? (
            <>
              Distance: <strong>{mmToCm(measureDist)} cm</strong> ({Math.round(measureDist)} mm) — between{" "}
              {nameOf(measurePts[0]!.code)} and {nameOf(measurePts[1]!.code)}.
            </>
          ) : seamWalk ? (
            <>
              Seams: <strong>{mmToCm(measuredSegs[0]!.length)}</strong> and{" "}
              <strong>{mmToCm(measuredSegs[1]!.length)} cm</strong> —{" "}
              {seamWalk.matches ? (
                <strong className="ok">they match.</strong>
              ) : (
                <strong className="warn">
                  off by {mmToCm(Math.abs(seamWalk.diffMm))} cm ({Math.abs(Math.round(seamWalk.diffMm))} mm); true one
                  seam.
                </strong>
              )}
            </>
          ) : measuredSegs.length === 1 ? (
            <>
              Seam length: <strong>{mmToCm(measuredSegs[0]!.length)} cm</strong> ({Math.round(measuredSegs[0]!.length)}{" "}
              mm). Click another seam to check they sew together.
            </>
          ) : measurePts.length === 1 ? (
            <>Click a second point for the distance, or a seam for its length.</>
          ) : (
            <>Click two points for a distance, or a seam for its length (then a second seam to walk them).</>
          )}
        </p>
      )}
      {error !== null && <Notice error={error} />}
      <div className="pe-body">
        <div className="pe-canvas">
          {view && (
            <div className="pe-zoom" role="group" aria-label="Zoom">
              <button type="button" className="ghost" onClick={() => setZoom((z) => Math.min(8, z * 1.5))} aria-label="Zoom in">
                +
              </button>
              <button type="button" className="ghost" onClick={() => setZoom((z) => Math.max(1, z / 1.5))} aria-label="Zoom out">
                −
              </button>
              <button type="button" className="ghost" onClick={() => setZoom(1)}>
                Fit
              </button>
            </div>
          )}
          {view ? (
            <svg
              style={{ width: `${zoom * 100}%`, height: `${zoom * 70}vh` }}
              ref={svgRef}
              role="img"
              aria-label="Editable pattern"
              viewBox={view.viewBox}
              onPointerMove={(ev) => {
                if (!drag) return;
                const p = svgPoint(ev);
                if (p) setDrag({ ...drag, to: p });
              }}
              onPointerUp={() => {
                if (!drag) return;
                const dx = Math.round((drag.to[0] - drag.from[0]) / SNAP_MM) * SNAP_MM;
                const dy = -Math.round((drag.to[1] - drag.from[1]) / SNAP_MM) * SNAP_MM;
                setDrag(null);
                if (dx !== 0 || dy !== 0) void movePoint(drag.point, dx, dy);
              }}
              onPointerCancel={() => setDrag(null)}
            >
              {view.placed.map(({ piece, dx }) => (
                <g key={piece.piece_id} className={busy ? "pe-piece busy" : "pe-piece"}>
                  {showAllowance && piece.cut_line && <path className="pe-cut" d={path(piece.cut_line, dx, true)} />}
                  {piece.segments.map((s) => (
                    <path
                      key={s.segment_id}
                      className={`pe-seg ${s.role}${piece.cut_line && s.on_perimeter ? " sew" : ""}${
                        measuring ? " measurable" : ""
                      }${measuredSegs.some((m) => m.id === s.segment_id) ? " measured" : ""}`}
                      d={path(s.points, dx)}
                      {...(measuring
                        ? {
                            role: "button",
                            "aria-label": `Seam ${s.segment_id}`,
                            onClick: () => pickMeasureSeg(s),
                          }
                        : {})}
                    />
                  ))}
                  {showAllowance &&
                    piece.segments
                      .filter((s) => s.on_perimeter && s.seam_allowance_mm != null)
                      .map((s) => {
                        const mid = s.points[Math.floor(s.points.length / 2)];
                        if (!mid) return null;
                        return (
                          <text
                            key={`sa-${s.segment_id}`}
                            className="pe-sa-label"
                            x={mid[0] + dx}
                            y={-mid[1]}
                            fontSize={16 / Math.sqrt(zoom)}
                            aria-label={`Seam allowance ${mmToCm(s.seam_allowance_mm as number)} cm`}
                          >
                            {mmToCm(s.seam_allowance_mm as number)}
                          </text>
                        );
                      })}
                  <path className="pe-grain" d={path(piece.grain, dx)} />
                  {showDarts &&
                    collectDarts(piece).map((d, i) =>
                      d.a && d.b ? (
                        <g key={`dart-${d.id}`} className="pe-dart">
                          {/* The dart's two legs to the apex, and the mouth across the seam. */}
                          <path
                            d={`M${d.a[0] + dx} ${-d.a[1]} L${d.apex[0] + dx} ${-d.apex[1]} L${d.b[0] + dx} ${-d.b[1]}`}
                          />
                          <path className="mouth" d={`M${d.a[0] + dx} ${-d.a[1]} L${d.b[0] + dx} ${-d.b[1]}`} />
                          <text
                            x={d.apex[0] + dx + 6}
                            y={-d.apex[1]}
                            fontSize={16 / Math.sqrt(zoom)}
                            aria-label={`Dart D${i + 1}: ${mmToCm(d.widthMm ?? 0)} by ${mmToCm(d.depthMm ?? 0)} cm`}
                          >
                            D{i + 1}
                          </text>
                        </g>
                      ) : null,
                    )}
                  {showDarts &&
                    piece.features
                      .filter((f) => f.kind === "notch")
                      .map((f) => (
                        <rect
                          key={f.feature_id}
                          className="pe-notch-mark"
                          x={f.at[0] + dx - 2.5}
                          y={-f.at[1] - 2.5}
                          width={5}
                          height={5}
                          aria-label={`Notch ${f.semantic_code}`}
                        />
                      ))}
                  <text className="pe-name" x={piece.bounds[0] + dx} y={-piece.bounds[1] + 20}>
                    {piece.name}
                  </text>
                  {piece.anchors
                    .filter((a) => a.semantic_code && (reportPoints.size === 0 || reportPoints.has(a.semantic_code)))
                    .map((a) => {
                      const code = a.semantic_code as string;
                      const isDrag = drag?.point === code;
                      const x = a.at[0] + dx + (isDrag ? drag.to[0] - drag.from[0] : 0);
                      const y = -a.at[1] + (isDrag ? drag.to[1] - drag.from[1] : 0);
                      const lab = labels.get(code);
                      return (
                        <g key={a.anchor_id}>
                          <circle
                            className={`pe-handle${selected === code ? " selected" : ""}${lab ? " named" : ""}${
                              measuring && measurePts.some((m) => m.code === code) ? " measuring" : ""
                            }`}
                            cx={x}
                            cy={y}
                            r={(selected === code ? 9 : 7) / Math.sqrt(zoom)}
                            role="button"
                            aria-label={`Point ${nameOf(code)}`}
                            tabIndex={0}
                            onClick={() => (measuring ? pickMeasureAnchor(code, [x, y]) : setSelected(code))}
                            onKeyDown={(e) =>
                              (e.key === "Enter" || e.key === " ") &&
                              (measuring ? pickMeasureAnchor(code, [x, y]) : setSelected(code))
                            }
                            onPointerDown={(ev) => {
                              if (measuring) return; // measure picks on click; no drag
                              setSelected(code);
                              // Keep receiving the drag outside the drawing (released on pointer up).
                              (ev.currentTarget as Element).setPointerCapture?.(ev.pointerId);
                              const p = svgPoint(ev);
                              if (p) setDrag({ point: code, from: p, to: p });
                            }}
                          >
                            <title>{nameOf(code)}</title>
                          </circle>
                          {lab && (
                            <text className="pe-label" x={x + 10} y={y - 10} fontSize={20 / Math.sqrt(zoom)}>
                              {lab.label}
                            </text>
                          )}
                        </g>
                      );
                    })}
                </g>
              ))}
              {measurePts.length === 2 && (
                <g className="pe-measure-line" aria-hidden="true">
                  <line
                    x1={measurePts[0]!.xy[0]}
                    y1={measurePts[0]!.xy[1]}
                    x2={measurePts[1]!.xy[0]}
                    y2={measurePts[1]!.xy[1]}
                  />
                  <text
                    x={(measurePts[0]!.xy[0] + measurePts[1]!.xy[0]) / 2}
                    y={(measurePts[0]!.xy[1] + measurePts[1]!.xy[1]) / 2 - 8}
                    fontSize={22 / Math.sqrt(zoom)}
                  >
                    {mmToCm(measureDist ?? 0)} cm
                  </text>
                </g>
              )}
            </svg>
          ) : (
            <p className="muted">This result has no editable geometry (recorded demo output).</p>
          )}
        </div>

        <aside className="pe-side">
          {standardSaMm != null && (
            <section aria-label="Seam allowance">
              <h4>Seam allowance</h4>
              <p className="muted">
                Standard seams: <strong>{mmToCm(overriddenSa ?? standardSaMm)} cm</strong>
                {overriddenSa != null ? " (changed)" : ""}. The hem and belt keep their own.
              </p>
              <div className="pe-sa-edit">
                <label>
                  Set to (cm){" "}
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    value={saText}
                    disabled={busy}
                    onChange={(e) => setSaText(e.target.value)}
                    aria-label="Seam allowance (cm)"
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || !(Number(saText) >= 0)}
                  onClick={() =>
                    void commit(current.values, current.edits, {
                      ...current.overrides,
                      seam_allowance: Math.round(Number(saText) * 10),
                    }).then((ok) => ok && setSaText(""))
                  }
                >
                  Apply
                </button>
                {overriddenSa != null && (
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy}
                    onClick={() => {
                      const { seam_allowance: _drop, ...rest } = current.overrides;
                      void commit(current.values, current.edits, rest);
                    }}
                  >
                    Reset to the draft
                  </button>
                )}
              </div>
            </section>
          )}
          {(allDarts.length > 0 || allNotches.length > 0) && (
            <section aria-label="Darts and notches">
              <h4>Darts &amp; notches</h4>
              {allDarts.length > 0 ? (
                <table className="values">
                  <thead>
                    <tr>
                      <th>Dart</th>
                      <th>Width</th>
                      <th>Length</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allDarts.map((d, i) => (
                      <tr key={d.id}>
                        <td>D{i + 1}</td>
                        <td>{d.widthMm != null ? `${mmToCm(d.widthMm)} cm` : "—"}</td>
                        <td>{d.depthMm != null ? `${mmToCm(d.depthMm)} cm` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="muted">No darts.</p>
              )}
              <p className="muted">
                {allNotches.length} match {allNotches.length === 1 ? "notch" : "notches"}.
              </p>
            </section>
          )}
          <section aria-label="Selected point">
            <h4>Point</h4>
            {selected ? (
              <>
                <p>
                  <strong>{nameOf(selected)}</strong> <span className="muted">({selected})</span>
                </p>
                {sel && (
                  <div className="actions">
                    {[0.5, 1].map((d) => (
                      <button key={`out${d}`} type="button" disabled={busy} onClick={() => void movePoint(selected, ...outVec(sel, d * 10))}>
                        Let out {d} cm
                      </button>
                    ))}
                    {[0.5, 1].map((d) => (
                      <button key={`in${d}`} type="button" className="ghost" disabled={busy} onClick={() => void movePoint(selected, ...outVec(sel, -d * 10))}>
                        Take in {d} cm
                      </button>
                    ))}
                  </div>
                )}
                <div className="pe-move">
                  <label>
                    Right (cm)
                    <input inputMode="decimal" value={move.dx} onChange={(e) => setMove({ ...move, dx: e.target.value })} placeholder="0" />
                  </label>
                  <label>
                    Up (cm)
                    <input inputMode="decimal" value={move.dy} onChange={(e) => setMove({ ...move, dy: e.target.value })} placeholder="0" />
                  </label>
                  <button
                    type="button"
                    disabled={busy || !isMove(move)}
                    onClick={() => {
                      const dx = Number(move.dx || 0) * 10;
                      const dy = Number(move.dy || 0) * 10;
                      void movePoint(selected, dx, dy).then((ok) => ok && setMove({ dx: "", dy: "" }));
                    }}
                  >
                    Move point
                  </button>
                </div>
                <p className="muted">Negative numbers move left / down.</p>
              </>
            ) : (
              <p className="muted">Click or drag a point on the pattern.</p>
            )}
          </section>

          <section aria-label="Values">
            <h4>Values (cm)</h4>
            <table className="values">
              <tbody>
                {fields.map((f) => (
                  <tr key={f.code}>
                    <td>
                      <label htmlFor={`pe-${f.code}`}>{f.label}</label>
                    </td>
                    <td>
                      <input
                        id={`pe-${f.code}`}
                        inputMode="decimal"
                        value={valueText[f.code] ?? cm(current.values[f.code] ?? 0)}
                        onChange={(e) => setValueText({ ...valueText, [f.code]: e.target.value })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="actions">
              <button
                type="button"
                disabled={busy || Object.keys(valueText).length === 0 || Object.values(valueText).some((t) => !(Number(t) > 0))}
                onClick={() => {
                  const next = { ...current.values };
                  for (const [k, t] of Object.entries(valueText)) next[k] = Math.round(Number(t) * 10 * 1e6) / 1e6;
                  void commit(next, current.edits).then((ok) => ok && setValueText({}));
                }}
              >
                Apply values
              </button>
            </div>
          </section>

          <section aria-label="Recorded edits">
            <h4>Recorded edits</h4>
            {editRows.length === 0 ? (
              <p className="muted">None yet — this is the draft as the book describes it.</p>
            ) : (
              <ul className="pe-edits">
                {editRows.map((e) => (
                  <li key={e.point}>
                    {nameOf(e.point)}: {describeMove(e)}{" "}
                    <button
                      type="button"
                      className="link"
                      aria-label={`Remove edit of ${nameOf(e.point)}`}
                      disabled={busy}
                      onClick={() => void commit(current.values, current.edits.filter((x) => x.point !== e.point))}
                    >
                      remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Measures">
            <h4>Measures (sewing line, cm)</h4>
            <table className="values">
              <tbody>
                {current.result.report.measures.map((m) => (
                  <tr key={m.code}>
                    <td>
                      {m.piece}: {m.code.replaceAll("_", " ")}
                    </td>
                    <td>{(m.length_mm / 10).toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="actions">
              <button
                type="button"
                onClick={() =>
                  download(
                    `${draft.draft_id}-edited.pattx`,
                    "application/vnd.pattern-cad.pattx+zip",
                    Uint8Array.from(atob(current.result.package.data_base64), (c) => c.charCodeAt(0)),
                  )
                }
              >
                Download edited pattern (.pattx)
              </button>
              <button type="button" className="ghost" onClick={() => download(`${draft.draft_id}-edited.svg`, "image/svg+xml", current.result.svg)}>
                Download drawing (.svg)
              </button>
              <button type="button" className="ghost" disabled={busy} onClick={() => void downloadDxf()}>
                Download for other CAD (.dxf)
              </button>
            </div>
          </section>
        </aside>
      </div>

      <section className="pe-marker" aria-label="Marker layout">
        <div className="pe-marker-head">
          <h4>Marker / fabric layout</h4>
          <label>
            Fabric width (cm){" "}
            <input
              type="number"
              min="1"
              step="1"
              value={fabricCm}
              onChange={(e) => setFabricCm(e.target.value)}
              aria-label="Fabric width (cm)"
            />
          </label>
          <button type="button" onClick={layoutMarker}>
            Lay out pieces
          </button>
          {marker && (
            <span className="pe-marker-stats">
              Length <strong>{(marker.lengthMm / 10).toFixed(1)} cm</strong> · width{" "}
              {(marker.widthMm / 10).toFixed(0)} cm · fabric use{" "}
              <strong>{Math.round(marker.efficiency * 100)}%</strong>
              {marker.anyUnplaceable ? " · some pieces are wider than the fabric" : ""}
            </span>
          )}
        </div>
        {marker && marker.lengthMm > 0 && (
          <svg
            className="pe-marker-svg"
            viewBox={`-20 -20 ${marker.widthMm + 40} ${marker.lengthMm + 40}`}
            preserveAspectRatio="xMidYMin meet"
            role="img"
            aria-label="Fabric marker preview"
          >
            <rect className="fabric" x={0} y={0} width={marker.widthMm} height={marker.lengthMm} />
            {marker.placements.map((pl) => {
              const piece = pieceById.get(pl.id);
              if (!piece) return null;
              return (
                <g key={pl.id} className={pl.fits ? "pe-marker-piece" : "pe-marker-piece over"}>
                  {piece.segments
                    .filter((s) => s.on_perimeter)
                    .map((s) => (
                      <path
                        key={s.segment_id}
                        d={path(
                          s.points.map(([x, y]) => [x + pl.offsetX, -y + pl.offsetY] as [number, number]),
                          0,
                        )}
                      />
                    ))}
                  <text x={pl.x + pl.w / 2} y={pl.y + pl.h / 2} fontSize={Math.max(18, marker.widthMm / 40)}>
                    {pl.label}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </section>

      <section className="pe-chat" aria-label="Edit chat">
        <h4>Ask for a change</h4>
        <ol className="pe-messages">
          {chat.map((m, i) => (
            <li key={i} className={m.from}>
              <span className="who">{m.from === "you" ? "You" : "Assistant"}:</span> {m.text}
              {m.proposals && m.proposals.length > 0 && (
                <div className="pe-proposals">
                  <ul>
                    {m.proposals.map((p, k) => (
                      <li key={k}>
                        {p.summary} <span className="muted">— “{p.evidence}”</span>
                      </li>
                    ))}
                  </ul>
                  <button type="button" disabled={busy || m.applied} onClick={() => void applyProposals(i, m.proposals ?? [])}>
                    {m.applied ? "Applied" : "Apply"}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
        <form
          className="pe-chat-form"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <input
            aria-label="Chat message"
            value={chatText}
            maxLength={1000}
            onChange={(e) => setChatText(e.target.value)}
            placeholder={chatHint(draft)}
          />
          <button type="submit" disabled={chatText.trim() === ""}>
            Send
          </button>
        </form>
      </section>
    </section>
  );
}

const VEC: Record<string, [number, number]> = { left: [-1, 0], right: [1, 0], up: [0, 1], down: [0, -1] };

/** (dx, dy) that lets a labelled point out by `mm` (negative = take in). */
export function outVec(p: PointLabel, mm: number): [number, number] {
  const [x, y] = VEC[p.out] ?? [0, 0];
  return [x * mm, y * mm];
}

function isMove(m: { dx: string; dy: string }): boolean {
  const dx = Number(m.dx || 0);
  const dy = Number(m.dy || 0);
  return Number.isFinite(dx) && Number.isFinite(dy) && (dx !== 0 || dy !== 0) && Math.abs(dx) <= 30 && Math.abs(dy) <= 30;
}

function describeMove(e: PointEdit): string {
  const parts: string[] = [];
  if (e.dx_mm !== 0) parts.push(`${cm(Math.abs(e.dx_mm))} cm ${e.dx_mm > 0 ? "right" : "left"}`);
  if (e.dy_mm !== 0) parts.push(`${cm(Math.abs(e.dy_mm))} cm ${e.dy_mm > 0 ? "up" : "down"}`);
  return parts.join(", ");
}

function chatHint(d: GarmentDraft): string {
  const p = d.points?.[0];
  return p ? `e.g. let out the ${p.label.toLowerCase()} 1 cm` : "e.g. make the waist 70 cm";
}
