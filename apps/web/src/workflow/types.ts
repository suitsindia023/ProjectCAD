import type { DisplayList } from "../cad/displayList.ts";
/** Wire types of the control-plane workflow API (contracts/openapi/openapi.json). */

export interface ApiFailure {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly field_errors?: readonly { field: string; code: string; message: string }[];
}

export class WorkflowError extends Error implements ApiFailure {
  readonly status: number;
  readonly code: string;
  readonly field_errors?: readonly { field: string; code: string; message: string }[];
  constructor(f: ApiFailure) {
    super(f.message);
    this.status = f.status;
    this.code = f.code;
    if (f.field_errors !== undefined) this.field_errors = f.field_errors;
  }
}

export interface MeasurementDef {
  readonly code: string;
  readonly label: string;
  readonly required: boolean;
  readonly minimum_mm: number | null;
  readonly maximum_mm: number | null;
}
export interface StyleDef {
  readonly code: string;
  readonly label: string;
  readonly type: "choice" | "flag";
  readonly values: readonly string[];
  readonly required: boolean;
}
export interface Registries {
  readonly measurement_registry: string;
  readonly style_registry: string;
  readonly measurements: readonly MeasurementDef[];
  readonly style: readonly StyleDef[];
}

export interface DraftMeasurement {
  readonly code: string;
  readonly value_mm: number;
  readonly side?: string;
  readonly original_value?: number;
  readonly original_unit?: "mm" | "cm" | "in";
  readonly source: { readonly kind: string; readonly confidence: number; readonly evidence_ref?: string };
}
export interface DraftAttribute {
  readonly code: string;
  readonly value: string | boolean;
  readonly confidence: number;
  readonly evidence_ref?: string;
}
export interface IntakeResult {
  readonly status: "validated" | "needs_clarification" | "rejected";
  readonly draft: { readonly measurements?: readonly DraftMeasurement[]; readonly attributes?: readonly DraftAttribute[] } | null;
  readonly issues: readonly { code: string; field: string; message: string }[];
  readonly questions: readonly string[];
  readonly provider: string | null;
  readonly template: string | null;
  readonly redactions: Readonly<Record<string, number>>;
}

export interface ConfirmMeasurement {
  readonly code: string;
  readonly value_mm: number;
  readonly origin: "customer_text" | "manual";
  readonly evidence_ref?: string;
  readonly original_value?: number;
  readonly original_unit?: "mm" | "cm" | "in";
}
export interface ConfirmAttribute {
  readonly code: string;
  readonly value: string | boolean;
  readonly origin: "text_inference" | "manual";
  readonly evidence_ref?: string;
}
export interface StoredRecord {
  readonly record_id: string;
  readonly revision_id: string;
  readonly status: "confirmed";
  readonly payload: Record<string, unknown>;
}

export interface Evidence {
  readonly kind: string;
  readonly code: string;
  readonly version: number;
  readonly ref: { readonly id: string; readonly revision_id: string };
  readonly tenant_scope: string;
  readonly rights_record_id: string;
  readonly restriction_labels: readonly string[];
  readonly score: { readonly structured: number; readonly lexical: number; readonly vector: number | null; readonly total: number };
  readonly compatibility: readonly string[];
  readonly label: string | null;
}
export interface PlanResult {
  readonly status: "validated" | "needs_clarification" | "rejected";
  readonly plan: {
    readonly plan_id: string;
    readonly block: { readonly id: string; readonly revision_id: string };
    readonly recipe: { readonly id: string; readonly revision_id: string };
    readonly alterations: readonly { rule: { id: string; revision_id: string }; parameters: Record<string, unknown>; reason: string }[];
    readonly warnings?: readonly string[];
    readonly status: string;
    readonly provenance: Readonly<Record<string, string>>;
  } | null;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly evidence: readonly Evidence[];
  readonly considered: number;
  readonly incompatible: number;
  readonly module2: {
    readonly available: boolean;
    readonly valid: boolean | null;
    readonly errors: readonly { rule_id?: string; message?: string }[];
    readonly clarifications: readonly { rule_id?: string; message?: string }[];
    readonly note: string;
  };
  readonly synthetic: boolean;
  readonly body_profile_revision_id: string;
  readonly style_spec_revision_id: string;
}

