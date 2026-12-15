/** Wire types of `pattern_view::DisplayList` (display-list/0.1). Transient; never persisted. */
import type { Bounds, Pt } from "./camera.ts";

export interface DisplaySegment {
  readonly segment_id: string;
  readonly role: "perimeter" | "internal" | "construction";
  readonly on_perimeter: boolean;
  readonly points: readonly Pt[];
  /** Seam-allowance width (mm) on this edge, when the piece carries allowances. */
  readonly seam_allowance_mm?: number | null;
}
export interface DisplayAnchor {
  readonly anchor_id: string;
  readonly kind: "vertex" | "named_point";
  readonly semantic_code?: string;
  readonly at: Pt;
}
export interface DisplayFeature {
  readonly feature_id: string;
  readonly kind: string;
  readonly semantic_code: string;
  readonly at: Pt;
}
export interface DisplayPiece {
  readonly piece_id: string;
  readonly piece_code: string;
  readonly name: string;
  readonly bounds: Bounds;
  readonly segments: readonly DisplaySegment[];
  readonly anchors: readonly DisplayAnchor[];
  readonly features: readonly DisplayFeature[];
  readonly grain: readonly [Pt, Pt];
  /** Derived cutting line (closed) when the piece carries seam allowances. */
  readonly cut_line?: readonly Pt[];
  readonly unresolved?: readonly string[];
}
export interface DisplayList {
  readonly schema_version: "display-list/0.1";
  readonly project_id: string;
  readonly revision_id: string;
  readonly synthetic: boolean;
  readonly flatten_deviation_mm: number;
  readonly valid_zoom_range: readonly [number, number];
  readonly bounds?: Bounds;
  readonly pieces: readonly DisplayPiece[];
}

export function isDisplayList(v: unknown): v is DisplayList {
  return (
    typeof v === "object" &&
    v !== null &&
    (v as { schema_version?: unknown }).schema_version === "display-list/0.1" &&
    Array.isArray((v as { pieces?: unknown }).pieces)
  );
}
