# Tamra (ตำรา): Thai herb evidence engine. Build spec + Codex jobs

> Working name, placeholder. Code freeze is **17:30**; this plan starts at **14:40**.

## 1. One-line pitch
An AI evidence engine that tells a Thai herbal-product maker **what the evidence for a claim actually is, and whether it's backed in Thai people**. It also tells them **which study would close the gap and which lab can run it**. Every approved study grows a Thai-herb, Thai-population research database.

## 2. The demo loop (the only thing that must work)
For **one hero herb** (default: pandan; swap if the dataset favours another):

1. **Ask.** An OEM user types: *"Can we say our pandan extract helps control blood sugar?"* (Thai or English).
2. **Parse.** The LLM turns it into `{herb, product_type, outcome}` (structured output).
3. **Compounds.** The app shows the herb's compounds from the teammate's dataset.
4. **Evidence map.** The app lists matching studies. **Deterministic rules** give each claim two grades:
   - **Strength:** A / B / C / D / Tradition
   - **Thai relevance:** Thai / Asian / Western / Non-human
5. **Gap + claim tier.** For example: *"Grade C, no human data in Thais. Defensible today: traditional-use wording only."* The claim tier is illustrative and comes with a "Thai FDA review required" notice.
6. **Study brief.** The app recommends a design for the missing rung, with a deterministic sample-size calculation and a cost/time band. The LLM writes the protocol prose in Thai and English.
7. **Match.** The app ranks research partners from a mock capability list.
8. **Approve.** An expert clicks Approve or Edit. The brief is saved, and in the pitch completed studies feed back into the database.

**Stretch goals, only if the loop is done by 16:30:**
- **Ingest.** Paste a new abstract; the LLM extracts its metadata and the study appears in the map after approval. This is the "collate all Thai research" engine.
- A second herb, added by data only, to show the engine is reusable.

## 3. Architecture
```
data/*.csv ──> tamra/data.py (load + validate, pydantic)
                    │
   tamra/grading.py  (pure, deterministic: strength, relevance, claim grade)
   tamra/gaps.py     (gap → next study design, claim tier)
   tamra/stats.py    (sample size, cost/time bands)
   tamra/matching.py (partner ranking)
   tamra/llm.py      (parse_question, extract_study, draft_protocol; JSON schema; offline mock mode)
                    │
   tamra/pipeline.py (run_query(question) -> EvidenceReport)
                    │
   api/main.py (FastAPI)   app/ui.py (Streamlit; calls pipeline directly)
   eval/ (extraction eval + gold labels)   tests/ (pytest)
```
**Stack:**
- Python 3.11, pydantic v2, FastAPI, Streamlit, pytest, ruff.
- OpenAI API through the `openai` SDK; set the model with the `TAMRA_MODEL` env var.
- `TAMRA_OFFLINE=1` uses canned LLM responses so the demo and CI never depend on the network.

**Rule:** the LLM never assigns a grade, sample size, cost or claim tier. It parses, extracts and writes prose only.

## 4. Data contracts (CSV in `data/`)
Export a **subset** from the teammate's database: 5–8 herbs, about 25–40 studies.

**`herbs.csv`:** `herb_id, name_en, name_th, scientific_name, part_used, traditional_uses`

**`compounds.csv`:** `herb_id, compound, compound_class, concentration, unit, source_url`

**`studies.csv`:** `study_id, herb_id, compound (optional), outcome, design, population, country, n, effect, year, title, url, approved`
- `design` ∈ `meta_analysis | rct | human_observational | human_pilot | animal | in_vitro | traditional_text`
- `population` ∈ `thai | asian_other | western | mixed | non_human`
- `effect` ∈ `positive | null | negative | mixed`

**`partners.csv`:** mock university, hospital and lab capabilities. Label it **mock** in the UI.
- Columns: `partner_id, name, type, capabilities, region, cost_band_thb, typical_weeks`
- `capabilities` is semicolon-separated: `phytochemical_assay; in_vitro_bioassay; animal_study; clinical_trial_unit; thai_cohort_access; dermal_irritation; sensory_panel`

**`claim_tiers.csv`:** illustrative mapping from grade to allowed wording (`traditional_use_only | general_wellbeing | structure_function | not_supported`), with a disclaimer column.

**Hard rule:** every study row has a real `url`. No invented studies. Mock data (partners, costs) is marked mock.

## 5. Deterministic rules (put these in `grading.py` and test every branch)

**Strength, per study (from `design`):**
- `meta_analysis` or `rct` in humans → **A**
- `human_pilot` or `human_observational` → **B**
- `animal` → **C**
- `in_vitro` → **D**
- `traditional_text` → **Tradition**

