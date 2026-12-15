import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DescribeScreen,
  examplePrompt,
  fieldProblem,
  garmentsOf,
} from "./DescribeScreen.tsx";
import { demoGarmentDrafts, demoWorkflow } from "./demo.ts";
import { fakeWorkflow } from "./fakes.test-util.ts";
import { peekPendingStart, setPendingStart } from "./startHandoff.ts";
import type { DraftPatternResult, GarmentIntake } from "./types.ts";

afterEach(cleanup);

const skirt = demoGarmentDrafts().find(
  (d) => d.draft_id === "zarapkar_four_gore_skirt",
)!;

const INTAKE: GarmentIntake = {
  status: "needs_information",
  draft: skirt,
  measurements: [
    {
      code: "waist",
      label: "Waist",
      value_mm: 660,
      original_value: 66,
      original_unit: "cm",
      evidence: "waist 66 cm",
      status: "unconfirmed",
    },
  ],
  parameters: [],
  missing_measurements: skirt.measurements.filter((m) => m.code !== "waist"),
  missing_parameters: skirt.parameters,
  style_notes: [{ note: "mentions 'four gore'", source: "text" }],
  questions: ["What is the full length?"],
  issues: [],
  image: { received: false, analysed: false },
  provider: "mock/deterministic-mock",
  template: "garment_intake@1",
};

const RESULT: DraftPatternResult = {
  draft_id: skirt.draft_id,
  draft_version: 1,
  status: "internal_prototype",
  report: {
    notice: "INTERNAL PROTOTYPE — NOT FOR PRODUCTION OR CUTTING",
    pieces: [],
    measures: [{ code: "side_seam", piece: "gore", length_mm: 462.8 }],
    open_items: [],
    validation_findings: ["M1.RESTRICTION.SYNTHETIC"],
  },
  svg: "<svg xmlns='http://www.w3.org/2000/svg'/>",
  package: { sha256: "ab", size_bytes: 2, data_base64: "AAA=" },
};

