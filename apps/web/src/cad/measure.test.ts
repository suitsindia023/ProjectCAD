/** SPIKE-027: measuring distances and seam lengths on the display list. */

import { describe, expect, it } from "vitest";
import type { DisplayPiece, DisplaySegment } from "./displayList.ts";
import { anchorAt, distanceMm, mmToCm, polylineLengthMm, seamMatch, segmentLengthMm } from "./measure.ts";

describe("measure", () => {
  it("straight distance is Euclidean", () => {
    expect(distanceMm([0, 0], [30, 40])).toBe(50); // 3-4-5
    expect(distanceMm([10, 10], [10, 10])).toBe(0);
  });

  it("polyline length sums the segments and ignores a single point", () => {
    expect(polylineLengthMm([[0, 0], [0, 100], [100, 100]])).toBe(200);
    expect(polylineLengthMm([[5, 5]])).toBe(0);
    expect(polylineLengthMm([])).toBe(0);
  });

  it("a curved seam's length is the sum of its flattened points", () => {
    const seg: DisplaySegment = {
      segment_id: "s1",
      role: "perimeter",
      on_perimeter: true,
      points: [
        [0, 0],
        [30, 40],
        [30, 140],
      ],
    };
    expect(segmentLengthMm(seg)).toBe(150); // 50 + 100
  });

  it("finds an anchor by semantic code across pieces", () => {
    const pieces = [
      { anchors: [{ anchor_id: "a", kind: "named_point", semantic_code: "waist_cf", at: [12, 34] }] },
      { anchors: [{ anchor_id: "b", kind: "named_point", semantic_code: "hem_cf", at: [56, 78] }] },
    ] as unknown as DisplayPiece[];
    expect(anchorAt(pieces, "hem_cf")).toEqual([56, 78]);
    expect(anchorAt(pieces, "missing")).toBeNull();
  });

  it("shows millimetres as centimetres with one decimal", () => {
    expect(mmToCm(324)).toBe("32.4");
    expect(mmToCm(5)).toBe("0.5");
    expect(mmToCm(0)).toBe("0.0");
  });

  it("walks two seams: equal within tolerance match, otherwise report the gap", () => {
    expect(seamMatch(320, 320)).toEqual({ diffMm: 0, matches: true });
    expect(seamMatch(321, 320)).toEqual({ diffMm: 1, matches: true }); // within 1 mm
    const off = seamMatch(324, 320);
    expect(off.matches).toBe(false);
    expect(off.diffMm).toBe(4);
    expect(seamMatch(318, 320).diffMm).toBe(-2); // a shorter than b
  });
});
