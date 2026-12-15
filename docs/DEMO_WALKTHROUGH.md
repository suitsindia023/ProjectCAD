# Pattern CAD — demo walkthrough

A five-minute tour of the main flow: describe a garment, let the AI pick the
nearest library pattern, fit it to a customer, and produce every size.

Status: working prototype. All drafts are `internal_prototype` and the size
charts are sample data — not for production cutting until a pattern maker has
reviewed them.

## Before you start

Run the app (workstation mode on one Windows computer):

1. Double-click `deploy/workstation/Start Pattern CAD (no Docker).cmd`.
2. Open http://127.0.0.1:8080 in a browser.

## The flow

### 1. Describe the garment
On the start page, create a project (this stands for one customer), then type a
plain-language description, for example:

> a loose A-line dress for a little girl

### 2. The AI picks the nearest pattern (RAG)
As you type, a **Nearest patterns** shortlist appears — the library patterns
closest in meaning to what you wrote, most similar first. It matches on meaning,
not just keywords, so "aline", "a-line" and "frocks" all find the right pattern.
Click the one you want; that selects it and shows its measurement fields.

### 3. Fit it to the customer (made-to-measure)
Three ways to fill the measurements:

- **Fill from saved measurements** — reuses the customer's measurements saved on
  this project, so you enter them once and apply them to any pattern.
- **Standard size** — pick a size (e.g. 8y) from a size chart and the
  measurements fill for that size.
- Type them in by hand.

Use **Save these measurements for this customer** to store what you entered, so
the next pattern you pick can reuse them.

### 4. Draft, review, edit
Click **Draft pattern**. The engine produces the actual pattern — pieces, curves,
darts, notches, seam allowances — with a preview and a measurements table. From
here you can **Edit pattern** to adjust points, and download the pattern
(`.pattx`) or the drawing (`.svg`).

### 5. Generate every size
Click **Generate all sizes**. In one action the engine drafts the garment at
every size in the chart and shows a grid — one real, downloadable pattern per
size. This is the "one design, the whole graded range" step.

## What is real vs. sample

- **Real and exact:** the geometry. Every pattern, in every size, is drafted by
  the deterministic engine from measurements — never a stretched image.
- **Sample, to be verified:** the size-chart increments (shipped `kids_frocks`
  chart is illustrative) and every draft, until a pattern maker signs off.

## What the AI does and does not do

The AI reads the request and picks or fills values. It never draws geometry
itself — the engine does that from the chosen values — so results stay precise
and repeatable, and a pattern maker verifies them.
