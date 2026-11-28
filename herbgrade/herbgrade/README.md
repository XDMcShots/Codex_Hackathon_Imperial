# HerbGrade prototype

HerbGrade explores whether a lot-by-lot marker grading approach, the manuka honey model, could help Thai herb products. It links Thai dishes to their herbs, candidate compounds and recorded evidence, checks what published research and running trials say, shows who is researching each herb, and gives early planning tools for batch checks and export markets. Candidate markers, scores and grade cutoffs are demo values that still need validation; the app does not certify products or prove health effects.

This prototype is built from the Thai food datasets, the Mahidol University PHARM database and a curated Thai traditional medicine evidence file:

| File (in `data/raw/`) | Rows | How it is used |
| --- | --- | --- |
| `thai_food_plants_database.csv` | 70 plants | Compounds, ethnomedicinal uses, pharmacology, anti-inflammatory assays, antibacterial results on 4 strains, antiviral results, references |
| `thai_dish_filled_complete.csv` | 324 dishes | The working dish table: ingredients, course, province, region |
| `thai_dish.csv` | 325 rows | The original draft. Used to flag the 101 dishes whose ingredients, province or region were filled in later |
| `thai_dish_filled_complete_analysis_copy.csv` | 324 dishes | Checked automatically; it is byte-for-byte identical to the dish table, so it is not used |
| `pharm_profiles.jsonl` | 1,149 plants | Mahidol University PHARM database: Thai and English names, 109,301 biological-activity entries with reference counts, links to PHARM's article lists |
| `pharm_biological_activities.csv` | 109,301 rows | The same activities flattened; the build checks it matches the JSONL row for row |
| `pharm_errors.jsonl` | 0 rows | The collection log; empty means the export ran cleanly |
| `thai_traditional_medicine_herb_evidence.csv` | 107 records | Hand-checked trials, formulas, marker chemistry, lab work and herb-drug or food-drug interactions, each with its limits. Powers the Evidence library, the interaction checker and the assay methods on Grade a batch |

## Quick start

You need Python 3.9+ (standard library only). Node 18+ is only needed for the JavaScript tests.

```bash
python3 scripts/build_data.py            # CSVs -> app/data/*.json
python3 server.py                        # app + research API on http://localhost:8000
```

Optional, for AI reading of abstracts on the Research screen. HerbGrade uses only the OpenAI API:

```bash
cp .env.example .env                     # then put your key in .env:
#   OPENAI_API_KEY=sk-...
#   OPENAI_MODEL=gpt-6.2-sol             # optional; gpt-6-luna is cheaper, gpt-6.2-astra stronger
python3 server.py
curl localhost:8000/api/ai/check         # {"ok": true, "model": ...} means the key works
```

`server.py` reads `.env` at start-up (real environment variables win). `.env` is git-ignored; never commit it. On the Research screen, *Search options* has a **Test the OpenAI key** button that makes the same check.

No internet? `python3 server.py --fixtures` runs the Research screen on invented test papers (all titled "FIXTURE"), just to see how it works.

The app is plain HTML, CSS and JavaScript modules: no framework, no build step, no npm install. `server.py` uses only the Python standard library.

Run the tests:

```bash
python3 -m unittest discover -s tests    # data pipeline, PHARM ingest, research engine, server (107 tests)
node --test tests/js/*.test.mjs          # scoring, opportunity, grading, markets, research, evidence, every view (52 tests)
```

The npm script shortcuts (`npm run build:data`, `npm start`, `npm test`) run these same commands.

## Screens

The left rail tells the story of a product in four numbered stages, with Thai labels under each screen. The app opens on **Grade a batch**, the face of the product.

**1 Grade**
- **Grade a batch** (home): pick a product, enter a lab result for one lot and watch the jar: its seal and the HPLC trace printed on its label update, and the band steps show "This batch falls here". Bands are lower-inclusive, upper-exclusive (for example `20 to <50 mg/kg`). The scan card uses honest demo states ("Not entered", "Not connected in prototype"), and a panel explains what a marker compound is and what the demo leaves out. Next-step cards lead to Research, Evidence and Markets for the same herb.

**2 Prove**
- **Research**: write a hypothesis ("manuka honey is good for the lungs") and get a verdict weighed from published studies. Under the verdict, **Who is researching** shows big tech, research companies, leading universities and research institutes working on the subject, the trials still running, and which organisations are behind the papers found. See *Research engine* below.
- **Evidence**: the curated Thai evidence library and the interaction checker. Every finding is shown next to its limits.

