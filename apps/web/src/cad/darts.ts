/**
 * Reading darts and notches off a drafted pattern (SPIKE-029).
 *
 * The kernel already places darts and notches from the draft. Each dart appears
 * in the display list as a `dart` feature at its apex, two `notch` features at
 * the ends of its legs (``<id>_a`` and ``<id>_b``), and the legs themselves as
 * internal segments. Notches that are not part of a dart are match/placement
 * notches.
 *
 * This groups those features so the editor can show a dart as one thing and read
 * out its mouth width and length, rather than drawing every feature as an
 * identical dot. It is pure geometry on the display list — nothing is changed.
 */
import type { DisplayPiece } from "./displayList.ts";
import type { Pt } from "./camera.ts";
import { distanceMm } from "./measure.ts";

export interface Dart {
  id: string;
  apex: Pt;
  a: Pt | null; // one leg end on the seam
  b: Pt | null; // the other leg end
  widthMm: number | null; // mouth width = |a - b|
  depthMm: number | null; // length = apex to the middle of the mouth
}

export interface MatchNotch {
  code: string;
  at: Pt;
}

const LEG = /^(.*)_([ab])$/;

export function collectDarts(piece: DisplayPiece): Dart[] {
  const notches = new Map<string, Pt>();
  for (const f of piece.features) {
    if (f.kind === "notch") notches.set(f.semantic_code, f.at);
  }
  const darts: Dart[] = [];
  for (const f of piece.features) {
    if (f.kind !== "dart") continue;
    const a = notches.get(`${f.semantic_code}_a`) ?? null;
    const b = notches.get(`${f.semantic_code}_b`) ?? null;
    const widthMm = a && b ? distanceMm(a, b) : null;
    const mid: Pt | null = a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : null;
    const depthMm = mid ? distanceMm(f.at, mid) : null;
    darts.push({ id: f.semantic_code, apex: f.at, a, b, widthMm, depthMm });
  }
  darts.sort((x, y) => x.id.localeCompare(y.id));
  return darts;
}

/** Notches that are not a dart's own leg ends — i.e. match/placement notches. */
export function matchNotches(piece: DisplayPiece): MatchNotch[] {
  const dartIds = new Set(piece.features.filter((f) => f.kind === "dart").map((f) => f.semantic_code));
  const out: MatchNotch[] = [];
  for (const f of piece.features) {
    if (f.kind !== "notch") continue;
    const m = LEG.exec(f.semantic_code);
    if (m && dartIds.has(m[1]!)) continue; // belongs to a dart
    out.push({ code: f.semantic_code, at: f.at });
  }
  return out;
}