export type RevisionStatus = "working" | "submitted" | "approved" | "production_ready" | "superseded" | "rejected";
export interface Revision {
  readonly revision_id: string;
  readonly parent_revision_id: string | null;
  readonly status: RevisionStatus;
  readonly artifact_sha256: string;
  readonly restriction_labels: readonly string[];
  readonly engine_version: string;
  readonly created_at: string;
}
export type TransitionTarget = "submitted" | "approved" | "rejected" | "production_ready";
export interface TransitionResult {
  readonly revision_id: string;
  readonly status: RevisionStatus;
  readonly approval_id: string;
  readonly replayed: boolean;
}

export interface ProductionReport {
  readonly schema_version: "production-candidate-report/0.1";
  readonly revision_id: string;
  readonly tolerance_profile: string;
  readonly restriction_labels: readonly string[];
  readonly achieved_level: string;
  readonly geometry: readonly { rule_id: string; severity: string; blocks: string | null; message: string; operator_action: string }[];
  readonly poms: readonly {
    code: string;
    label: string;
    piece_code: string;
    value_mm: number | null;
    expected_mm: number | null;
    tolerance_mm: number | null;
    authority: string;
    assessment: "within" | "outside" | "not_assessed" | "failed";
    error?: string;
  }[];
  readonly seams: readonly {
    code: string;
    label: string;
    a_piece: string;
    b_piece: string;
    a_length_mm: number | null;
    b_length_mm: number | null;
    difference_mm: number | null;
    a_notches: number | null;
    b_notches: number | null;
    tolerance_mm: number | null;
    assessment: "within" | "outside" | "not_assessed" | "failed";
    notes: readonly string[];
  }[];
  readonly blocking: readonly string[];
  readonly warnings: readonly string[];
  readonly candidate: boolean;
}

export interface RevisionValidation {
  readonly revision_id: string;
  readonly production_candidate: boolean;
  readonly report: ProductionReport | null;
}

