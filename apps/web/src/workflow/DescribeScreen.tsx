/**
 * Describe the garment → pattern (SPIKE-003).
 *
 * 1. The person describes the garment (text, optional reference image).
 * 2. The assistant picks a garment draft from the installed catalogue and
 *    reads the values the text states — all unconfirmed, each with its quote.
 * 3. The person checks/edits every value (or picks the draft by hand) and
 *    confirms; nothing is filled in silently.
 * 4. The kernel drafts the pattern; the preview, report and package come back.
 *
 * The browser never computes geometry: drafting is the kernel's job (server
 * or desktop). The browser demo can only replay recorded kernel examples.
 */
import { useEffect, useMemo, useState } from "react";
import { GarmentArt } from "../garments/GarmentArt.tsx";
import { demoExampleInputs } from "./demo.ts";
import { Notice } from "./Notice.tsx";
import { PatternEditor } from "./PatternEditor.tsx";
import { clearPendingStart, peekPendingStart } from "./startHandoff.ts";
import type {
  DraftPatternRequest,
  DraftPatternResult,
  GradedDraft,
  GarmentDraft,
  GarmentField,
  GarmentIntake,
  ImageUpload,
  PatternSuggestion,
  SizeChartSummary,
  WorkflowServices,
} from "./types.ts";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

interface Entry {
  readonly text: string; // centimetres as typed
  readonly origin: "text" | "manual" | "example";
  readonly evidence?: string;
}

const toCm = (mm: number) => String(Math.round(mm * 1e4) / 1e5);
const toMm = (cm: string): number | null => {
  const v = Number(cm);
  return cm.trim() !== "" && Number.isFinite(v) && v > 0
    ? Math.round(v * 10 * 1e6) / 1e6
    : null;
};

export function fieldProblem(
  f: GarmentField,
  e: Entry | undefined,
): string | null {
  const mm = e === undefined ? null : toMm(e.text);
  if (mm === null) return "required";
  if (f.range_mm && (mm < f.range_mm[0] || mm > f.range_mm[1])) {
    return `must be ${f.range_mm[0] / 10}–${f.range_mm[1] / 10} cm`;
  }
  return null;
}

function readImage(file: File): Promise<ImageUpload> {
  return new Promise((resolve, reject) => {
    if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) {
      reject(new Error("Use a JPEG, PNG or WebP image."));
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      reject(new Error("Images are limited to 5 MB."));
      return;
    }
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve({
        media_type: file.type as ImageUpload["media_type"],
        data_base64: s.slice(s.indexOf(",") + 1),
      });
    };
    r.onerror = () => reject(new Error("The image could not be read."));
    r.readAsDataURL(file);
  });
}

