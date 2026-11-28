# HerbGrade prototype

HerbGrade takes the manuka honey model (one measurable marker compound, graded on every batch) and applies it to Thai herbs. It links Thai dishes to their herbs, the herbs to their compounds and lab evidence, and the resulting products to export markets.

This prototype is built from the Thai food datasets plus the Mahidol University PHARM database:

| File (in `data/raw/`) | Rows | How it is used |
| --- | --- | --- |
| `thai_food_plants_database.csv` | 70 plants | Compounds, ethnomedicinal uses, pharmacology, anti-inflammatory assays, antibacterial results on 4 strains, antiviral results, references |
| `thai_dish_filled_complete.csv` | 324 dishes | The working dish table: ingredients, course, province, region |
| `thai_dish.csv` | 325 rows | The original draft. Used to flag the 101 dishes whose ingredients, province or region were filled in later |
| `thai_dish_filled_complete_analysis_copy.csv` | 324 dishes | Checked automatically; it is byte-for-byte identical to the dish table, so it is not used |
| `pharm_profiles.jsonl` | 1,149 plants | Mahidol University PHARM database: Thai and English names, 109,301 biological-activity entries with reference counts, links to PHARM's article lists |
| `pharm_biological_activities.csv` | 109,301 rows | The same activities flattened; the build checks it matches the JSONL row for row |
| `pharm_errors.jsonl` | 0 rows | The collection log; empty means the export ran cleanly |

## Quick start

You need Python 3.9+ (standard library only). Node 18+ is only needed for the JavaScript tests.

```bash
python3 scripts/build_data.py            # CSVs -> app/data/*.json
python3 server.py                        # app + research API on http://localhost:8000
```

Optional, for AI reading of abstracts on the Research screen:

```bash
export ANTHROPIC_API_KEY=sk-ant-...      # then start server.py
```

No internet? `python3 server.py --fixtures` runs the Research screen on invented test papers (all titled "FIXTURE"), just to see how it works.

The app is plain HTML, CSS and JavaScript modules: no framework, no build step, no npm install. `server.py` uses only the Python standard library.

Run the tests:

```bash
python3 -m unittest discover -s tests    # data pipeline, PHARM ingest, research engine, server (76 tests)
node --test tests/js/*.test.mjs          # scoring, opportunity, grading, markets, research, every view (35 tests)
```

The npm script shortcuts (`npm run build:data`, `npm start`, `npm test`) run these same commands.

## Screens

The app opens on the **Opportunity Finder**.

1. **Opportunity Finder**: pick a health area (lungs, skin, gut and so on) and see which of the 1,149 PHARM plants look most promising as a graded product. The ranking weighs research depth, focus, breadth and food familiarity. You can shortlist plants, export the shortlist and send any plant straight to Research with a hypothesis filled in.
2. **Plant Atlas**: browse all 1,149 PHARM plants by Thai, English or Latin name. Each plant shows its research by health area, every listed activity with links to PHARM's references, and any safety topics.
3. **Herb Explorer**: all 70 plants. Filter by hero herbs, antibacterial 4/4, antiviral data, anti-inflammatory assay, marker or dish use. Search by name, Thai name, compound or use. Each plant shows the full evidence from the plants file, its references, and the dishes that use it.
4. **Dishes**: all 324 dishes. Filter by course, region and how herbs are linked. Each dish shows its ingredients, whether it was filled in after the draft, and its linked herbs with their evidence scores.
5. **Research**: pick a herb (or type anything, e.g. "black seed oil"), write a hypothesis ("manuka honey is good for the lungs"), and get a verdict weighed from published studies. See *Research engine* below.
6. **Potency Index**: ranks all 70 plants for a grading programme. Five sliders weight evidence, heritage, marker, supply and PHARM research depth.
7. **Grade a batch**: pick a hero herb, enter a lab result and see the grade and the consumer QR page.
8. **Market Matcher**: pick a herb and a product form to see the fit, regulatory route and evidence for 8 markets.
9. **Data quality**: what the build scripts found in the food datasets and the PHARM export.

## PHARM database: Atlas and Opportunity Finder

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
- The **Herb Explorer** shows each core herb's PHARM profile.
- The **Potency Index** gains a fifth component, research depth.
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

**5. Optional AI reading.** With `ANTHROPIC_API_KEY` set, Claude re-reads the top 30 abstracts to correct the design and direction calls. It then writes a plain-English answer with key findings, gaps and the study that would settle the question. Every citation is checked against the papers actually retrieved, and invented ids are dropped. The model can be changed with `HERBGRADE_LLM_MODEL`.

Export: copy a text summary, or download the papers as CSV or the full result as JSON. The last 8 searches are kept under "Recent".

**Limits.** It reads titles and abstracts, not full papers. Keyword classification is right most of the time but not always, which is what the "why" notes and the AI pass are for. A verdict is a starting point for review, not medical advice and not a substantiated health claim for a label.

Optional environment variables: `NCBI_API_KEY` (higher PubMed rate limit) and `HERBGRADE_CONTACT_EMAIL` (sent to PubMed and OpenAlex as a polite contact).

## Project layout

```
config/
  ingredient_rules.json   dish -> herb matching rules (direct, curry paste, typical recipe, plants-file mentions)
  plants_extra.json       English names, marker compounds, supply, hero flags for all 70 plants
  markets.json            Market Matcher rules and evidence
  grading.json            DEMO grade bands for the 5 hero herbs
  research_lexicon.json   hypothesis vocabulary: outcomes, claim words, extra subjects
  pharm_areas.json        PHARM activity -> health area, safety, non-medical and food patterns
  pharm_links.json        synonyms linking core herbs to PHARM records
server.py                 serves the app and the /api/research endpoint
research/                 research engine: sources, lexicon, classify, verdict, llm, cache, pipeline
data/raw/                 the four source CSVs, unchanged
scripts/build_data.py     cleans, joins and validates the data -> app/data/ (calls build_pharm.py)
scripts/build_pharm.py    PHARM ingest -> app/data/atlas.json, app/data/pharm/*.json, pharm_quality.json
app/
  index.html, css/styles.css
  data/                   generated JSON (rebuild after editing CSVs or config)
  js/main.js              app shell: hash router, event dispatch
  js/data.js              loads the JSON and builds lookup maps
  js/lib/                 pure logic: scoring.js, grading.js, markets.js, dom.js
  js/views/               one module per screen
tests/                    Python tests (pipeline, research, server), Node tests (logic, views)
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

  Inferred links can be switched off in the Herb Explorer and the Potency Index.
- Writes `quality.json`, which records gaps: 77 dishes list only "herbs", 180 dishes (mostly desserts) link to no herb, and supply data is missing for every plant.

## What is real and what is demo

- **Real:** everything taken from the four CSVs, the dish–herb links that come from named ingredients or the plants file, and the market figures in `config/markets.json`, each with a source link.
- **Judgement, to check:** the marker compound chosen for each plant (picked from the plants file's phytochemicals column), the curry paste and recipe expansions, and the market fit rules.
- **Demo only:** the grade bands in `config/grading.json`, the default lot result, and supply (set to 0.5 for every plant until real data is added).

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
