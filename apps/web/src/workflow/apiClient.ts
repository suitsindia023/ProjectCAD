/**
 * HTTP client for the control-plane workflow API. Identity is a bearer token
 * (OIDC) or, in development only, explicit dev headers. Sensitive values
 * (measurements, notes) travel in request bodies, never in URLs.
 */
import {
  WorkflowError,
  type ConfirmAttribute,
  type ConfirmMeasurement,
  type DraftPatternRequest,
  type DxfExport,
  type DraftPatternResult,
  type GarmentDraft,
  type GarmentIntake,
  type ImageUpload,
  type GradedDraft,
  type GradedSizes,
  type IntakeResult,
  type MeasurementProfile,
  type PatternEditReply,
  type PatternSuggestion,
  type SizeChartSummary,
  type PlanResult,
  type Registries,
  type Revision,
  type RevisionValidation,
  type StoredRecord,
  type TransitionResult,
  type TransitionTarget,
  type WorkflowServices,
} from "./types.ts";

export interface ApiIdentity {
  readonly tenantId: string;
  /** OIDC access token, or `null` with `devHeaders` in development. */
  readonly bearer: string | null;
  readonly devHeaders?: Readonly<Record<string, string>>;
}

type Fetch = typeof fetch;

export function apiWorkflow(baseUrl: string, identity: ApiIdentity, f: Fetch = fetch): WorkflowServices {
  const base = baseUrl.replace(/\/+$/, "");
  async function call<T>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
    const headers: Record<string, string> = { "X-Tenant-Id": identity.tenantId, ...(identity.devHeaders ?? {}), ...extra };
    if (identity.bearer !== null) headers.Authorization = `Bearer ${identity.bearer}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res: Response;
    try {
      res = await f(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    } catch {
      throw new WorkflowError({ status: 0, code: "offline", message: "The control plane is unreachable. Changes stay local." });
    }
    const text = await res.text();
    const json: unknown = text.length > 0 ? JSON.parse(text) : null;
    if (!res.ok) {
      const j = (json ?? {}) as { code?: string; message?: string; field_errors?: [] };
      throw new WorkflowError({
        status: res.status,
        code: j.code ?? `http_${res.status}`,
        message: j.message ?? res.statusText,
        ...(j.field_errors !== undefined ? { field_errors: j.field_errors } : {}),
      });
    }
    return json as T;
  }
  const p = (id: string) => `/v1/projects/${encodeURIComponent(id)}`;
  const orNull = async <T,>(x: Promise<T>): Promise<T | null> => {
    try {
      return await x;
    } catch (e) {
      if (e instanceof WorkflowError && e.status === 404) return null;
      throw e;
    }
  };
  return {
    mode: "api",
    garmentDrafts: async () => (await call<{ drafts: readonly GarmentDraft[] }>("GET", "/v1/garment-drafts")).drafts,
    // Enhancement, not critical: a server without the picker (control plane) just yields none.
    suggestPatterns: async (text, k = 5) => {
      try {
        return (await call<{ items: readonly PatternSuggestion[] }>("POST", "/v1/assistant/suggest", { text, k })).items;
      } catch {
        return [];
      }
    },
    sizeCharts: async () => (await orNull(call<readonly SizeChartSummary[]>("GET", "/v1/size-charts"))) ?? [],
    gradedSizes: (draftId, chart) =>
      call<GradedSizes>("GET", `/v1/garment-drafts/${encodeURIComponent(draftId)}/sizes/${encodeURIComponent(chart)}`),
    draftGraded: (id, draftId, chart) =>
      call<GradedDraft>("POST", `${p(id)}/patterns/draft-graded`, { draft_id: draftId, chart }),
    measurementProfile: async (id) => {
      const empty: MeasurementProfile = { measurements_mm: {}, updated_at: null };
      return (await orNull(call<MeasurementProfile>("GET", `${p(id)}/measurements`))) ?? empty;
    },
    saveMeasurementProfile: (id, measurementsMm) =>
      call<MeasurementProfile>("PUT", `${p(id)}/measurements`, { measurements_mm: measurementsMm }),
    garmentIntake: (id, text, image?: ImageUpload, draftId?: string) =>
      call<GarmentIntake>("POST", `${p(id)}/assistant/garment-intake`, {
        text,
        ...(image ? { image } : {}),
        ...(draftId ? { draft_id: draftId } : {}),
      }),
    draftPattern: (id, request: DraftPatternRequest) => call<DraftPatternResult>("POST", `${p(id)}/patterns/draft`, request),
    exportDxf: (id, request: DraftPatternRequest) => call<DxfExport>("POST", `${p(id)}/patterns/export-dxf`, request),
    patternEdit: (id, request) => call<PatternEditReply>("POST", `${p(id)}/assistant/pattern-edit`, request),
    registries: (id) => call<Registries>("GET", `${p(id)}/registries`),
    intakeMeasurements: (id, text) => call<IntakeResult>("POST", `${p(id)}/intake/measurements`, { text }),
    confirmMeasurements: (id, measurements: readonly ConfirmMeasurement[]) =>
      call<StoredRecord>("POST", `${p(id)}/body-profiles`, { measurements }),
    latestBodyProfile: (id) => orNull(call<StoredRecord>("GET", `${p(id)}/body-profiles/latest`)),
    intakeStyle: (id, text) => call<IntakeResult>("POST", `${p(id)}/intake/style`, { text }),
    confirmStyle: (id, attributes: readonly ConfirmAttribute[], notes) =>
      call<StoredRecord>("POST", `${p(id)}/style-specs`, notes ? { attributes, notes } : { attributes }),
    latestStyle: (id) => orNull(call<StoredRecord>("GET", `${p(id)}/style-specs/latest`)),
    proposePlan: (id, notes) => call<PlanResult>("POST", `${p(id)}/plans`, { notes }),
    listRevisions: (id) => call<readonly Revision[]>("GET", `${p(id)}/revisions`),
    revisionValidation: (id, rid) =>
      call<RevisionValidation>("GET", `${p(id)}/revisions/${encodeURIComponent(rid)}/validation`),
    transition: (id, rid, to: TransitionTarget, sha, reason, key) =>
      call<TransitionResult>(
        "POST",
        `${p(id)}/revisions/${encodeURIComponent(rid)}/transitions`,
        reason === null ? { to, artifact_sha256: sha } : { to, artifact_sha256: sha, reason },
        { "Idempotency-Key": key },
      ),
  };
}
