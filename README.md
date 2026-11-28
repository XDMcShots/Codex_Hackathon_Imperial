# HepatoSense AI and HerbGrade

*Health Team 1 (Eu Jun, Pushkal, Swarit, Supasan) · Codex x TSIN Hackathon, Health & Wellness track · Imperial College London · 28 November 2026*

This workspace brings together two health research prototypes: HepatoSense AI explores liver fibrosis prediction, while HerbGrade helps producers and researchers assess Thai herbs, trace evidence and grade batches. Together, they connect the study of a health problem with the evaluation of local ingredients and the research needed to develop trusted products. Their shared focus is making evidence, limitations and next research steps visible; the integration does not establish that any herb treats liver fibrosis.

## Run both projects

Requires Node.js 20+ and Python 3.9 or later.

```sh
npm start
# HerbGrade: http://localhost:3000
# HepatoSense AI: http://localhost:3000/liver/
npm test
```

The launcher starts both backends. Use **Open liver research** and **Open HerbGrade** to move between the interfaces. Set `PORT`, `RESEARCH_PORT` or `PYTHON` to override defaults. Optional research credentials belong in `herbgrade/herbgrade/.env`. Charts in HepatoSense load Plotly from its CDN. `npm test` runs both projects’ JavaScript checks; Python checks are listed below.

## HepatoSense AI: liver fibrosis research

HepatoSense AI provides a research interface for exploring advanced liver fibrosis predictions and experiment results across discovery and external cohorts.

- `public/index.html`: interface and visualizations
- `server/index.js`: HTTP server, `/api/predict` and `/api/results`
- `server/inference.js`: JavaScript model inference and input validation
- `server/model.json`: exported trained regression/classification parameters
- `server/results.json`: actual experiment results and chart data
- `server/parity.json`: reference predictions for numerical parity tests
- `data/raw`: original research CSVs, ignored by Git; retained for provenance

Training used discovery-only preprocessing, nested GGT cross-fitting, and fold-local categorical-aware SMOTE (SMOTENC). The active classifier is logistic regression with estimated GGT. External cohorts are never resampled. Python training sources and legacy UI were moved out of this npm project to `/tmp/hepatosense-legacy` for recovery; the npm app requires none of them. This temporary archive is not durable training provenance.

China discovery n=540; Malaysia external n=147; India external n=97. Advanced fibrosis is S34 (F3–F4); S0_2 is F0–F2. Original source: https://github.com/chentianlu/LiveFbr and https://pmc.ncbi.nlm.nih.gov/articles/PMC7940822/ . No explicit dataset redistribution license was found.

Research prototype only. Estimated GGT adds no independent patient information. No Thai validation, diagnostic use, or safe test-omission claim. Conditional development CV does not fully nest regression model selection. SMOTE probabilities require further calibration. The interval uses a separate split-conformal model.

## HerbGrade: from Thai herbs to trusted products

> Manuka honey took 37 years to go from the first lab tests (1981) to a New Zealand government standard (2018), and manuka exports reached NZ$387m in 2024. Thailand has hundreds of herbs. Where's our manuka?

**Pitch deck:** [link to deck]

## The problem

Thai herbs have a long history in food and traditional medicine, and a large body of research, but the research is scattered across plant databases, papers and safety records.

- **Producers** can't easily tell which herb is worth developing, what the evidence really says, or how to show a buyer that every batch is consistent.
- **Thai universities** can't see which gaps in the research matter most commercially.

## Who it's for

- **Primary:** Thai herb producers and product developers.
- **Secondary:** Thai university and hospital research groups looking for research questions that matter.
- **Downstream:** buyers and consumers, who get a clearer and more transparent product story.

## The solution

For Thai herb producers who can't find or prove what their herbs are worth, HerbGrade maps the research, flags gaps for Thai universities and grades batches, so Thai herbs become trusted products.

The workflow has three steps:

| Step | What HerbGrade does |
| --- | --- |
| **Discover** | Ranks plants by research coverage in a health area and by how familiar they are in Thai food, and traces Thai dishes to their herbs |
| **Prove** | Shows curated evidence with its limitations and herb–drug interactions, and searches the literature to separate human, animal and lab evidence. Where evidence is thin, the gap is a ready-made research question a Thai university can take on |
| **Make** | Grades each batch against a measurable marker compound and produces a sample label, the way manuka honey is graded |

Opportunity scores show **where research exists**. They don't claim that a herb works.

