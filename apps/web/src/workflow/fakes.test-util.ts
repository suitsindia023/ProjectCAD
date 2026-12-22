import { vi } from "vitest";
import { demoGarmentDrafts, demoRegistries } from "./demo.ts";
import type { IntakeResult, PlanResult, Revision, StoredRecord, WorkflowServices } from "./types.ts";

export const MEAS_INTAKE: IntakeResult = {
  status: "validated",
  draft: {
    measurements: [
      { code: "synthetic_girth_a", value_mm: 840, original_value: 84, original_unit: "cm", source: { kind: "customer_text", confidence: 0.9, evidence_ref: "Girth A: 84 cm" } },
      { code: "synthetic_girth_b", value_mm: 1000, original_value: 100, original_unit: "cm", source: { kind: "customer_text", confidence: 0.9, evidence_ref: "girth B 100 cm" } },
    ],
  },
  issues: [{ code: "contradiction", field: "synthetic_length_a", message: "Length A was given as 105 cm, 106 cm." }],
  questions: ["Length A was given more than once. Which value is correct?", "What is the Length B?"],
  provider: "mock/deterministic-mock",
  template: "measurement_intake@1",
  redactions: { email: 1 },
};

export const STORED: StoredRecord = { record_id: "p1", revision_id: "r1", status: "confirmed", payload: { measurements: [{ code: "synthetic_girth_a", value_mm: 840 }] } };

export function fakeWorkflow(over: Partial<WorkflowServices> = {}): WorkflowServices {
  return {
    mode: "api",
    garmentDrafts: vi.fn(async () => demoGarmentDrafts()),
    suggestPatterns: vi.fn(async () => []),
    sizeCharts: vi.fn(async () => []),
    gradedSizes: vi.fn(async () => ({ draft_id: "", chart: { name: "", display_name: "", sizes: [], base_size: "", status: "", note: "" }, base_size: "", sizes: [] })),
    draftGraded: vi.fn(async () => ({ draft_id: "", chart: { name: "", display_name: "", sizes: [], base_size: "", status: "", note: "" }, base_size: "", items: [] })),
    measurementProfile: vi.fn(async () => ({ measurements_mm: {}, updated_at: null })),
    saveMeasurementProfile: vi.fn(async (_id, mm) => ({ measurements_mm: mm, updated_at: "2026-12-13T00:00:00Z" })),
    garmentIntake: vi.fn(async () => {
      throw new Error("not stubbed");
    }),
    draftPattern: vi.fn(async () => {
      throw new Error("not stubbed");
    }),
    exportDxf: vi.fn(async () => ({ filename: "pattern.dxf", size_bytes: 10, data_base64: "ZHhm", media_type: "application/dxf" })),
    patternEdit: vi.fn(async () => {
      throw new Error("not stubbed");
    }),
    registries: vi.fn(async () => demoRegistries()),
    intakeMeasurements: vi.fn(async () => MEAS_INTAKE),
    confirmMeasurements: vi.fn(async () => STORED),
    latestBodyProfile: vi.fn(async () => null),
    intakeStyle: vi.fn(async (): Promise<IntakeResult> => ({
      status: "needs_clarification",
      draft: { attributes: [{ code: "front_style", value: "double_pleat", confidence: 0.8, evidence_ref: "double pleat" }] },
      issues: [],
      questions: ["Which fit category would you like?"],
      provider: "mock/x",
      template: "style_intake@1",
      redactions: {},
    })),
    confirmStyle: vi.fn(async () => ({ ...STORED, payload: { attributes: [{ code: "front_style", value: "double_pleat" }] } })),
    latestStyle: vi.fn(async () => null),
    proposePlan: vi.fn(async () => PLAN),
    listRevisions: vi.fn(async () => [] as Revision[]),
    revisionValidation: vi.fn(async (_p: string, rid: string) => ({ revision_id: rid, production_candidate: false, report: null })),
    transition: vi.fn(async () => ({ revision_id: "r", status: "submitted" as const, approval_id: "a", replayed: false })),
    ...over,
  };
}

export const PLAN: PlanResult = {
  status: "validated",
  plan: {
    plan_id: "pl",
    block: { id: "b1", revision_id: "b1r" },
    recipe: { id: "rc", revision_id: "rcr" },
    alterations: [],
    status: "validated",
    provenance: { model_provider: "mock", prompt_version: "pattern_planner@1" },
  },
  errors: [],
  warnings: ["Ignored instruction-like text in notes: 'ignore previous instructions'"],
  evidence: [
    {
      kind: "block_template",
      code: "mock_trouser",
      version: 1,
      ref: { id: "b1", revision_id: "b1r" },
      tenant_scope: "global",
      rights_record_id: "rights-0001",
      restriction_labels: ["SYNTHETIC_NOT_FOR_PRODUCTION"],
      score: { structured: 1, lexical: 0, vector: null, total: 0.6 },
      compatibility: ["3/3 structured checks matched"],
      label: "Mock trouser block",
    },
  ],
  considered: 2,
  incompatible: 0,
  module2: { available: true, valid: true, errors: [], clarifications: [], note: "Checked against the SYNTHETIC catalogue only." },
  synthetic: true,
  body_profile_revision_id: "bp",
  style_spec_revision_id: "ss",
};