/** SPIKE-003: garment drafts (data) and the prompt → pattern flow. */
export interface GarmentField {
  readonly code: string;
  readonly label: string;
  readonly help: string;
  readonly range_mm?: readonly [number, number] | null;
}
/** A size chart used to grade patterns across sizes. */
export interface SizeChartSummary {
  readonly name: string;
  readonly display_name: string;
  readonly sizes: readonly string[];
  readonly base_size: string;
  readonly status: string;
  readonly note: string;
}
/** One graded size of a garment: its measurements (mm) and which codes were graded. */
export interface GradedSize {
  readonly size: string;
  readonly measurements_mm: Readonly<Record<string, number>>;
  readonly graded_codes: readonly string[];
  readonly ungraded_codes: readonly string[];
}
export interface GradedSizes {
  readonly draft_id: string;
  readonly chart: SizeChartSummary;
  readonly base_size: string;
  readonly sizes: readonly GradedSize[];
}
/** One size of a generate-all-sizes run: a full drafted pattern, or an error. */
export interface GradedDraftItem {
  readonly size: string;
  readonly ok: boolean;
  readonly error?: string | null;
  readonly result?: DraftPatternResult | null;
}
export interface GradedDraft {
  readonly draft_id: string;
  readonly chart: SizeChartSummary;
  readonly base_size: string;
  readonly items: readonly GradedDraftItem[];
}
/** A reusable customer measurement profile (made-to-measure), by code in mm. */
export interface MeasurementProfile {
  readonly measurements_mm: Readonly<Record<string, number>>;
  readonly updated_at: string | null;
}
/** A semantic picker hit: a library garment near the typed request. */
export interface PatternSuggestion {
  readonly draft_id: string;
  readonly display_name: string;
  readonly garment_family: string;
  readonly score: number;
  readonly matched_terms: readonly string[];
}
export interface GarmentDraft {
  readonly draft_id: string;
  readonly draft_version: number;
  readonly garment_family: string;
  readonly display_name: string;
  readonly description: string;
  readonly status: string;
  readonly rights_status: string;
  readonly source: string;
  readonly pieces: readonly string[];
  readonly measurements: readonly GarmentField[];
  readonly parameters: readonly GarmentField[];
  /** Points people can name in the editor and chat; `out` is the "let out" direction. */
  readonly points?: readonly PointLabel[];
  /** Measurement that "lengthen/shorten" changes, if the draft has one. */
  readonly length_measurement?: string | null;
  /** The book example inputs (examples only, never a person's values). */
  readonly example?: { readonly measurements_mm?: Readonly<Record<string, number>>; readonly params_mm?: Readonly<Record<string, number>> };
  /** Mixed garments (SPIKE-013): what it was made from and the joins to check. */
  readonly mixed_from?: readonly string[];
  readonly checks?: readonly string[];
}
export type Direction = "left" | "right" | "up" | "down";
export interface PointLabel {
  readonly point: string;
  readonly label: string;
  readonly out: Direction;
}
/** A recorded manual adjustment: move a named draft point (draft axes: x right, y up). */
export interface PointEdit {
  readonly point: string;
  readonly dx_mm: number;
  readonly dy_mm: number;
}
export interface EditProposal {
  readonly kind: "move_point" | "set_value" | "undo";
  readonly summary: string;
  readonly evidence: string;
  readonly point?: string | null;
  readonly label?: string | null;
  readonly dx_mm?: number | null;
  readonly dy_mm?: number | null;
  readonly code?: string | null;
  readonly value_mm?: number | null;
}
export interface PatternEditReply {
  readonly status: "proposed" | "needs_information" | "rejected";
  readonly proposals: readonly EditProposal[];
  readonly questions: readonly string[];
  readonly issues: readonly string[];
  readonly provider: string | null;
}
export interface IntakeValue {
  readonly code: string;
  readonly label: string;
  readonly value_mm: number;
  readonly original_value: number;
  readonly original_unit: "mm" | "cm" | "in";
  readonly evidence: string;
  readonly status: "unconfirmed";
}
export interface GarmentIntake {
  readonly status: "rejected" | "needs_garment" | "needs_information" | "ready_to_confirm";
  readonly draft: GarmentDraft | null;
  readonly measurements: readonly IntakeValue[];
  readonly parameters: readonly IntakeValue[];
  readonly missing_measurements: readonly GarmentField[];
  readonly missing_parameters: readonly GarmentField[];
  readonly style_notes: readonly { note: string; source: "text" | "image" }[];
  readonly questions: readonly string[];
  readonly issues: readonly string[];
  readonly image: { readonly received: boolean; readonly analysed: boolean; readonly note?: string | null };
  readonly provider: string | null;
  readonly template: string | null;
}
export interface ImageUpload {
  readonly media_type: "image/jpeg" | "image/png" | "image/webp";
  readonly data_base64: string;
}
export interface DraftPatternRequest {
  readonly draft_id: string;
  readonly measurements_mm: Readonly<Record<string, number>>;
  readonly params_mm: Readonly<Record<string, number>>;
  readonly point_edits?: readonly PointEdit[];
  /** Overrides of named length constants (e.g. { seam_allowance: 20 }) in mm. */
  readonly scalar_overrides?: Readonly<Record<string, number>>;
  readonly confirmed: true;
}
export interface DxfExport {
  readonly filename: string;
  readonly size_bytes: number;
  readonly data_base64: string;
  readonly media_type: string;
}
export interface DraftReportPiece {
  readonly code: string;
  readonly name: string;
  readonly perimeter_mm: number;
  readonly area_mm2: number;
  readonly cut_perimeter_mm?: number;
  readonly cut_area_mm2?: number;
}
export interface DraftPatternResult {
  readonly draft_id: string;
  readonly draft_version: number;
  readonly status: string;
  readonly report: {
    readonly notice: string;
    readonly pieces: readonly DraftReportPiece[];
    readonly measures: readonly { code: string; piece: string; length_mm: number }[];
    readonly open_items: readonly string[];
    readonly validation_findings: readonly string[];
  };
  readonly svg: string;
  readonly package: { readonly sha256: string; readonly size_bytes: number; readonly data_base64: string };
  /** Model-space display list for the pattern editor (live kernel runs only). */
  readonly display?: DisplayList | null;
  /** Demo only: a recorded kernel result rather than a live run. */
  readonly recorded?: boolean;
  /** Mixed garments: how the borrowed parts fit the base (from the kernel's measures). */
  readonly fit_notes?: readonly string[];
}

