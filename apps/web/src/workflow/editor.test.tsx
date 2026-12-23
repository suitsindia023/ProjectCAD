import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DisplayList } from "../cad/displayList.ts";
import display from "./editor-fixture.test-data.json";
import { demoGarmentDrafts } from "./demo.ts";
import { fakeWorkflow } from "./fakes.test-util.ts";
import { addMove, outVec, PatternEditor } from "./PatternEditor.tsx";
import type { DraftPatternRequest, DraftPatternResult } from "./types.ts";

afterEach(cleanup);

const skirt = demoGarmentDrafts().find((d) => d.draft_id === "zarapkar_four_gore_skirt")!;
const REQUEST: DraftPatternRequest = {
  draft_id: skirt.draft_id,
  measurements_mm: { waist: 660, full_length: 500, seat: 920, belt_width: 40 },
  params_mm: { belt_extension: 50 },
  confirmed: true,
};
const result = (side: number): DraftPatternResult => ({
  draft_id: skirt.draft_id,
  draft_version: 1,
  status: "internal_prototype",
  report: {
    notice: "INTERNAL PROTOTYPE",
    pieces: [
      { code: "gore", name: "Gore", perimeter_mm: 1, area_mm2: 1 },
      { code: "waistbelt", name: "Waistbelt", perimeter_mm: 1, area_mm2: 1 },
    ],
    measures: [{ code: "side_seam", piece: "gore", length_mm: side }],
    open_items: [],
    validation_findings: ["M1.RESTRICTION.SYNTHETIC"],
  },
  svg: "<svg/>",
  package: { sha256: "ab", size_bytes: 2, data_base64: "AAA=" },
  display: display as unknown as DisplayList,
});