**Claim strength** (herb + outcome): the best grade backed by at least one `positive` study. If any study at that same grade is `null`, `negative` or `mixed`, downgrade one level and flag *"conflicting evidence"*.

**Thai relevance** (herb + outcome), checked in this order:
- **Thai** if there is at least one human study with `population = thai`
- otherwise **Asian** if `asian_other`
- otherwise **Western** if `western` or `mixed`
- otherwise **Non-human**

**Gap → next study** (`gaps.py`):

| Current state | Recommended next study |
|---|---|
| Tradition or D only | in vitro bioassay + phytochemical standardisation |
| C (animal), no human data | human pilot (single-arm or small RCT) |
| A/B, but Western/Asian only | **Thai bridging study** (RCT in Thai adults) |
| A + Thai | no study needed; recommend a product-standardisation assay |

**Sample size** (`stats.py`): two-arm comparison of means, α = 0.05, power 0.8.
- n per arm = ⌈2·(1.96+0.84)²/d²⌉, where d is the effect size (default 0.5, giving 63 per arm). Add 15% dropout.
- Single-arm pilot: a fixed 30.
- Cost/time come from the matched partner's band.

**Claim tier:** look up `claim_tiers.csv` by (strength, relevance). Always show *"Illustrative, not regulatory advice. Thai FDA review required."*

**Partner match:** filter on the required capability (and `thai_cohort_access` for bridging studies), then rank by number of capabilities covered, then by cost.

## 6. Codex jobs
Each job is written as a ready-to-paste Codex prompt (goal, context, constraints, done when). Run jobs 1–5 in **parallel** (one per person, via cloud tasks or worktrees). Use **Sol** for routine jobs and **Astra** for jobs 2 and 4. Every job goes in as a PR and gets a `/review` before merge. After each job, log a line in `docs/codex-log.md`.

### Job 0: Scaffold (one person, 14:40–14:55, Plan mode first)
> **Goal:** Scaffold the Tamra repo per SPEC.md §3.
> **Context:** read SPEC.md and AGENTS.md.
> **Constraints:**
> - Python 3.11; set up pyproject (with pydantic, fastapi, uvicorn, streamlit, openai, pytest, ruff).
> - Create empty modules with docstrings and type signatures for every function named in SPEC §3, plus pydantic models for every CSV in §4 and for `EvidenceReport`.
> - Add a GitHub Actions workflow that runs ruff + pytest with `TAMRA_OFFLINE=1`.
> - Add `docs/codex-log.md` with the header `time | job | surface | model | outcome | human fix`.
> - Add `PLANS.md` from your plan.
>
> **Done when:** `pytest` runs green (with placeholder tests), CI passes, and the README has run instructions.

### Job 1: Data layer + seed data (data person + agricultural PhD)
> **Goal:** Implement `tamra/data.py`: load and validate all CSVs in `data/` into pydantic models, with clear errors on bad enum values, missing urls or unknown herb_ids.
> **Context:** SPEC §4. The PhD supplies the herb, compound and study subset, exported from their database as CSV.
> **Constraints:**
> - Generate `partners.csv` (6–8 rows, names prefixed "Mock") and `claim_tiers.csv` (one row for each of the 20 strength×relevance combinations).
> - **Do not invent studies:** only rows the human provides.
> - Write a script `scripts/import_herbdb.py` that maps the teammate's export columns to our schema. Ask the human which columns map where.
>
> **Done when:** tests cover a valid load and three invalid cases, and `python -m tamra.data` prints counts per table.

### Job 2: Grading + gaps + stats (logic person, Astra)
> **Goal:** Implement `grading.py`, `gaps.py`, `stats.py` and `matching.py` exactly per SPEC §5.
> **Constraints:**
> - Pure functions; no LLM, no I/O.
> - Write the tests **first**: at least one test per rule branch, including conflicting evidence, Thai vs Asian precedence, every gap row, sample-size values (d = 0.5 gives 63 per arm before dropout) and the partner tie-break.
>
> **Done when:** all branches are covered (`pytest --cov` reports ≥90% on these modules) and `/review` finds no logic issues.

### Job 3: Pipeline + API (backend person)
> **Goal:** Implement `tamra/pipeline.py` with `run_query(question: str) -> EvidenceReport`, chaining parse → compounds → studies → grades → gap → study brief → partner match → claim tier. Expose it in FastAPI as `POST /query`, `POST /approve/{brief_id}` (stores to `data/briefs.json`) and `GET /herbs`.
> **Constraints:**
> - Works fully with `TAMRA_OFFLINE=1`.
> - If the herb or outcome isn't found, return a clear "no evidence in database" report. Never let the LLM fill the gap.
>
> **Done when:** an integration test runs the pandan question offline end to end, checks the expected grade and gap, and passes.