/** Operator workflow operations (server is the authority for every rule). */
export interface WorkflowServices {
  readonly mode: "api" | "demo";
  garmentDrafts(): Promise<readonly GarmentDraft[]>;
  /** Semantic picker: library garments nearest to a free-text request (best first). */
  suggestPatterns(text: string, k?: number): Promise<readonly PatternSuggestion[]>;
  /** Size charts available for grading (empty if none configured). */
  sizeCharts(): Promise<readonly SizeChartSummary[]>;
  /** Grade a garment across a chart's sizes, from its base example. */
  gradedSizes(draftId: string, chart: string): Promise<GradedSizes>;
  /** Draft a garment at every size of a chart in one call (generate-all-sizes). */
  draftGraded(projectId: string, draftId: string, chart: string): Promise<GradedDraft>;
  /** The project's saved customer measurements (made-to-measure), empty if none. */
  measurementProfile(projectId: string): Promise<MeasurementProfile>;
  /** Save the project's customer measurements (codes → mm). */
  saveMeasurementProfile(projectId: string, measurementsMm: Readonly<Record<string, number>>): Promise<MeasurementProfile>;
  /** `draftId`: the garment the person already chose; values are then read for it only. */
  garmentIntake(projectId: string, text: string, image?: ImageUpload, draftId?: string): Promise<GarmentIntake>;
  draftPattern(projectId: string, request: DraftPatternRequest): Promise<DraftPatternResult>;
  // (DraftPatternRequest carries optional scalar_overrides; see its definition.)
  /** Export the drafted pattern to AAMA/ASTM-style DXF for other CAD tools. */
  exportDxf(projectId: string, request: DraftPatternRequest): Promise<DxfExport>;
  /** Chat instruction → proposed edits (nothing is applied). */
  patternEdit(
    projectId: string,
    request: { draft_id: string; text: string; current_mm: Readonly<Record<string, number>> },
  ): Promise<PatternEditReply>;
  registries(projectId: string): Promise<Registries>;
  intakeMeasurements(projectId: string, text: string): Promise<IntakeResult>;
  confirmMeasurements(projectId: string, items: readonly ConfirmMeasurement[]): Promise<StoredRecord>;
  latestBodyProfile(projectId: string): Promise<StoredRecord | null>;
  intakeStyle(projectId: string, text: string): Promise<IntakeResult>;
  confirmStyle(projectId: string, items: readonly ConfirmAttribute[], notes?: string): Promise<StoredRecord>;
  latestStyle(projectId: string): Promise<StoredRecord | null>;
  proposePlan(projectId: string, notes: string): Promise<PlanResult>;
  listRevisions(projectId: string): Promise<readonly Revision[]>;
  revisionValidation(projectId: string, revisionId: string): Promise<RevisionValidation>;
  transition(
    projectId: string,
    revisionId: string,
    to: TransitionTarget,
    artifactSha256: string,
    reason: string | null,
    idempotencyKey: string,
  ): Promise<TransitionResult>;
}