## Run HerbGrade on its own

The combined launcher above runs both projects. To run only HerbGrade with Python 3.9 or later:

```sh
cd herbgrade/herbgrade
python3 server.py
```

Open http://localhost:8000. Use `python3 server.py --fixtures` for fictional offline research examples. Live literature searches work without an OpenAI key; adding a key enables optional AI analysis of abstracts.

## Try one batch

1. **Grade the honey.** The opening example is Krachai (fingerroot) honey containing 62 mg of panduratin A per kg of product, which gets the label **PA 50+**. Change the concentration to **49 mg/kg** and the label drops to **PA 20+**. These cutoffs are illustrative and need lab validation before they could be used to certify a product.
2. **Follow the evidence.** Open **Research** to search PubMed, Europe PMC, OpenAlex and ClinicalTrials.gov, and see which studies involved people, animals or lab assays. **Evidence** collects curated findings, their limitations and recorded herb–drug interactions.
3. **Find the next herb.** Use **Dishes** to trace a Thai recipe to its herbs, or **Plant atlas** to see which activities researchers have studied for a plant. **Opportunities** ranks plants by research coverage in a chosen health area.
4. **Explore a market.** In **Markets**, choose a herb and a product form to compare potential fit, along with the sources behind each market entry.

## Where the data comes from

| Source | What you can explore |
| --- | --- |
| Thai food plant and dish datasets | 70 core plants and 324 dishes. Dish links separate named ingredients from herbs inferred from a curry paste or a typical recipe. |
| Mahidol University's PHARM database | 1,149 plant profiles with biological activities and reference counts. The atlas uses these counts to show where research is concentrated. |
| Curated Thai traditional medicine evidence | 107 records covering studies, formulas, marker chemistry and interactions, each recorded with its limitations. |

## Impact

- **Producers** get from more than a thousand plants to a shortlist worth testing in one sitting, with evidence gaps and interaction risks shown next to each herb.
- **Universities** get research questions that a buyer is already waiting on.
- **Thailand:** every study that fills a gap raises the value of a Thai herb, the way testing raised manuka's.

**Pilot metrics:** time to reach a shortlist, number of batches graded, and number of research gaps taken up by universities.

## Scalability and long-term vision

HerbGrade grows by adding data, not by rebuilding: validated assays, supply data, regulatory data and market data. It starts with Thai herbs and can extend to other ingredients.

The long-term goal is an **open national database of Thailand's local produce, herbs and traditional medicine**. It would give the country a complete picture of what it grows, raise the perceived value of these products, and make the information accessible to producers, researchers and the public.

## Use of Codex

<!-- Fill in with real numbers from the repo before submitting -->
- [N] PRs, each one reviewed with Codex `/review`
- [N] Python and JavaScript tests, written with Codex
- [Parallel tasks, AGENTS.md, a notable `/review` catch, or an honest failure and how it was fixed]

## Limitations and next steps

- **Grade bands are demo values.** Marker assays and cutoffs need validation with a testing lab.
- **Data permissions** need checking before any commercial use.
- **The batch label code is decorative.** It is not a scannable QR code.
- **Next steps:** validate one marker assay with a lab, test the workflow with real producers, then add supply and regulatory data.

We're looking for one producer, one testing lab and one Thai university to pilot HerbGrade with.

## Working on the prototype

The full app lives in [`herbgrade/herbgrade/`](herbgrade/herbgrade/). The outer [`herbgrade/`](herbgrade/) directory also contains an earlier version. Run these commands **from the inner directory** to rebuild the data after editing a source file, or to run the tests. The JavaScript tests need Node.js 18 or later.

```sh
python3 scripts/build_data.py
python3 -m unittest discover -s tests
node --test tests/js/*.test.mjs
```

For source files, scoring rules, optional API settings and the project layout, see the [full prototype guide](herbgrade/herbgrade/README.md).

## Bringing the research together

HepatoSense AI starts with liver health data and asks how well a predictive model performs. HerbGrade starts with Thai ingredients and asks what evidence supports further research and consistent product development. Linking the interfaces gives the team a shared workspace for exploring these complementary questions while preserving each project's methods and limitations.

The next step is stronger validation on both sides: appropriate external evaluation for liver prediction, validated marker assays for herb grading, and research partnerships that can turn evidence gaps into focused studies. Together, the projects aim to make health research easier to inspect and translate into responsible, testable next steps.