describe("PatternEditor", () => {
  it("records moves, re-drafts through the kernel and undoes", async () => {
    const wf = fakeWorkflow({ draftPattern: vi.fn(async () => result(470)) });
    render(<PatternEditor projectId="p1" workflow={wf} draft={skirt} request={REQUEST} initial={result(463)} />);
    expect(screen.getByText("None yet — this is the draft as the book describes it.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Point Side hem" }));
    await userEvent.click(screen.getByRole("button", { name: "Let out 1 cm" }));
    await waitFor(() => expect(screen.getByText(/Side hem: 1 cm left/)).toBeTruthy());
    expect(wf.draftPattern).toHaveBeenLastCalledWith("p1", { ...REQUEST, point_edits: [{ point: "p5", dx_mm: -10, dy_mm: 0 }] });
    expect(screen.getByText("47.0")).toBeTruthy();
    // Exact move adds to the same point's edit.
    await userEvent.type(screen.getByLabelText("Up (cm)"), "-2");
    await userEvent.click(screen.getByRole("button", { name: "Move point" }));
    await waitFor(() => expect(screen.getByText(/Side hem: 1 cm left, 2 cm down/)).toBeTruthy());
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText(/Side hem: 1 cm left$/)).toBeTruthy();
  });

  it("measure tool reports a straight distance and a seam length", async () => {
    const wf = fakeWorkflow({ draftPattern: vi.fn(async () => result(470)) });
    render(<PatternEditor projectId="p1" workflow={wf} draft={skirt} request={REQUEST} initial={result(463)} />);
    await userEvent.click(screen.getByRole("button", { name: "Measure" }));
    // Pick two named points; the readout shows a straight distance (exact math is in measure.test.ts).
    await userEvent.click(screen.getByRole("button", { name: "Point Side hem" }));
    await userEvent.click(screen.getByRole("button", { name: "Point Side waist" }));
    expect(screen.getByLabelText("Measurement").textContent).toMatch(/Distance:\s*[\d.]+ cm.*Side hem.*Side waist/);
    // Clicking a seam switches to its length (and no draft/redraw happens).
    const seams = screen.getAllByRole("button", { name: /^Seam [0-9a-f]{8}/ });
    await userEvent.click(seams[0]!);
    expect(screen.getByLabelText("Measurement").textContent).toMatch(/Seam length:\s*[\d.]+ cm/);
    // Walking a second seam compares the two and gives a match / off-by verdict.
    await userEvent.click(seams[1]!);
    expect(screen.getByLabelText("Measurement").textContent).toMatch(/Seams:.*cm.*(match|off by)/);
    expect(wf.draftPattern).not.toHaveBeenCalled(); // measuring never re-drafts
    // Turning the tool off clears the readout.
    await userEvent.click(screen.getByRole("button", { name: "Measuring…" }));
    expect(screen.queryByLabelText("Measurement")).toBeNull();
  });

  it("shows seam-allowance widths and toggles the cutting line", async () => {
    // A display whose perimeter seams carry allowances (1 cm sides, 7 cm hem).
    const withSA = {
      ...(display as unknown as DisplayList),
      pieces: (display as unknown as DisplayList).pieces.map((p, i) =>
        i === 0
          ? {
              ...p,
              cut_line: [[0, 0], [10, 0], [10, 10]],
              segments: p.segments.map((s, j) => ({
                ...s,
                on_perimeter: true,
                seam_allowance_mm: j === 0 ? 70 : 10,
              })),
            }
          : p,
      ),
    };
    const wf = fakeWorkflow({ draftPattern: vi.fn(async () => result(470)) });
    const res = { ...result(463), display: withSA as unknown as DisplayList };
    render(<PatternEditor projectId="p1" workflow={wf} draft={skirt} request={REQUEST} initial={res} />);
    // Allowance labels are shown by default (7.0 cm hem, 1.0 cm seams).
    expect(screen.getAllByLabelText("Seam allowance 1.0 cm").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Seam allowance 7.0 cm")).toBeTruthy();
    // Turning it off hides the labels.
    await userEvent.click(screen.getByRole("button", { name: "Seam allowance: on" }));
    expect(screen.queryByLabelText("Seam allowance 7.0 cm")).toBeNull();
  });

  it("shows darts with width and length, and match notches", async () => {
    const base = display as unknown as DisplayList;
    const withDart = {
      ...base,
      pieces: base.pieces.map((p, i) =>
        i === 0
          ? {
              ...p,
              features: [
                { feature_id: "f1", kind: "dart", semantic_code: "dart_1", at: [0, 100] },
                { feature_id: "f2", kind: "notch", semantic_code: "dart_1_a", at: [-20, 0] },
                { feature_id: "f3", kind: "notch", semantic_code: "dart_1_b", at: [20, 0] },
                { feature_id: "f4", kind: "notch", semantic_code: "side_opening", at: [200, -50] },
              ],
            }
          : { ...p, features: [] },
      ),
    };
    const wf = fakeWorkflow({ draftPattern: vi.fn(async () => result(470)) });
    const res = { ...result(463), display: withDart as unknown as DisplayList };
    render(<PatternEditor projectId="p1" workflow={wf} draft={skirt} request={REQUEST} initial={res} />);
    // Panel lists the dart's mouth (4.0 cm) and length (10.0 cm) and the match notch count.
    const panel = screen.getByLabelText("Darts and notches");
    expect(panel.textContent).toMatch(/4\.0 cm/);
    expect(panel.textContent).toMatch(/10\.0 cm/);
    expect(panel.textContent).toMatch(/1 match notch/);
    // On the canvas the dart and the match notch are drawn and labelled.
    expect(screen.getByLabelText("Dart D1: 4.0 by 10.0 cm")).toBeTruthy();
    expect(screen.getByLabelText("Notch side_opening")).toBeTruthy();
    // Toggling off hides the dart/notch marks (panel stays as a summary).
    await userEvent.click(screen.getByRole("button", { name: "Darts & notches: on" }));
    expect(screen.queryByLabelText("Dart D1: 4.0 by 10.0 cm")).toBeNull();
  });

  it("lays out the pieces on a fabric width and reports usage", async () => {
    const wf = fakeWorkflow({ draftPattern: vi.fn(async () => result(470)) });
    render(<PatternEditor projectId="p1" workflow={wf} draft={skirt} request={REQUEST} initial={result(463)} />);
    const width = screen.getByLabelText("Fabric width (cm)") as HTMLInputElement;
    await userEvent.clear(width);
    await userEvent.type(width, "150");
    await userEvent.click(screen.getByRole("button", { name: "Lay out pieces" }));
    const svg = await screen.findByRole("img", { name: "Fabric marker preview" });
    expect(svg).toBeTruthy();
    // The stats line reports length, width and a fabric-use percentage.
    const section = screen.getByLabelText("Marker layout");
    expect(section.textContent).toMatch(/width\s*150 cm/);
    expect(section.textContent).toMatch(/fabric use\s*\d+%/);
  });

  it("exports the pattern to DXF with the current edits", async () => {
    const exportDxf = vi.fn(async () => ({ filename: "skirt.dxf", size_bytes: 12, data_base64: "ZHhmZmlsZQ==", media_type: "application/dxf" }));
    const wf = fakeWorkflow({ draftPattern: vi.fn(async () => result(470)), exportDxf });
    render(<PatternEditor projectId="p1" workflow={wf} draft={skirt} request={REQUEST} initial={result(463)} />);
    await userEvent.click(screen.getByRole("button", { name: /Download for other CAD/ }));
    await waitFor(() => expect(exportDxf).toHaveBeenCalled());
    expect(exportDxf).toHaveBeenLastCalledWith("p1", expect.objectContaining({ draft_id: skirt.draft_id, confirmed: true }));
  });

  it("changing the seam allowance records a scalar override and re-drafts", async () => {
    const base = display as unknown as DisplayList;
    const withSA = {
      ...base,
      pieces: base.pieces.map((p, i) =>
        i === 0 ? { ...p, segments: p.segments.map((s) => ({ ...s, on_perimeter: true, seam_allowance_mm: 10 })) } : p,
      ),
    };
    const wf = fakeWorkflow({ draftPattern: vi.fn(async () => ({ ...result(470), display: withSA as unknown as DisplayList })) });
    const res = { ...result(463), display: withSA as unknown as DisplayList };
    render(<PatternEditor projectId="p1" workflow={wf} draft={skirt} request={REQUEST} initial={res} />);
    await userEvent.type(screen.getByLabelText("Seam allowance (cm)"), "2");
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(wf.draftPattern).toHaveBeenCalled());
    expect(wf.draftPattern).toHaveBeenLastCalledWith(
      "p1",
      expect.objectContaining({ scalar_overrides: { seam_allowance: 20 } }),
    );
  });

  it("keeps the previous pattern when the kernel refuses an edit", async () => {
    const wf = fakeWorkflow({ draftPattern: vi.fn(async () => Promise.reject(new Error("outline crosses itself"))) });
    render(<PatternEditor projectId="p1" workflow={wf} draft={skirt} request={REQUEST} initial={result(463)} />);
    await userEvent.click(screen.getByRole("button", { name: "Point Side waist" }));
    await userEvent.click(screen.getByRole("button", { name: "Take in 1 cm" }));
    expect(await screen.findByText(/outline crosses itself/)).toBeTruthy();
    expect(screen.getByText("None yet — this is the draft as the book describes it.")).toBeTruthy();
  });

  it("chat proposals are applied only when the person applies them", async () => {
    const wf = fakeWorkflow({
      draftPattern: vi.fn(async () => result(480)),
      patternEdit: vi.fn(async () => ({
        status: "proposed" as const,
        proposals: [
          { kind: "set_value" as const, code: "waist", value_mm: 700, summary: "Set Waist to 70 cm", evidence: "make the waist 70 cm" },
          { kind: "move_point" as const, point: "p2", dx_mm: 0, dy_mm: -20, summary: "Move Centre hem 2 cm down", evidence: "centre hem down 2 cm" },
        ],
        questions: [],
        issues: [],
        provider: "mock/deterministic-mock",
      })),
    });
    render(<PatternEditor projectId="p1" workflow={wf} draft={skirt} request={REQUEST} initial={result(463)} />);
    await userEvent.type(screen.getByLabelText("Chat message"), "make the waist 70 cm and move centre hem down 2 cm");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Set Waist to 70 cm")).toBeTruthy();
    expect(wf.patternEdit).toHaveBeenCalledWith("p1", {
      draft_id: skirt.draft_id,
      text: "make the waist 70 cm and move centre hem down 2 cm",
      current_mm: { waist: 660, full_length: 500, seat: 920, belt_width: 40, belt_extension: 50 },
    });
    expect(wf.draftPattern).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(wf.draftPattern).toHaveBeenCalledWith("p1", {
        ...REQUEST,
        measurements_mm: { ...REQUEST.measurements_mm, waist: 700 },
        point_edits: [{ point: "p2", dx_mm: 0, dy_mm: -20 }],
      }),
    );
    expect(await screen.findByRole("button", { name: "Applied" })).toBeTruthy();
  });

  it("combines moves per point and drops zero moves", () => {
    expect(addMove([], "p5", -10, 0)).toEqual([{ point: "p5", dx_mm: -10, dy_mm: 0 }]);
    expect(addMove([{ point: "p5", dx_mm: -10, dy_mm: 0 }], "p5", 10, 0)).toEqual([]);
    expect(outVec({ point: "p5", label: "Side hem", out: "left" }, 5)).toEqual([-5, 0]);
  });
});
