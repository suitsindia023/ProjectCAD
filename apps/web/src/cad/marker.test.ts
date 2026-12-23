/** SPIKE-031: marker / lay planning — pack pieces on fabric and estimate usage. */

import { describe, expect, it } from "vitest";
import type { PieceShape } from "./marker.ts";
import { bounds, packMarker, polygonAreaMm2 } from "./marker.ts";

function rect(id: string, w: number, h: number, ox = 0, oy = 0): PieceShape {
  return {
    id,
    label: id,
    points: [
      [ox, oy],
      [ox + w, oy],
      [ox + w, oy + h],
      [ox, oy + h],
    ],
  };
}

describe("marker", () => {
  it("bounds and area come from the points", () => {
    expect(bounds(rect("a", 300, 200, 50, 10).points)).toEqual({ minX: 50, minY: 10, w: 300, h: 200 });
    expect(polygonAreaMm2(rect("a", 300, 200).points)).toBe(60000);
    expect(polygonAreaMm2([[0, 0]])).toBe(0);
  });

  it("packs pieces across the width, then starts a new row", () => {
    // Two 400-wide pieces on a 1000 fabric: both fit the first row (400+10+400 ≤ 1000).
    const m = packMarker([rect("a", 400, 200), rect("b", 400, 150)], 1000, 10);
    const a = m.placements.find((p) => p.id === "a")!;
    const b = m.placements.find((p) => p.id === "b")!;
    expect(a.y).toBe(0);
    expect(b.y).toBe(0);
    expect(b.x).toBe(410); // 400 + 10 gap
    expect(m.lengthMm).toBe(200); // tallest in the row
  });

  it("wraps to a new row when the next piece overflows the width", () => {
    const m = packMarker([rect("a", 600, 200), rect("b", 600, 150)], 1000, 10);
    const b = m.placements.find((p) => p.id === "b")!;
    expect(b.x).toBe(0);
    expect(b.y).toBe(210); // below the 200-tall first row + 10 gap
    expect(m.lengthMm).toBe(360); // 210 + 150
  });

  it("offset places the piece's own points into the marker", () => {
    const m = packMarker([rect("a", 600, 200), rect("b", 400, 150, 70, 30)], 1000, 10);
    const b = m.placements.find((p) => p.id === "b")!;
    // b's points start at (70,30); offset moves its bbox origin to (x,y).
    expect(b.offsetX).toBe(b.x - 70);
    expect(b.offsetY).toBe(b.y - 30);
  });

  it("computes fabric usage (efficiency) from the real outline area", () => {
    const m = packMarker([rect("a", 500, 400)], 1000, 0);
    // One 500×400 piece on 1000-wide fabric, marker length 400 → area 400000 used of 400000? no: marker 1000×400.
    expect(m.usedAreaMm2).toBe(200000);
    expect(m.markerAreaMm2).toBe(400000);
    expect(m.efficiency).toBeCloseTo(0.5, 6);
  });

  it("flags a piece wider than the fabric", () => {
    const m = packMarker([rect("wide", 1200, 100)], 1000);
    expect(m.anyUnplaceable).toBe(true);
    expect(m.placements[0]!.fits).toBe(false);
  });

  it("ignores degenerate pieces and rejects a non-positive width", () => {
    expect(packMarker([{ id: "x", label: "x", points: [[0, 0]] }], 1000).placements).toEqual([]);
    expect(() => packMarker([rect("a", 100, 100)], 0)).toThrow(/width/);
  });
});