**3 Discover**
- **Opportunities**: a chromatogram of all PHARM research across 17 health areas. Click a peak to rank the 1,149 plants for that area. Each row shows the plant's research fingerprint, harm-research share, curated human studies and drug interactions.
- **Pilot shortlist** (was Potency index): compares the 70 core herbs for a possible grading pilot with a rough, adjustable planning score. Each row's bar shows the points each input adds. Missing supply data is left out and the other weights are rescaled. It is not a measure of potency, efficacy or quality.
- **Plant atlas**: all 1,149 PHARM plants, with research fingerprints, activities, safety topics and curated evidence.
- **Core herbs**: the 70 plants from the plants file, with compounds, lab evidence, a **research evidence map** (citations per topic), grouped citation lists with verified paper links where checked, dishes, PHARM research and curated evidence. Botanical names are set properly: genus and epithets italic, authors roman.
- **Dishes**: all 324 dishes with their ingredients and linked herbs.

**4 Sell**
- **Markets**: fit, regulatory route and evidence for 8 markets. Opens on the herb you came from.

**Data quality** reports what the build found in every source.

## Design

The look is taken from the subject: mo hom indigo (the ink and the rail), Sangkhalok celadon (the page), and turmeric as the single accent for what is selected or graded. Type is Bai Jamjuree for headings and numbers with Anuphan for text; both cover Thai and Latin script. The signature element is the **research fingerprint**, each plant's PHARM research drawn as a chromatogram trace in the same area order everywhere, so plants can be compared at a glance. `DESIGN.md` has the full plan and the review of generic defaults that shaped it. The layout works down to phone width, keyboard focus is always visible, and the one animation (the chromatogram drawing in) is off when the system asks for reduced motion. Fonts load from Google Fonts; offline, the app falls back to system fonts.

## PHARM database: Plant atlas and Opportunities

`scripts/build_pharm.py` runs as part of `build_data.py` and does the following:

- **Parses each profile heading**, for example "LEGUMINOSAE (FABACEAE) - MIMOSOIDEAE Leucaena leucocephala (Lam.) de Wit", into family, subfamily, Latin binomial and variety. It splits common names into Thai and English, with PHARM's preferred Thai name (marked `*`) first.
- **Maps all 3,142 activity names to 17 health areas** using patterns in `config/pharm_areas.json`. The area ids are the same ones the Research screen uses. About 88% of references map to an area or a known category (crop, insect or livestock study, food use, general mechanism). The unmapped remainder is listed on the Data quality screen so you can extend the patterns.
- **Flags safety topics**, such as teratogenic, hepatotoxic or drug interaction. Protective names (ANTI…, …INHIBITION) never count. Safety studies are kept out of the health-area totals, because a harm study is not evidence of benefit.
- **Links the 70 core herbs to PHARM** by Latin name, plus hand-checked synonyms in `config/pharm_links.json` (for example Ocimum sanctum = Ocimum tenuiflorum). A Thai-name fallback is used only when the genus also matches. 63 of the 70 link. Gnetum gnemon, Cratoxylum formosum and a few others aren't in PHARM.
- **Writes `app/data/atlas.json`** (one compact record per plant, 1.4 MB) plus `app/data/pharm/<record>.json` with each plant's full activity list, loaded only when you open that plant.

**Opportunity score** (0–100), per plant and health area:

| Part | Meaning | Default weight |
| --- | --- | --- |
| Research depth | PHARM references in this area, log scale against the most-researched plant | 45 |
| Focus | Share of the plant's health research in this area (25% or more = full marks) | 20 |
| Breadth | Number of different activities studied in this area | 15 |
| Food familiarity | 1 if eaten in Thai dishes, 0.8 if a core food herb, 0.5 if PHARM lists food or drink uses | 20 |

A **harm-research penalty** reduces the score by twice the share of the plant's research that is about harm, up to 50%. This uses the share, not the number of safety topics, because well-studied foods (ginger, turmeric) have many safety topics but a tiny share, while tobacco's research is dominated by toxicity.

The score measures how much research exists, not whether a plant works. PHARM counts studies of any design, mostly lab and animal work. Take the best candidates to the Research screen to see what human studies show.

PHARM also feeds the rest of the app:
- The **Core herbs** screen shows each core herb's PHARM profile.
- The **Pilot shortlist** includes research depth as one of its inputs.
- The **Research screen** accepts any of the 1,149 plants, including by Thai name ("กระชาย"). Its results include an "Already in the Mahidol PHARM database" card with the matching activities and links.

**Data use.** The PHARM data belongs to Mahidol University's Faculty of Pharmacy. Check its terms of use before any commercial use or redistribution of this export.

## Research engine

The Research screen answers questions like "is manuka honey good for the lungs?" from the published literature.

