# Pattern CAD

**AI-assisted 2D garment pattern drafting. Describe a garment, enter body measurements, and get real sewing pattern pieces, not just a picture of the garment.**

![Status](https://img.shields.io/badge/status-working%20prototype-orange)
![Phase](https://img.shields.io/badge/phase-1%20foundation-blue)
![Rust](https://img.shields.io/badge/Rust-000000?logo=rust&logoColor=white)
![Python](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Tauri](https://img.shields.io/badge/Tauri-24C8DB?logo=tauri&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)

---

## What it is

Pattern CAD turns a plain-language request like *"a straight-leg trouser with a flat front"* plus your body measurements into actual 2D pattern pieces. Each piece has accurate dimensions, curves, darts, notches, seam allowances, and both cutting and sewing lines. You can download the result, edit it in the browser and export it for cutting.

Most "AI fashion" tools generate images. Pattern CAD generates **geometry you can cut fabric from**.

### Who it's for

- **Beginners** can describe a garment and get a pattern made to their exact size, without knowing how to draft.
- **Professional pattern makers** get a drafting assistant. It produces the first draft and handles the repetitive work, and they check and refine the result.

### What you can do

- **Find the nearest pattern from plain words.** A semantic picker (retrieval/RAG over the library) ranks the garments closest in meaning to your request — "a loose A-line dress for a little girl" finds the A-line frock — so you start from the closest existing block.
- **Make it to measure.** Save a customer's measurements once and reuse them across any pattern, or fill a pattern from a standard size.
- **Grade across sizes.** Produce one garment in a whole range of sizes at once, each a real pattern, not a stretched drawing.
- **Edit and check like a pattern maker.** In the browser editor: move points, measure distances and seam lengths, walk two seams to check they sew together, read and change seam allowances, see darts and notches with their sizes, lay the pieces on fabric to estimate cloth usage, and export to DXF for other CAD.

---

## How it works

```mermaid
flowchart LR
    A[Describe the garment<br/>text + optional photo] --> B[AI assistant<br/>picks a garment draft<br/>and reads the values you gave]
    B --> C[You check and confirm<br/>every measurement]
    C --> D[Rust drafting engine<br/>draws the pattern pieces]
    D --> E[Review and approve<br/>by a pattern maker]
    E --> F[Final pattern<br/>.pattx / SVG / DXF]
```

1. **Describe:** write what you want, and optionally add a reference photo for style cues.
2. **Pick the nearest pattern:** the assistant ranks the library by meaning and shows the closest garments to choose from (or composes a new design from blocks), and reads any values stated in your text.
3. **Set the size:** confirm each measurement, fill from a saved customer profile, or pick a standard size. Nothing is guessed or filled in silently.
4. **Draft:** a deterministic drafting engine written in Rust builds the pattern geometry — for one size or the whole graded range.
5. **Edit & review:** adjust and check the pattern in the browser editor (measure, walk seams, seam allowances, darts), and a pattern maker approves the result through the revision workflow.

### Design principles

- **The AI never draws geometry.** It only chooses a draft and quotes values from your request. All the shapes come from the Rust engine, so results are exact and repeatable.
- **Garments are data, not code.** Each garment is a small *draft* file, written in a purpose-built drafting language that works like a cutter drafting on paper: place points, measure from them, join them, and shape curves through them. Adding a garment means writing a draft file, not changing the platform.
- **Exact, repeatable results.** The engine uses unit-checked lengths in millimetres and plain arithmetic, so the same inputs give bit-identical output on every machine.
- **A person is always in the loop.** Drafting needs confirmed inputs, and pattern makers sign off on drafts and results.
- **Photos never set measurements.** A reference image only adds style cues.

---

## What's built so far

| Area | Highlights |
|---|---|
| **Drafting engine (Rust)** | Domain model with mm units and tolerance profiles; curves, offsets and loop validation; the draft language and its runtime; a safe pattern-recipe language; deterministic generation pipeline |
| **AI assistant** | Semantic pattern picker (local TF-IDF retrieval/RAG over the garment library) that ranks the nearest garment to a free-text request; a design builder that combines blocks (neckline, collar, sleeve, skirt, closure) into new designs |
| **Made-to-measure & grading** | Reusable per-customer measurement profiles; size charts that grade a garment across sizes; one-click "generate all sizes"; measurement registry, body profiles, style specs, block catalogue and alteration rules |
| **Pattern editor** | Move points (recorded and re-drafted by the engine); measure distances and seam lengths; walk seams to check they match; show and change seam allowances; show darts and notches with mouth width and length; undo/redo, atomic save and crash recovery |
| **File formats** | `.pattx` pattern package (writer and secure reader); DXF and neutral interchange export |
| **Web app (React + TypeScript)** | Guided flow: describe → nearest patterns → measurements/size → draft → pattern editor → approval. Also a CAD canvas, inspector and command palette |
| **Desktop app (Tauri)** | Native shell running the same Rust kernel |
| **API (Python + FastAPI)** | Garment draft catalogue, AI garment intake, pattern drafting endpoint, multi-tenant context and error contract |
| **Data and security** | PostgreSQL with row-level security per tenant, JSON Schema contracts and OpenAPI spec |
| **Deployment** | Docker Compose setup, a one-click Windows workstation launcher, and sharing online through Cloudflare Tunnel |

The first end-to-end slice is a **trouser** pattern, built and tested with synthetic data.

---

## Tech stack

- **Drafting kernel:** Rust (a workspace of focused crates such as `geometry`, `draft`, `generation`, `mtm`, `editor` and `interchange`)
- **Backend:** Python 3.13, FastAPI
- **Frontend:** React, TypeScript, Vite
- **Desktop:** Tauri
- **Database:** PostgreSQL (with row-level security)
- **Contracts:** JSON Schema, OpenAPI
- **Deployment:** Docker Compose, Cloudflare Tunnel
- **CI:** GitHub Actions

---

## Getting started

**Requirements:** Rust 1.97.1, Node 24.18.0, pnpm 11.21.0, Python 3.13 (versions are pinned).

```sh
make doctor       # check your toolchain versions
make bootstrap    # install project dependencies
make preflight    # format, lint, type-check, contract checks and tests
make dev          # start the API and the web app
make desktop-dev  # start the Tauri desktop app
```

**On Windows**, you can also use the launchers in `deploy/workstation/`:

- `Start Pattern CAD (no Docker).cmd`: runs the app locally
- `Share Pattern CAD online (Cloudflare).cmd`: shares your running copy through a Cloudflare Tunnel link

For a Docker-based install, see [`deploy/README.md`](deploy/README.md).

> The web app has a browser demo mode that replays recorded engine output, so you can explore the screens without running the server.

---

## Project structure

```
crates/          Rust drafting kernel (geometry, draft language, generation, MTM, editor, file formats)
apps/web/        React + TypeScript web app
apps/desktop/    Tauri desktop app
services/api/    FastAPI backend
migrations/      PostgreSQL schema with row-level security
contracts/       JSON Schemas and OpenAPI spec
fixtures/        Synthetic test data and garment drafts
deploy/          Docker, Windows launchers, Cloudflare sharing
docs/            Design docs, architecture decisions, governance
```

---

## Roadmap

- [x] Rust drafting kernel and draft language
- [x] Guided web workflow and CAD editor
- [x] First end-to-end garment (trouser, synthetic data)
- [x] DXF and `.pattx` export
- [x] Garment library (60+ drafts), plus combining parts (necklines, collars, sleeves, skirts, closures) into new designs
- [x] Semantic pattern picker (nearest-pattern retrieval from plain language)
- [x] Made-to-measure (reusable customer measurements) and grading across sizes
- [x] Editor tools: measure, walk seams, seam allowances (show & change), darts & notches
- [ ] Verified size charts set by a pattern maker (shipped charts are sample data)
- [ ] Editing darts and whole pieces (add / move / rotate) through the engine
- [x] Export to DXF from the web app (opens in Gerber, Optitex and other CAD)
- [x] Marker / lay planning with fabric-usage estimate (first-pass bounding-box lay)
- [ ] Connect a production AI provider (a deterministic mock is used for now)
- [ ] Image analysis for style cues from reference photos
- [ ] Learning from pattern-maker corrections, building a growing set of expert-verified patterns

---

## Documentation

- [Prompt to pattern](docs/drafting/PROMPT_TO_PATTERN.md): how a description becomes a pattern
- [Draft language](docs/drafting/DRAFT_LANGUAGE.md): the drafting language used to define garments
- [Architecture decisions](docs/adr/)
- [Governance](docs/governance/): authority order, decision, risk and review registers
- [Clean-room policy](docs/governance/CLEAN_ROOM_POLICY.md): Pattern CAD is developed independently. Existing commercial CAD tools are used only as references for file compatibility.

---
