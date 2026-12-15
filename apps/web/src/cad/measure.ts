/**
 * Measuring on a drafted pattern (SPIKE-027).
 *
 * Pattern makers constantly ask two questions of a pattern: how far apart are
 * two points, and how long is this seam. Both are answered from the display
 * list's geometry, which is already in millimetres in the draft's own axes, so
 * these are pure, exact calculations — no kernel call and nothing is changed.
 *
 * Straight distance is the Euclidean distance between two points. Seam length is
 * the length of a segment's polyline; the kernel has already flattened curves to
 * points within its deviation tolerance, so summing the segments is as accurate
 * as what is drawn.
 */
import type { DisplayPiece, DisplaySegment } from "./displayList.ts";
import type { Pt } from "./camera.ts";

export function distanceMm(a: Pt, b: Pt): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Length of a polyline (0 for fewer than two points). */
export function polylineLengthMm(points: readonly Pt[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += distanceMm(points[i - 1]!, points[i]!);
  }
  return total;
}

export function segmentLengthMm(seg: DisplaySegment): number {
  return polylineLengthMm(seg.points);
}

/** Find an anchor's point by its semantic code, across the given pieces. */
export function anchorAt(pieces: readonly DisplayPiece[], code: string): Pt | null {
  for (const p of pieces) {
    const a = p.anchors.find((x) => x.semantic_code === code);
    if (a) return a.at;
  }
  return null;
}

/** Millimetres shown to the person: centimetres with one decimal. */
export function mmToCm(mm: number): string {
  return (Math.round(mm) / 10).toFixed(1);
}

/**
 * Compare two seams that are meant to sew together ("walking" a seam).
 * They match when their lengths are within `tolMm`; otherwise the pattern maker
 * must true one of them. `diffMm` is a − b.
 */
export function seamMatch(aMm: number, bMm: number, tolMm = 1): { diffMm: number; matches: boolean } {
  const diffMm = aMm - bMm;
  return { diffMm, matches: Math.abs(diffMm) <= tolMm };
}