**1. Understand the question.** `config/research_lexicon.json` maps everyday words to search terms. For example "lungs" becomes lung, pulmonary, respiratory, asthma, cough, COPD and so on. It also tells a claim of benefit ("helps", "good for") from a claim of harm ("toxic", "bad for"). Herbs from the plants file are searched by English, Latin and Thai local names. Bee products (manuka, stingless bee honey, propolis, royal jelly) are defined in the lexicon. Anything else is searched as typed.

**2. Search four free, official APIs in parallel.** It uses APIs rather than scraping web pages: they're allowed, structured and stable.

| Source | What it adds |
| --- | --- |
| PubMed (NCBI E-utilities) | The reference index, with structured abstracts and publication types |
| Europe PMC | More abstracts, open-access flags, citation counts |
| OpenAlex | Broad coverage, including food-science and non-medical journals |
| ClinicalTrials.gov | Registered human trials, including ones still running |

Results are merged by PMID, DOI or title, and cached for 7 days in `.cache/research.sqlite`. Repeat searches are instant. If one source fails, the others still return and the failure is shown.

**3. Classify every paper**, with the reasons shown in the app under "Why it was classified this way":
- **Design**: meta-analysis, RCT, other human study, animal, lab, narrative review. Taken from publication types first, then text cues.
- **Direction**: supports, against, mixed or unclear. Read from conclusion sentences and from sentences that mention the outcome. Negation is handled, so "did not improve" counts as against.
- **Route**: eaten, applied (skin, mouth, nose), inhaled or lab only.
- **On topic**: whether it mentions both the subject and the outcome.

**4. Weigh the evidence.** Each on-topic study adds weight by design: meta-analysis 5, RCT 4, other human study 2.5, animal 1, lab 0.6. Narrative reviews add nothing. Human and lab evidence are kept apart, so lab-only support reads "Promising in the lab, unproven in people". Confidence is never rated above "moderate" for an automated reading. Caveats are added automatically, for example when most human studies applied the product to the skin while the claim is about eating it.

**5. Optional AI reading (OpenAI).** With `OPENAI_API_KEY` set, an OpenAI model (default `gpt-6.2-sol`, called through the Chat Completions API in JSON mode) re-reads the top 30 abstracts to correct the design and direction calls. It then writes a plain-English answer with key findings, gaps and the study that would settle the question. Every citation is checked against the papers actually retrieved, and invented ids are dropped. Change the model with `OPENAI_MODEL`. Point `OPENAI_BASE_URL` at an OpenAI-compatible endpoint (for example a company proxy) if needed, and set `OPENAI_ORG_ID` / `OPENAI_PROJECT_ID` to bill a specific organisation or project. Each search makes two model calls.

**6. Who is researching it.** Alongside the paper search, four more free lookups run in parallel (they are the "Who is researching it" option under *Search options*, on by default):

| Lookup | What it adds |
| --- | --- |
| OpenAlex works on the subject, grouped by author institution | How many works each institution has on the subject, all years |
| The same, from the start of the year two years ago | Which institutions are active now |
| The same, companies only (`authorships.institutions.type:company`) | Companies publishing on it, including ones not on the list |
| ClinicalTrials.gov trials of the subject that are recruiting, starting soon or running | Research under way now, with lead sponsors and collaborators |

Author affiliations on the retrieved papers (PubMed, Europe PMC, OpenAlex) are matched too, so each organisation shows how many of the papers in the search are its own, and papers carry organisation tags ("Show its papers here" filters the list). Names are sorted into **Big tech**, **Research companies** (pharma, herbal medicine makers, nutrition and consumer health, CROs), **Leading universities** (Thai universities flagged) and **Research institutes** by the patterns in `config/research_orgs.json`; edit that file to add organisations. Being listed means an organisation's people published on, or sponsor a running trial of, the subject. It says nothing about what they found and is not an endorsement. Counts roll several OpenAlex institutions into one organisation, so they are approximate.

Export: copy a text summary, or download the papers as CSV or the full result as JSON. The last 8 searches are kept under "Recent".

**Limits.** It reads titles and abstracts, not full papers. Keyword classification is right most of the time but not always, which is what the "why" notes and the AI pass are for. A verdict is a starting point for review, not medical advice and not a substantiated health claim for a label.

Optional environment variables: `NCBI_API_KEY` (higher PubMed rate limit) and `HERBGRADE_CONTACT_EMAIL` (sent to PubMed and OpenAlex as a polite contact).

## Project layout

