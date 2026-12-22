/**
 * Browser demo without a control plane: registries come from the synthetic
 * Module 2 fixtures; everything that needs the server (assistant, storing a
 * confirmation, planning, approvals) answers `demo_read_only` instead of
 * imitating server rules in the browser.
 */
import measurementRegistry from "../../../../fixtures/mock_trouser/measurement_registry.json";
import productionReport from "../../../../fixtures/mock_trouser/production_report.json";
import styleRegistry from "../../../../fixtures/mock_trouser/style_registry.json";
import pantsManifest from "../../../../fixtures/drafts/zarapkar_pleated_pants/garment.json";
import pantsDescription from "../../../../fixtures/drafts/zarapkar_pleated_pants/expected/description.json";
import pantsExample from "../../../../fixtures/drafts/zarapkar_pleated_pants/inputs_book_example.json";
import pantsReport from "../../../../fixtures/drafts/zarapkar_pleated_pants/expected/report.json";
import pantsSvg from "../../../../fixtures/drafts/zarapkar_pleated_pants/expected/preview.svg?raw";
import skirtManifest from "../../../../fixtures/drafts/zarapkar_four_gore_skirt/garment.json";
import skirtDescription from "../../../../fixtures/drafts/zarapkar_four_gore_skirt/expected/description.json";
import skirtExample from "../../../../fixtures/drafts/zarapkar_four_gore_skirt/inputs_book_example.json";
import skirtReport from "../../../../fixtures/drafts/zarapkar_four_gore_skirt/expected/report.json";
import skirtSvg from "../../../../fixtures/drafts/zarapkar_four_gore_skirt/expected/preview.svg?raw";
import {
  WorkflowError,
  type DraftPatternRequest,
  type DraftPatternResult,
  type GarmentDraft,
  type PatternSuggestion,
  type ProductionReport,
  type Registries,
  type Revision,
  type WorkflowServices,
} from "./types.ts";

interface Manifest {
  draft_id: string;
  draft_version: number;
  garment_family: string;
  display_name: string;
  description: string;
  status: string;
  rights_status: string;
  source: string;
  measurements: { code: string; label: string; help: string }[];
  parameters: { code: string; label: string; help: string }[];
  points?: { point: string; label: string; out: "left" | "right" | "up" | "down" }[];
  length_measurement?: string;
}
interface Description {
  status: string;
  pieces: string[];
  parameters: { code: string; range_mm?: [number, number] }[];
}
interface Example {
  measurements_mm: Record<string, number>;
  params_mm: Record<string, number>;
}

/** Catalogue entry exactly as the API builds it: manifest text + kernel-declared ranges. */
function entry(m: Manifest, d: Description): GarmentDraft {
  return {
    draft_id: m.draft_id,
    draft_version: m.draft_version,
    garment_family: m.garment_family,
    display_name: m.display_name,
    description: m.description,
    status: d.status,
    rights_status: m.rights_status,
    source: m.source,
    pieces: d.pieces,
    measurements: m.measurements.map((x) => ({ ...x, range_mm: null })),
    parameters: m.parameters.map((x) => ({ ...x, range_mm: d.parameters.find((p) => p.code === x.code)?.range_mm ?? null })),
    points: m.points ?? [],
    length_measurement: m.length_measurement ?? null,
  };
}

const RECORDED = [
  { draft: entry(pantsManifest as Manifest, pantsDescription as unknown as Description), example: pantsExample as Example, report: pantsReport, svg: pantsSvg },
  { draft: entry(skirtManifest as Manifest, skirtDescription as unknown as Description), example: skirtExample as Example, report: skirtReport, svg: skirtSvg },
];

export function demoGarmentDrafts(): readonly GarmentDraft[] {
  return RECORDED.map((r) => r.draft);
}

/** The book-example inputs of each demo draft (for "use the example" in the demo). */
export function demoExampleInputs(draftId: string): Example | undefined {
  return RECORDED.find((r) => r.draft.draft_id === draftId)?.example;
}

const same = (a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);

