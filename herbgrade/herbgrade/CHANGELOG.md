# Changelog

## 0.5.0 (28 November 2026)

### Merged from the teammate branch (`herbgrade_supasaon`, feature/nutrition-prototype-2)
Their changes were made on the 0.2 code; they are carried into 0.5 and adapted to the 0.4 design and data.
- **Product framing.** HerbGrade is described as an exploratory lot-by-lot marker and research workflow. Candidate compounds, scores, thresholds and supply estimates are labelled as needing validation (rail note, README, `config/plants_extra.json`).
- **Pilot shortlist** replaces Potency index. Plain descriptions of each input (study signals, food use, candidate compound, supply data), an explainer on how to read the score, a contribution bar per row with a colour key, and points-based weights. Unknown supply is excluded and the other weights renormalised, instead of assuming 0.5. The 0.4 PHARM research-depth input is kept as a fifth input.
- **Batch grading wording.** An explainer on marker compounds and what the demo leaves out; honest demo states ("Not entered", "Not connected in prototype"); band steps with "This batch falls here"; lower-inclusive, upper-exclusive band labels (`20 to <50 mg/kg`). These sit on the 0.4 jar design.
- **Research evidence map.** `scripts/build_data.py` keeps citations grouped by topic (`referenceGroups`). Core herb pages show a spider map of citations per topic (coverage, not strength) and grouped citation lists.
- **Verified paper links** for three lemongrass references (Oladeji et al. 2019, Subramaniam, Yew & Sivasamugham 2020, Rosmalena et al. 2019). All other author-year references are marked "Paper link not verified yet".
- **Botanical-name typography.** Genus, species and infraspecific epithets italic; author citations and the hybrid sign roman. Used on Core herbs, Plant atlas and Grade a batch. Author strings are kept as given; they have not been audited against IPNI.

### New in 0.5
- **Flow.** The app opens on Grade a batch. The rail runs 1 Grade, 2 Prove (Research, Evidence), 3 Discover (Opportunities, Pilot shortlist, Plant atlas, Core herbs, Dishes), 4 Sell (Markets). Next-step cards link Grade, Research, Evidence and Markets for the same herb, and Markets opens on the herb you came from.
- **Who is researching it** on the Research screen: big tech, research companies, leading universities and research institutes working on the subject (OpenAlex grouped counts, all years and recent), companies publishing on it, trials still running with their sponsors and collaborators (ClinicalTrials.gov), and organisation tags on the papers found. New `research/orgs.py`, `config/research_orgs.json`, `app/js/lib/landscape.js`.
- Fixture results are flagged (`"fixture": true`) and the app shows a test-data banner.
- Tests: 107 Python, 52 JavaScript.

## 0.4.0
Redesign (mo hom indigo, celadon, turmeric; research fingerprint), curated Thai evidence library and interaction checker, OpenAI-only setup with `.env` and `/api/ai/check`.