```
config/
  ingredient_rules.json   dish -> herb matching rules (direct, curry paste, typical recipe, plants-file mentions)
  plants_extra.json       English names, marker compounds, supply, hero flags for all 70 plants
  markets.json            Markets rules and evidence
  grading.json            DEMO grade bands for the 5 hero herbs and plai balm
  research_lexicon.json   hypothesis vocabulary: outcomes, claim words, extra subjects
  pharm_areas.json        PHARM activity -> health area, safety, non-medical and food patterns
  pharm_links.json        synonyms linking core herbs to PHARM records
server.py                 serves the app, /api/research and /api/ai/check; reads .env
config/research_orgs.json organisations for "Who is researching": big tech, companies, universities, institutes
.env.example              OpenAI and contact settings to copy into .env (git-ignored)
research/                 research engine: sources, lexicon, classify, verdict, llm, cache, pipeline, orgs (who is researching)
data/raw/                 the source files, unchanged
scripts/build_data.py     cleans, joins and validates the data -> app/data/ (calls build_pharm.py)
scripts/build_pharm.py    PHARM ingest -> app/data/atlas.json, app/data/pharm/*.json, pharm_quality.json
scripts/build_evidence.py curated evidence ingest -> app/data/evidence.json (tiers, herb links, markers, interactions)
app/
  index.html, css/styles.css
  data/                   generated JSON (rebuild after editing CSVs or config)
  js/main.js              app shell: hash router, event dispatch
  js/data.js              loads the JSON and builds lookup maps
  js/lib/                 pure logic: scoring, grading, markets, opportunity, evidence, fingerprint (the chromatogram traces), dom
  js/views/               one module per screen
tests/                    Python tests (pipeline, research, server), Node tests (logic, views)
DESIGN.md                 the design plan, tokens and the review against generic defaults
tests/fixtures/           INVENTED API responses for offline tests; never real research
```

## How the data is joined

`scripts/build_data.py` does the following:

- Gives every plant a stable id from its binomial (for example `boesenbergia-rotunda`) and parses the evidence columns. **Evidence score** (0–7) = antibacterial strains positive (0–4) + 2 if there is antiviral data + 1 if there is an anti-inflammatory assay.
- Cleans the dishes. It merges `Northern`/`Southern` into `North`/`South`, gives the duplicate names Khao Mao and Roti separate ids, and compares each row with the draft to record which fields were filled in later.
- Links dishes to herbs from four sources, keeping the strongest when several apply:
  - `ingredient`: the herb is named in the ingredients (for example "lemongrass"). Rules keep kaffir lime apart from lime and holy basil apart from Thai basil. **195 links.**
  - `plant_db`: the plants file's own food-preparation text names the dish (for example nutmeg → "Mussaman"). **9 links.**
  - `paste`: *inferred.* A curry paste is expanded into its usual herbs. **193 links.**
  - `recipe`: *inferred.* The typical herbs of a dish whose ingredients just say "herbs" (for example Tom Yam). **31 links.**

  Inferred links can be switched off on Core herbs and the Pilot shortlist.
- Writes `quality.json`, which records gaps: 77 dishes list only "herbs", 180 dishes (mostly desserts) link to no herb, and supply data is missing for every plant.

## What is real and what is demo

- **Real:** everything taken from the four CSVs, the dish–herb links that come from named ingredients or the plants file, and the market figures in `config/markets.json`, each with a source link.
- **Judgement, to check:** the marker compound chosen for each plant (picked from the plants file's phytochemicals column), the curry paste and recipe expansions, and the market fit rules.
- **Demo only:** the grade bands in `config/grading.json` and the default lot result. Supply is unknown for every plant and is left out of the pilot shortlist score until real sourcing data is added.

The lab evidence is in-vitro and animal work from the cited studies, not clinical proof. The grade states a measured compound level, never a health effect.

## Common changes

| To… | Edit | Then |
| --- | --- | --- |
| Fix or add dishes | `data/raw/thai_dish_filled_complete.csv` | `python3 scripts/build_data.py` |
| Name the herbs behind a dish's "herbs" | `recipes` in `config/ingredient_rules.json` | rebuild |
| Add supply data | `"supply": 0.8` on a plant in `config/plants_extra.json` | rebuild |
| Change a herb's marker or hero status | `config/plants_extra.json` | rebuild |
| Set real grade bands | `config/grading.json` | rebuild |
| Update a market rule | `config/markets.json` | rebuild |
| Teach the Research screen a new body system or product | `config/research_lexicon.json` | rebuild |
| Map more PHARM activities to health areas | `config/pharm_areas.json` (see Data quality for the largest unmapped ones) | rebuild |
| Fix a core herb's PHARM link | `config/pharm_links.json` | rebuild |
| Refresh PHARM data | replace `data/raw/pharm_*.jsonl/.csv` with a new export | rebuild |
| Change how study types are weighted | `DESIGNS` in `research/classify.py` | restart server |