### Job 4: LLM layer (LLM person, Astra)
> **Goal:** Implement `tamra/llm.py`:
> - `parse_question(q) -> ParsedQuery`: herb is matched against the herb list in Thai or English, plus product_type and outcome.
> - `extract_study(abstract) -> StudyDraft`: design, population, country, n, effect, outcome.
> - `draft_protocol(gap, sample_size, partner) -> ProtocolText`: Thai + English, about 150 words each.
>
> **Constraints:**
> - Use structured outputs / JSON schema.
> - Temperature is low.
> - Use the offline mode with canned fixtures for each function.
> - The prompt for `draft_protocol` must forbid changing numbers; the numbers are passed in and echoed. Add a post-check that every number in the output appears in the inputs, and reject the draft otherwise.
>
> **Done when:** unit tests pass offline and a live smoke test script runs once.

### Job 5: UI (frontend person)
> **Goal:** Build a Streamlit `app/ui.py` that shows the §2 demo loop on one page:
> 1. A question box with example chips for pandan and one other herb.
> 2. A compounds table.
> 3. An evidence map: a table of studies with strength and Thai-relevance badges plus links.
> 4. A large "Claim grade: C · Non-human" card with the gap text and an illustrative claim tier plus disclaimer.
> 5. A study brief card (design, n, cost/time, matched partner marked Mock, Thai/English protocol tabs).
> 6. An Approve button.
>
> **Constraints:** calls `tamra.pipeline` directly. Thai font renders correctly. Uses an offline toggle in the sidebar.
>
> **Done when:** the pandan flow runs with no errors offline, and screenshots are saved to `docs/screens/`.

### Job 6: Eval (after jobs 1 and 4 merge, around 16:00)
> **Goal:** Build `eval/run_extraction_eval.py`, which runs `extract_study` over `eval/gold.csv` (15–20 abstracts the PhD labelled with design, population and effect). It reports per-field accuracy plus a confusion table for `design`, and writes `eval/results.md`.
> **Constraints:** add a Codex **skill** `.agents/skills/add-eval-case/SKILL.md` that appends a labelled abstract to `gold.csv` in the right format.
>
> **Done when:** `results.md` shows numbers (honest ones, even if imperfect) that we quote in the deck.

### Job 7: Polish (16:30–17:10)
> `/review` sweep over main. Finish the README:
> - problem, users, architecture diagram (mermaid), how to run, eval results;
> - a **Use of Codex** section (link codex-log, PR count, one `/review` catch, one failure and the AGENTS.md fix);
> - limitations, future direction (full Thai research collation hub).
>
> Fix lint. Tag `v0.1-demo`.

## 7. Timeline and owners (adjust names)
| Time | Who | What |
|---|---|---|
| 14:40–14:55 | A | Job 0 scaffold. Meanwhile, the PhD exports the subset and picks the hero herb; others read SPEC |
| 14:55–16:10 | A: Job 3 · B: Job 2 · C: Job 4 · D: Job 5 · PhD: Job 1 data + gold labels | Parallel PRs, each `/review`ed |
| 16:10–16:30 | all | Integrate; **pandan happy path end to end**; Job 6 eval |
| 16:30–16:50 | all | **Feature freeze.** Record a 60–90 s backup demo video. Job 7 |
| 16:50–17:20 | pitch lead + 1 | Finish the deck (pitch draft provided separately) and drop in eval numbers + Codex stats |
| 17:20–17:30 | A | Final push, tag, submit deck + repo link |

**Cut order if late:**
1. Ingest stretch
2. FastAPI (Streamlit alone is fine)
3. Thai protocol tab
4. Live LLM (run offline fixtures and say so)

**Never cut:** the deterministic grades, the tests, the eval number, `codex-log.md`.

## 8. What maps to the seven required items
| Item | Deck | Repo |
|---|---|---|
| Problem | Slide 1–2 | README §Problem |
| Target users | Slide 3 (OEM R&D/regulatory lead; university and hospital labs) | README §Users |
| Solution | Slide 4 | README §How it works |
| Working prototype | Live demo + video | `app/`, run instructions |
| Use of Codex | Slide 7 | README §Use of Codex, `docs/codex-log.md`, PRs, AGENTS.md, skill |
| Impact | Slide 8 | README §Impact |
| Scalability | Slide 9 (collation engine → national hub) | README §Future |