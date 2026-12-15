/** SPIKE-029: grouping darts and notches from the display list. */

import { describe, expect, it } from "vitest";
import type { DisplayPiece } from "./displayList.ts";
import { collectDarts, matchNotches } from "./darts.ts";

function piece(features: { kind: string; semantic_code: string; at: [number, number] }[]): DisplayPiece {
  return { features } as unknown as DisplayPiece;
}

describe("darts", () => {
  const p = piece([
    { kind: "dart", semantic_code: "dart_1", at: [0, 100] }, // apex
    { kind: "notch", semantic_code: "dart_1_a", at: [-20, 0] }, // mouth ends
    { kind: "notch", semantic_code: "dart_1_b", at: [20, 0] },
    { kind: "internal_line", semantic_code: "dart_1_leg_a", at: [-20, 0] }, // ignored
    { kind: "notch", semantic_code: "side_opening", at: [200, -50] }, // match notch
    { kind: "dart", semantic_code: "dart_2", at: [300, 90] }, // apex, no notches
  ]);

  it("pairs a dart with its leg notches and measures mouth and length", () => {
    const darts = collectDarts(p);
    expect(darts.map((d) => d.id)).toEqual(["dart_1", "dart_2"]);
    const d1 = darts[0]!;
    expect(d1.widthMm).toBe(40); // |(-20,0)-(20,0)|
    expect(d1.depthMm).toBe(100); // apex (0,100) to mouth middle (0,0)
    expect(d1.a).toEqual([-20, 0]);
  });

  it("a dart without leg notches has no measurements", () => {
    const d2 = collectDarts(p).find((d) => d.id === "dart_2")!;
    expect(d2.widthMm).toBeNull();
    expect(d2.depthMm).toBeNull();
  });

  it("match notches exclude the darts' own leg ends", () => {
    const m = matchNotches(p);
    expect(m.map((n) => n.code)).toEqual(["side_opening"]);
  });

  it("no darts or notches yields empty lists", () => {
    const bare = piece([{ kind: "point_of_measure_anchor", semantic_code: "pom", at: [0, 0] }]);
    expect(collectDarts(bare)).toEqual([]);
    expect(matchNotches(bare)).toEqual([]);
  });
});