/** "e.g. Saree blouse — chest 87 cm, waist 68 cm, …" from the garment's own book example. */
export function examplePrompt(draft: GarmentDraft | undefined): string {
  if (!draft)
    return "e.g. Salwar kameez — chest 86 cm, seat 92 cm, full length 92 cm, shoulder 16.5 cm";
  const name = draft.display_name.split(/ with | tied | for | \(/)[0]!;
  const ex = draft.example?.measurements_mm ?? {};
  const parts = draft.measurements
    .filter((m) => ex[m.code] !== undefined)
    .slice(0, 6)
    .map((m) => `${m.label.toLowerCase()} ${toCm(ex[m.code]!)} cm`);
  return `e.g. ${name}${parts.length ? " — " + parts.join(", ") : ""}`;
}

/** The catalogue garments a draft is made of (a mix key lists its base and outfit garments). */
export function garmentsOf(id: string): string[] {
  if (id.startsWith("build:")) return [];
  if (!id.startsWith("mix:")) return [id];
  const [head = "", ...others] = id.slice(4).split(",");
  return [head.split(";")[0]!, ...others];
}

/** Measure and piece codes without the mixing prefixes ("x1_sleeve_head" -> "sleeve head"). */
const plain = (code: string) =>
  code.replace(/^[xg]\d+_/, "").replaceAll("_", " ");

const fileName = (id: string) => id.replace(/[^A-Za-z0-9_-]+/g, "_");

function download(name: string, mime: string, data: BlobPart) {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function DescribeScreen({
  projectId,
  workflow,
}: {
  projectId: string;
  workflow: WorkflowServices;
}) {
  const [drafts, setDrafts] = useState<readonly GarmentDraft[]>([]);
  const [text, setText] = useState("");
  const [image, setImage] = useState<ImageUpload | null>(null);
  const [intake, setIntake] = useState<GarmentIntake | null>(null);
  const [draftId, setDraftId] = useState<string>("");
  const [suggestions, setSuggestions] = useState<readonly PatternSuggestion[]>([]);
  const [profile, setProfile] = useState<Readonly<Record<string, number>>>({});
  const [charts, setCharts] = useState<readonly SizeChartSummary[]>([]);
  const [gradedSet, setGradedSet] = useState<GradedDraft | null>(null);
  const [generating, setGenerating] = useState(false);
  const [values, setValues] = useState<Record<string, Entry>>({});
  const [checked, setChecked] = useState(false);
  const [result, setResult] = useState<DraftPatternResult | null>(null);
  const [lastRequest, setLastRequest] = useState<DraftPatternRequest | null>(
    null,
  );
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<"" | "reading" | "drafting">("");

  useEffect(() => {
    workflow.garmentDrafts().then(setDrafts, setError);
    workflow.sizeCharts().then(setCharts, () => {});
  }, [workflow]);

  // The customer's saved measurements (made-to-measure): load once per project.
  useEffect(() => {
    let live = true;
    workflow.measurementProfile(projectId).then(
      (r) => live && setProfile(r.measurements_mm),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [workflow, projectId]);

  // Semantic picker: as the garment is described, show the nearest library patterns.
  // Only before a draft is chosen, so it guides rather than fights a manual pick.
  useEffect(() => {
    if (draftId !== "" || text.trim().length < 3) {
      setSuggestions([]);
      return;
    }
    let live = true;
    const id = setTimeout(() => {
      workflow.suggestPatterns(text, 4).then(
        (s) => live && setSuggestions(s),
        () => live && setSuggestions([]),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [workflow, text, draftId]);

  // Details typed on the projects page ("New pattern"): read them straight away.
  useEffect(() => {
    if (drafts.length === 0) return;
    const start = peekPendingStart(projectId);
    if (start === undefined) return;
    clearPendingStart(projectId);
    const known = drafts.some((d) => d.draft_id === start.draftId)
      ? start.draftId
      : "";
    setText(start.text);
    if (start.text !== "") void read(start.text, known);
    else if (known !== "") choose(known);
    // Runs once, when the catalogue arrives (the pending start is cleared above).
  }, [drafts, projectId]);

  // A mixed garment is not in the catalogue list: it comes from the assistant's reading.
  const draft = useMemo(
    () =>
      drafts.find((d) => d.draft_id === draftId) ??
      (intake?.draft?.draft_id === draftId ? intake.draft : undefined),
    [drafts, draftId, intake],
  );
  const fields = useMemo(
    () => (draft ? [...draft.measurements, ...draft.parameters] : []),
    [draft],
  );
  const problems = fields
    .map((f) => [f, fieldProblem(f, values[f.code])] as const)
    .filter(([, p]) => p !== null);

  function choose(id: string, from?: GarmentIntake) {
    setDraftId(id);
    setChecked(false);
    setResult(null);
    const next: Record<string, Entry> = {};
    for (const v of [
      ...(from?.measurements ?? []),
      ...(from?.parameters ?? []),
    ]) {
      next[v.code] = {
        text: toCm(v.value_mm),
        origin: "text",
        evidence: v.evidence,
      };
    }
    setValues(next);
  }

  async function read(t: string = text, chosenId: string = "") {
    setBusy("reading");
    setError(null);
    try {
      const out = await workflow.garmentIntake(
        projectId,
        t,
        image ?? undefined,
        chosenId || undefined,
      );
      setIntake(out);
      if (out.draft) choose(out.draft.draft_id, out);
      else if (chosenId) choose(chosenId);
    } catch (e) {
      setError(e);
    } finally {
      setBusy("");
    }
  }

  function exampleOf(d: GarmentDraft | undefined) {
    if (
      d?.example?.measurements_mm &&
      Object.keys(d.example.measurements_mm).length > 0
    ) {
      return {
        measurements_mm: d.example.measurements_mm,
        params_mm: d.example.params_mm ?? {},
      };
    }
    return d ? demoExampleInputs(d.draft_id) : undefined;
  }

  function useExample() {
    const ex = exampleOf(draft);
    if (!ex) return;
    const next: Record<string, Entry> = {};
    for (const [k, v] of [
      ...Object.entries(ex.measurements_mm),
      ...Object.entries(ex.params_mm),
    ]) {
      next[k] = { text: toCm(v), origin: "example" };
    }
    setValues(next);
    setChecked(false);
  }

  // Measurement codes this garment needs that the saved customer profile covers.
  const savedForDraft = draft
    ? draft.measurements.filter((m) => profile[m.code] !== undefined).map((m) => m.code)
    : [];

  function fillFromProfile() {
    if (!draft) return;
    const next = { ...values };
    for (const m of draft.measurements) {
      if (profile[m.code] !== undefined) {
        next[m.code] = { text: toCm(profile[m.code]!), origin: "manual", evidence: "saved measurement" };
      }
    }
    setValues(next);
    setChecked(false);
  }

  // Grading: fill this garment's measurements for a standard size from a chart.
  async function fillFromSize(chartName: string, size: string) {
    if (!draft || !chartName) return;
    try {
      const graded = await workflow.gradedSizes(draft.draft_id, chartName);
      const row = graded.sizes.find((s) => s.size === size);
      if (!row) return;
      const next = { ...values };
      for (const m of draft.measurements) {
        const mm = row.measurements_mm[m.code];
        if (mm !== undefined) {
          next[m.code] = { text: toCm(mm), origin: "manual", evidence: `size ${size}` };
        }
      }
      setValues(next);
      setChecked(false);
    } catch (e) {
      setError(e);
    }
  }

  // Generate-all-sizes: draft the whole graded set for a chart in one call.
  async function generateAllSizes(chartName: string) {
    if (!draft) return;
    setGenerating(true);
    setGradedSet(null);
    try {
      setGradedSet(await workflow.draftGraded(projectId, draft.draft_id, chartName));
    } catch (e) {
      setError(e);
    } finally {
      setGenerating(false);
    }
  }

  async function saveMeasurements() {
    if (!draft) return;
    const mm: Record<string, number> = {};
    for (const m of draft.measurements) {
      const v = toMm(values[m.code]?.text ?? "");
      if (v !== null) mm[m.code] = v;
    }
    try {
      const saved = await workflow.saveMeasurementProfile(projectId, mm);
      setProfile(saved.measurements_mm);
    } catch (e) {
      setError(e);
    }
  }

  async function makePattern() {
    if (!draft) return;
    setBusy("drafting");
    setError(null);
    const mm = (fs: readonly GarmentField[]) =>
      Object.fromEntries(
        fs.map((f) => [f.code, toMm(values[f.code]?.text ?? "") ?? 0]),
      );
    const request: DraftPatternRequest = {
      draft_id: draft.draft_id,
      measurements_mm: mm(draft.measurements),
      params_mm: mm(draft.parameters),
      confirmed: true,
    };
    try {
      setResult(await workflow.draftPattern(projectId, request));
      setLastRequest(request);
      setEditing(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="screen describe" aria-label="Describe the garment">
      <h2>Describe the garment</h2>
      <p className="muted lede">
        The assistant chooses the garment and reads the values you state. You
        check every value, then the pattern is drafted. A reference image helps
        with style only — measurements never come from a photo.
      </p>
      <label className="block">
        Description
        <textarea
          rows={4}
          value={text}
          maxLength={8000}
          placeholder={examplePrompt(draft)}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {suggestions.length > 0 && (
        <div className="suggestions" aria-label="Nearest patterns">
          <p className="muted">Nearest patterns in the library:</p>
          <ul className="suggestion-list">
            {suggestions.map((s) => (
              <li key={s.draft_id}>
                <button type="button" className="chip" onClick={() => choose(s.draft_id)}>
                  <span className="name">{s.display_name}</span>
                  <span className="muted fam">{s.garment_family}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="block">
        Reference image (optional)
        <input
          type="file"
          accept={IMAGE_TYPES.join(",")}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return setImage(null);
            readImage(f).then(setImage, (err: unknown) => setError(err));
          }}
        />
      </label>
      <div className="actions">
        <button
          type="button"
          disabled={text.trim() === "" || busy !== ""}
          onClick={() => void read()}
        >
          {busy === "reading" ? "Reading…" : "Read description"}
        </button>
      </div>
      <Notice error={error} />

      {intake && (
        <div className="intake" aria-label="Assistant reading">
          <p>
            <strong>Assistant:</strong>{" "}
            {intake.status === "ready_to_confirm"
              ? "Everything needed was found. Please check the values."
              : intake.status === "needs_information"
                ? "Some values are missing — see the questions."
                : intake.status === "needs_garment"
                  ? "Which garment? Choose a draft below."
                  : "The description could not be read; please choose the draft and enter values."}
            {intake.provider && (
              <span className="muted"> ({intake.provider})</span>
            )}
          </p>
          {intake.image.received && (
            <p className="muted">{intake.image.note}</p>
          )}
          {intake.style_notes.length > 0 && (
            <p className="muted">
              Style cues: {intake.style_notes.map((n) => n.note).join("; ")}
            </p>
          )}
          {intake.questions.length > 0 && (
            <details className="questions" open={intake.questions.length <= 3}>
              <summary>
                {intake.questions.length === 1
                  ? "1 question"
                  : `${intake.questions.length} questions`}{" "}
                — answer them in the values below
              </summary>
              <ul aria-label="Questions">
                {intake.questions.map((q) => (
                  <li key={q} className="question">
                    {q}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      <label className="block">
        Garment draft
        <select value={draftId} onChange={(e) => choose(e.target.value)}>
          <option value="">— choose —</option>
          {intake?.draft &&
            !drafts.some((d) => d.draft_id === intake.draft!.draft_id) && (
              <option value={intake.draft.draft_id}>
                {intake.draft.display_name}{" "}
                {intake.draft.draft_id.startsWith("build:")
                  ? "(new design)"
                  : "(mixed)"}
              </option>
            )}
          {drafts.map((d) => (
            <option key={d.draft_id} value={d.draft_id}>
              {d.display_name}
              {d.status !== "approved" ? " (internal prototype)" : ""}
            </option>
          ))}
        </select>
      </label>

      {draft && (
        <>
          <div className="chosen-garment">
            {garmentsOf(draft.draft_id).map((id) => (
              <GarmentArt key={id} draftId={id} title={draft.display_name} />
            ))}
            <strong>{draft.display_name}</strong>
          </div>
          {draft.mixed_from && draft.mixed_from.length > 0 && (
            <div className="mixed" aria-label="Mixed garment">
              {draft.draft_id.startsWith("build:") ? (
                <p>
                  <strong>New design:</strong> no garment in the book matches,
                  so it is built from these drafting blocks. A pattern maker
                  must check the fit and the joins.
                </p>
              ) : (
                <p>
                  <strong>New combination:</strong> this garment is not in the
                  book as such, so it is made by mixing these drafts. A pattern
                  maker must check the joins.
                </p>
              )}
              <ul>
                {draft.mixed_from.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
              {(draft.checks ?? []).map((c) => (
                <p key={c} className="muted">
                  {c}
                </p>
              ))}
            </div>
          )}
          <p className="muted">
            {draft.description} Source: {draft.source}. Pieces:{" "}
            {draft.pieces.join(", ")}.
            {draft.status === "internal_prototype" &&
              " Internal prototype — not for production or cutting."}
          </p>
          <table className="values">
            <thead>
              <tr>
                <th>Value</th>
                <th>cm</th>
                <th>Where it came from</th>
              </tr>
            </thead>
            <tbody>
              {fields.map((f) => {
                const e = values[f.code];
                const p = fieldProblem(f, e);
                return (
                  <tr key={f.code}>
                    <td>
                      <label htmlFor={`v-${f.code}`}>{f.label}</label>
                      <div className="muted">
                        {f.help}
                        {f.range_mm
                          ? ` (${f.range_mm[0] / 10}–${f.range_mm[1] / 10} cm)`
                          : ""}
                      </div>
                    </td>
                    <td>
                      <input
                        id={`v-${f.code}`}
                        inputMode="decimal"
                        value={e?.text ?? ""}
                        aria-invalid={p !== null}
                        onChange={(ev) => {
                          setValues({
                            ...values,
                            [f.code]: {
                              text: ev.target.value,
                              origin: "manual",
                            },
                          });
                          setChecked(false);
                        }}
                      />
                      {p && <div className="issue">{p}</div>}
                    </td>
                    <td className="muted">
                      {e?.origin === "text"
                        ? `from your text: “${e.evidence}”`
                        : e?.origin === "example"
                          ? "book example"
                          : e
                            ? "entered"
                            : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {charts.length > 0 && (
            <label className="size-pick">
              Standard size:{" "}
              <select
                aria-label="Standard size"
                defaultValue=""
                onChange={(ev) => {
                  const [chartName, size] = ev.target.value.split("\u0000");
                  if (chartName && size) void fillFromSize(chartName, size);
                  ev.target.selectedIndex = 0;
                }}
              >
                <option value="">Fill measurements for a size…</option>
                {charts.map((ch) => (
                  <optgroup key={ch.name} label={ch.display_name}>
                    {ch.sizes.map((s) => (
                      <option key={`${ch.name}:${s}`} value={`${ch.name}\u0000${s}`}>
                        {s}
                        {s === ch.base_size ? " (base)" : ""}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {charts.map((ch) => (
                <button
                  key={ch.name}
                  type="button"
                  className="ghost"
                  disabled={generating}
                  onClick={() => void generateAllSizes(ch.name)}
                >
                  {generating
                    ? "Generating…"
                    : charts.length > 1
                      ? `Generate all ${ch.display_name} sizes`
                      : "Generate all sizes"}
                </button>
              ))}
            </label>
          )}
          <div className="actions">
            {savedForDraft.length > 0 && (
              <button type="button" className="ghost" onClick={fillFromProfile}>
                Fill from saved measurements ({savedForDraft.length})
              </button>
            )}
            <button type="button" className="ghost" onClick={() => void saveMeasurements()}>
              Save these measurements for this customer
            </button>
            {exampleOf(draft) && (
              <button type="button" className="ghost" onClick={useExample}>
                Fill with the book's example values
              </button>
            )}
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              disabled={problems.length > 0}
            />{" "}
            I have checked these values
          </label>
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={!checked || problems.length > 0 || busy !== ""}
              title={
                problems.length > 0
                  ? "Fill in every value first."
                  : !checked
                    ? "Confirm the values first."
                    : undefined
              }
              onClick={() => void makePattern()}
            >
              {busy === "drafting" ? "Drafting…" : "Draft pattern"}
            </button>
          </div>
        </>
      )}

      {result && (
        <div className="result" aria-label="Drafted pattern">
          <figure>
            <img
              alt="Drafted pattern preview"
              src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.svg)}`}
            />
            <figcaption className="muted">
              {result.report.notice}
              {result.recorded
                ? " — recorded kernel output of the book example (browser demo)."
                : ""}
            </figcaption>
          </figure>
          <table className="values">
            <thead>
              <tr>
                <th>Measure (sewing line)</th>
                <th>cm</th>
              </tr>
            </thead>
            <tbody>
              {result.report.measures.map((m) => (
                <tr key={m.code}>
                  <td>
                    {plain(m.piece)}: {plain(m.code)}
                  </td>
                  <td>{(m.length_mm / 10).toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.fit_notes && result.fit_notes.length > 0 && (
            <ul aria-label="Fit of the mixed parts" className="fit-notes">
              {result.fit_notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          {result.report.open_items.length > 0 && (
            <ul aria-label="Open items">
              {result.report.open_items.map((o) => (
                <li key={o}>{o}</li>
              ))}
            </ul>
          )}
          {!result.recorded && (
            <div className="actions">
              {result.display && draft && lastRequest && (
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  disabled={editing}
                >
                  Edit pattern
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  download(
                    `${fileName(result.draft_id)}.pattx`,
                    "application/vnd.pattern-cad.pattx+zip",
                    Uint8Array.from(atob(result.package.data_base64), (c) =>
                      c.charCodeAt(0),
                    ),
                  )
                }
              >
                Download pattern (.pattx)
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() =>
                  download(
                    `${fileName(result.draft_id)}.svg`,
                    "image/svg+xml",
                    result.svg,
                  )
                }
              >
                Download drawing (.svg)
              </button>
            </div>
          )}
        </div>
      )}
      {gradedSet && gradedSet.items.length > 0 && (
        <div className="graded-set" aria-label="Graded sizes">
          <h3>
            Graded set — {gradedSet.chart.display_name}
            {gradedSet.chart.status !== "verified" ? " (sample sizes, not verified)" : ""}
          </h3>
          <div className="graded-grid">
            {gradedSet.items.map((it) => (
              <figure key={it.size} className={it.ok ? "" : "failed"}>
                {it.ok && it.result ? (
                  <>
                    <img
                      alt={`Pattern in size ${it.size}`}
                      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(it.result.svg)}`}
                    />
                    <figcaption>
                      <span className="size">
                        {it.size}
                        {it.size === gradedSet.base_size ? " (base)" : ""}
                      </span>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() =>
                          download(
                            `${fileName(gradedSet.draft_id)}-${it.size}.pattx`,
                            "application/vnd.pattern-cad.pattx+zip",
                            Uint8Array.from(atob(it.result!.package.data_base64), (c) => c.charCodeAt(0)),
                          )
                        }
                      >
                        Download {it.size}
                      </button>
                    </figcaption>
                  </>
                ) : (
                  <figcaption className="muted">
                    {it.size}: {it.error ?? "could not draft"}
                  </figcaption>
                )}
              </figure>
            ))}
          </div>
        </div>
      )}
      {editing && result?.display && draft && lastRequest && (
        <PatternEditor
          projectId={projectId}
          workflow={workflow}
          draft={draft}
          request={lastRequest}
          initial={result}
          onClose={() => setEditing(false)}
        />
      )}
    </section>
  );
}