describe("DescribeScreen", () => {
  it("shows an example that matches the chosen garment", () => {
    const withExample = {
      ...skirt,
      example: {
        measurements_mm: { waist: 660, full_length: 500 },
        params_mm: {},
      },
    };
    expect(examplePrompt(withExample)).toBe(
      "e.g. Four gore skirt — waist 66 cm, full length 50 cm",
    );
    expect(examplePrompt(undefined)).toContain("Salwar kameez");
    expect(garmentsOf("build:dress;fit=fitted;sleeve=puff")).toEqual([]);
    expect(
      garmentsOf(
        "mix:zarapkar_kalidar_kurta;collar=zarapkar_nehru_shirt,zarapkar_pyjama",
      ),
    ).toEqual(["zarapkar_kalidar_kurta", "zarapkar_pyjama"]);
  });

  it("offers a mixed garment from the assistant and says what it is made of", async () => {
    const mixed = {
      ...skirt,
      draft_id: "mix:zarapkar_four_gore_skirt,zarapkar_pyjama",
      display_name: "Four gore skirt + Pyjama",
      mixed_from: [
        "Base: Four gore skirt with waistbelt",
        "Garment: Pyjama with drawstring casing",
      ],
      checks: ["Each garment is drafted from its own measurements."],
    };
    const garmentIntake = vi.fn(async () => ({ ...INTAKE, draft: mixed }));
    render(
      <DescribeScreen
        projectId="p-mix"
        workflow={fakeWorkflow({ garmentIntake })}
      />,
    );
    await userEvent.type(
      screen.getByLabelText("Description"),
      "skirt and pyjama",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Read description" }),
    );
    const select = (await screen.findByLabelText(
      "Garment draft",
    )) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe(mixed.draft_id));
    expect(
      screen.getByRole("option", { name: "Four gore skirt + Pyjama (mixed)" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Mixed garment").textContent).toContain(
      "Garment: Pyjama with drawstring casing",
    );
    expect((screen.getByLabelText("Waist") as HTMLInputElement).value).toBe(
      "66",
    );
  });

  it("reads the details typed on the projects page once, for the garment chosen there", async () => {
    const garmentIntake = vi.fn(async () => INTAKE);
    const wf = fakeWorkflow({ garmentIntake });
    setPendingStart("p-start", {
      text: "skirt, waist 66 cm",
      draftId: skirt.draft_id,
    });
    render(<DescribeScreen projectId="p-start" workflow={wf} />);
    expect(await screen.findByText("What is the full length?")).toBeTruthy();
    expect(garmentIntake).toHaveBeenCalledTimes(1);
    expect(garmentIntake).toHaveBeenCalledWith(
      "p-start",
      "skirt, waist 66 cm",
      undefined,
      skirt.draft_id,
    );
    expect(
      (screen.getByLabelText("Description") as HTMLTextAreaElement).value,
    ).toBe("skirt, waist 66 cm");
    expect((screen.getByLabelText("Waist") as HTMLInputElement).value).toBe(
      "66",
    );
    expect(peekPendingStart("p-start")).toBeUndefined();
  });

  it("opens the chosen garment's form when only a garment was chosen", async () => {
    const garmentIntake = vi.fn(async () => INTAKE);
    setPendingStart("p-pick", { text: "", draftId: skirt.draft_id });
    render(
      <DescribeScreen
        projectId="p-pick"
        workflow={fakeWorkflow({ garmentIntake })}
      />,
    );
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Garment draft") as HTMLSelectElement).value,
      ).toBe(skirt.draft_id),
    );
    expect(garmentIntake).not.toHaveBeenCalled();
  });

  it("shows nearest-pattern suggestions as you type and picks one on click", async () => {
    const suggestPatterns = vi.fn(async () => [
      { draft_id: skirt.draft_id, display_name: skirt.display_name, garment_family: "skirt", score: 0.42, matched_terms: ["gore"] },
    ]);
    const wf = fakeWorkflow({ suggestPatterns });
    render(<DescribeScreen projectId="p-sug" workflow={wf} />);
    await userEvent.type(screen.getByLabelText("Description"), "four gore skirt");
    const chip = await screen.findByRole("button", { name: new RegExp(skirt.display_name) });
    await waitFor(() => expect(suggestPatterns).toHaveBeenCalled());
    await userEvent.click(chip);
    // Picking a suggestion selects that garment draft and hides the shortlist.
    expect((screen.getByLabelText("Garment draft") as HTMLSelectElement).value).toBe(skirt.draft_id);
    expect(screen.queryByLabelText("Nearest patterns")).toBeNull();
  });

  it("generate all sizes: drafts the graded set and shows one preview per size", async () => {
    const chart = { name: "kids", display_name: "Kids (sample)", sizes: ["6y", "8y"], base_size: "6y", status: "sample_unverified", note: "" };
    const draftGraded = vi.fn(async (_pid: string, draftId: string) => ({
      draft_id: draftId,
      chart,
      base_size: "6y",
      items: [
        { size: "6y", ok: true, result: { ...RESULT, svg: "<svg id='s6'/>" } },
        { size: "8y", ok: true, result: { ...RESULT, svg: "<svg id='s8'/>" } },
      ],
    }));
    const wf = fakeWorkflow({ sizeCharts: vi.fn(async () => [chart]), draftGraded });
    render(<DescribeScreen projectId="p-all" workflow={wf} />);
    await userEvent.selectOptions(await screen.findByLabelText("Garment draft"), skirt.draft_id);
    await userEvent.click(await screen.findByRole("button", { name: /Generate all sizes/ }));
    await waitFor(() => expect(draftGraded).toHaveBeenCalledWith("p-all", skirt.draft_id, "kids"));
    expect(await screen.findByLabelText("Graded sizes")).toBeTruthy();
    expect(screen.getByAltText("Pattern in size 6y")).toBeTruthy();
    expect(screen.getByAltText("Pattern in size 8y")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download 8y" })).toBeTruthy();
  });

  it("grading: fills a picked pattern's measurements for a standard size", async () => {
    const wf = fakeWorkflow({
      sizeCharts: vi.fn(async () => [
        { name: "kids", display_name: "Kids (sample)", sizes: ["6y", "8y"], base_size: "6y", status: "sample_unverified", note: "" },
      ]),
      gradedSizes: vi.fn(async (draftId: string) => ({
        draft_id: draftId,
        chart: { name: "kids", display_name: "Kids (sample)", sizes: ["6y", "8y"], base_size: "6y", status: "sample_unverified", note: "" },
        base_size: "6y",
        sizes: [
          { size: "6y", measurements_mm: { waist: 600 }, graded_codes: ["waist"], ungraded_codes: [] },
          { size: "8y", measurements_mm: { waist: 680 }, graded_codes: ["waist"], ungraded_codes: [] },
        ],
      })),
    });
    render(<DescribeScreen projectId="p-grade" workflow={wf} />);
    await userEvent.selectOptions(await screen.findByLabelText("Garment draft"), skirt.draft_id);
    await userEvent.selectOptions(await screen.findByLabelText("Standard size"), "kids\u00008y");
    await waitFor(() => expect((screen.getByLabelText("Waist") as HTMLInputElement).value).toBe("68"));
  });

  it("made-to-measure: fills a picked pattern from saved customer measurements and saves them", async () => {
    const saveMeasurementProfile = vi.fn(async (_id: string, mm: Readonly<Record<string, number>>) => ({
      measurements_mm: mm,
      updated_at: "2026-12-13T00:00:00Z",
    }));
    const wf = fakeWorkflow({
      measurementProfile: vi.fn(async () => ({ measurements_mm: { waist: 700 }, updated_at: "2026-12-13T00:00:00Z" })),
      saveMeasurementProfile,
    });
    render(<DescribeScreen projectId="p-mtm" workflow={wf} />);
    // Pick the garment by hand; its fields appear.
    await userEvent.selectOptions(await screen.findByLabelText("Garment draft"), skirt.draft_id);

    // The saved waist (70 cm) fills the field on one click.
    await userEvent.click(await screen.findByRole("button", { name: /Fill from saved measurements/ }));
    expect((screen.getByLabelText("Waist") as HTMLInputElement).value).toBe("70");

    // Entering and saving measurements stores them for reuse (codes in mm).
    await userEvent.click(screen.getByRole("button", { name: /Save these measurements/ }));
    await waitFor(() => expect(saveMeasurementProfile).toHaveBeenCalled());
    const [, mm] = saveMeasurementProfile.mock.calls[0]!;
    expect(mm.waist).toBe(700);
  });

  it("reads the description, keeps every value unconfirmed until the person fills and confirms them", async () => {
    const wf = fakeWorkflow({
      garmentIntake: vi.fn(async () => INTAKE),
      draftPattern: vi.fn(async () => RESULT),
    });
    render(<DescribeScreen projectId="p1" workflow={wf} />);
    await userEvent.type(
      screen.getByLabelText("Description"),
      "four gore skirt, waist 66 cm",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Read description" }),
    );
    expect(await screen.findByText("What is the full length?")).toBeTruthy();
    expect(
      (screen.getByLabelText("Garment draft") as HTMLSelectElement).value,
    ).toBe(skirt.draft_id);
    expect((screen.getByLabelText("Waist") as HTMLInputElement).value).toBe(
      "66",
    );
    expect(screen.getByText("from your text: “waist 66 cm”")).toBeTruthy();
    // Missing values block confirmation and drafting.
    const draftBtn = screen.getByRole("button", { name: "Draft pattern" });
    expect((draftBtn as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByLabelText(/I have checked/) as HTMLInputElement).disabled,
    ).toBe(true);
    await userEvent.type(screen.getByLabelText("Full length"), "50");
    await userEvent.type(screen.getByLabelText("Seat"), "92");
    await userEvent.type(screen.getByLabelText("Belt width"), "4");
    await userEvent.type(screen.getByLabelText("Belt overlap"), "9");
    expect(screen.getByText("must be 4–5 cm")).toBeTruthy();
    await userEvent.clear(screen.getByLabelText("Belt overlap"));
    await userEvent.type(screen.getByLabelText("Belt overlap"), "4.5");
    await userEvent.click(screen.getByLabelText(/I have checked/));
    await userEvent.click(
      screen.getByRole("button", { name: "Draft pattern" }),
    );
    expect(await screen.findByAltText("Drafted pattern preview")).toBeTruthy();
    expect(wf.draftPattern).toHaveBeenCalledWith("p1", {
      draft_id: skirt.draft_id,
      measurements_mm: {
        waist: 660,
        full_length: 500,
        seat: 920,
        belt_width: 40,
      },
      params_mm: { belt_extension: 45 },
      confirmed: true,
    });
    expect(
      screen.getByRole("button", { name: "Download pattern (.pattx)" }),
    ).toBeTruthy();
  });

  it("browser demo: the assistant is read-only but the recorded book example can be replayed", async () => {
    render(<DescribeScreen projectId="p1" workflow={demoWorkflow()} />);
    await userEvent.type(screen.getByLabelText("Description"), "skirt");
    await userEvent.click(
      screen.getByRole("button", { name: "Read description" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Demo mode",
    );
    await waitFor(() => expect(screen.getAllByRole("option").length).toBe(3));
    await userEvent.selectOptions(
      screen.getByLabelText("Garment draft"),
      skirt.draft_id,
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: "Fill with the book's example values",
      }),
    );
    expect(screen.getAllByText("book example").length).toBe(5);
    await userEvent.click(screen.getByLabelText(/I have checked/));
    await userEvent.click(
      screen.getByRole("button", { name: "Draft pattern" }),
    );
    expect(await screen.findByText(/recorded kernel output/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Download pattern (.pattx)" }),
    ).toBeNull();
    // Own measurements in the demo: refused, not imitated.
    await userEvent.clear(screen.getByLabelText("Waist"));
    await userEvent.type(screen.getByLabelText("Waist"), "70");
    await userEvent.click(screen.getByLabelText(/I have checked/));
    await userEvent.click(
      screen.getByRole("button", { name: "Draft pattern" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "needs the control plane",
    );
  });

  it("checks ranges and required values", () => {
    const p = skirt.parameters[0]!;
    expect(fieldProblem(p, undefined)).toBe("required");
    expect(fieldProblem(p, { text: "4.2", origin: "manual" })).toBeNull();
    expect(fieldProblem(p, { text: "3", origin: "manual" })).toBe(
      "must be 4–5 cm",
    );
    expect(fieldProblem(p, { text: "x", origin: "manual" })).toBe("required");
  });
});