/** Browser demo: the kernel is not in the browser, so only the recorded book examples can be shown. */
function recordedDraft(req: DraftPatternRequest): Promise<DraftPatternResult> {
  const r = RECORDED.find((x) => x.draft.draft_id === req.draft_id);
  if (r === undefined || !same(req.measurements_mm, r.example.measurements_mm) || !same(req.params_mm, r.example.params_mm)) {
    return readOnly("Drafting with your own measurements");
  }
  return Promise.resolve({
    draft_id: r.draft.draft_id,
    draft_version: r.draft.draft_version,
    status: r.draft.status,
    report: r.report as unknown as DraftPatternResult["report"],
    svg: r.svg,
    package: { sha256: "", size_bytes: 0, data_base64: "" },
    recorded: true,
  });
}

const readOnly = (what: string) =>
  Promise.reject(
    new WorkflowError({ status: 503, code: "demo_read_only", message: `${what} needs the control plane; this browser demo is read-only.` }),
  );

interface MDef {
  label: string;
  kind: string;
  requirement: string;
  applies_to?: string[];
  plausible_range?: { minimum_mm: number; maximum_mm: number };
}
interface SDef {
  code: string;
  label: string;
  value_type: { type: "choice" | "flag"; values?: string[] };
  required?: boolean;
}

export function demoRegistries(): Registries {
  const m = measurementRegistry as unknown as { registry_id: string; version: number; definitions: Record<string, MDef> };
  const s = styleRegistry as unknown as { registry_id: string; version: number; definitions: SDef[] };
  return {
    measurement_registry: `${m.registry_id}@${m.version}`,
    style_registry: `${s.registry_id}@${s.version}`,
    measurements: Object.entries(m.definitions)
      .filter(([, d]) => d.kind !== "classification")
      .map(([code, d]) => ({
        code,
        label: d.label,
        required: d.requirement === "required",
        minimum_mm: d.plausible_range?.minimum_mm ?? null,
        maximum_mm: d.plausible_range?.maximum_mm ?? null,
      })),
    style: s.definitions.map((d) => ({
      code: d.code,
      label: d.label,
      type: d.value_type.type,
      values: d.value_type.values ?? [],
      required: d.required === true,
    })),
  };
}

/** A light word-overlap picker for the offline demo (the server uses the real one). */
function demoSuggest(text: string): readonly PatternSuggestion[] {
  const q = new Set((text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1));
  if (q.size === 0) return [];
  return demoGarmentDrafts()
    .map((d) => {
      const hay = `${d.display_name} ${d.garment_family} ${d.description}`.toLowerCase();
      const words = new Set(hay.match(/[a-z0-9]+/g) ?? []);
      const matched = [...q].filter((w) => words.has(w));
      return {
        draft_id: d.draft_id,
        display_name: d.display_name,
        garment_family: d.garment_family,
        score: matched.length / q.size,
        matched_terms: matched,
      };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.draft_id.localeCompare(b.draft_id))
    .slice(0, 5);
}

export function demoWorkflow(revisions: readonly Revision[] = []): WorkflowServices {
  return {
    mode: "demo",
    garmentDrafts: () => Promise.resolve(demoGarmentDrafts()),
    suggestPatterns: (text) => Promise.resolve(demoSuggest(text)),
    sizeCharts: () => Promise.resolve([]),
    gradedSizes: () => readOnly("Grading"),
    draftGraded: () => readOnly("Generating all sizes"),
    measurementProfile: () => Promise.resolve({ measurements_mm: {}, updated_at: null }),
    saveMeasurementProfile: () => readOnly("Saving measurements"),
    garmentIntake: () => readOnly("The assistant"),
    draftPattern: (_p, req) => recordedDraft(req),
    exportDxf: () => readOnly("Exporting DXF"),
    patternEdit: () => readOnly("The editing assistant"),
    registries: () => Promise.resolve(demoRegistries()),
    intakeMeasurements: () => readOnly("The assistant"),
    confirmMeasurements: () => readOnly("Storing a confirmed profile"),
    latestBodyProfile: () => Promise.resolve(null),
    intakeStyle: () => readOnly("The assistant"),
    confirmStyle: () => readOnly("Storing a confirmed style"),
    latestStyle: () => Promise.resolve(null),
    proposePlan: () => readOnly("Planning"),
    listRevisions: () => Promise.resolve(revisions),
    // Kernel-generated report of the synthetic mock trouser (fixtures/mock_trouser/production_report.json).
    revisionValidation: (_p, rid) =>
      Promise.resolve({ revision_id: rid, production_candidate: true, report: productionReport as unknown as ProductionReport }),
    transition: () => readOnly("Approval"),
  };
}
