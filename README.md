# HerbGrade

*Codex Hackathon · Imperial College London · 28 November 2026*

What would a batch grade on a jar of Thai herbal honey tell you? HerbGrade starts with one measurement, the concentration of a marker compound in a product lot. It shows where that lot falls on a sample label, then lets you follow the herb into Thai recipes, published studies and potential export markets.

## Run the demo

From the repository root, start the full prototype with Python 3.9 or later. The datasets are already built, and the server uses the Python standard library.

```sh
cd herbgrade/herbgrade
python3 server.py
```

Open [localhost:8000](http://localhost:8000). The app starts on **Grade a batch**. For a demo without live literature searches, start the server with `python3 server.py --fixtures`. Research results in that mode are fictional examples. Live searches work without an OpenAI key. A key enables optional AI analysis of abstracts.

## Try one batch

1. **Grade the honey.** The opening example is Krachai (fingerroot) honey with 62 mg of panduratin A per kg of product. Its label reads **PA 50+**. Change the concentration to **49 mg/kg** and the label moves to **PA 20+**. These illustrative cutoffs show how a batch label works. They still need lab validation before anyone could use them to certify a product.
2. **Follow the evidence.** Open **Research** to search PubMed, Europe PMC, OpenAlex and ClinicalTrials.gov. Inspect the studies behind a result and see which involved people, animals or lab assays. **Evidence** brings together curated findings, their limitations and recorded herb–drug interactions.
3. **Find the next herb.** Use **Dishes** to trace a Thai recipe to its herbs, or **Plant atlas** to see which activities researchers have studied for a plant. **Opportunities** ranks plants by research coverage in a selected health area.
4. **Explore a market.** In **Markets**, choose the herb and its product form to compare potential fit and the sources behind each market entry.

## Where the data comes from

| Source | What you can explore |
| --- | --- |
| Thai food plant and dish datasets | 70 core plants and 324 dishes. Dish links distinguish named ingredients from herbs inferred from a curry paste or typical recipe. |
| Mahidol University’s PHARM database | 1,149 plant profiles with biological activities and reference counts. The atlas uses these counts to show where research is concentrated. |
| Curated Thai traditional medicine evidence | 107 records covering studies, formulas, marker chemistry and interactions, with limits recorded alongside each finding. |

## Working on the prototype

The full app lives in [`herbgrade/herbgrade/`](herbgrade/herbgrade/). The outer [`herbgrade/`](herbgrade/) directory also contains an earlier version. Run these commands **from the inner directory** to rebuild the data after editing a source file or to run the tests. The JavaScript tests require Node.js 18 or later.

```sh
python3 scripts/build_data.py
python3 -m unittest discover -s tests
node --test tests/js/*.test.mjs
```

For source files, scoring rules, optional API settings and the project layout, see the [full prototype guide](herbgrade/herbgrade/README.md).
