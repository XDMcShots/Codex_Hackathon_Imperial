# Tamra · ตำรา

Tamra helps Thai herbal-product research teams inspect the evidence behind a product claim. An OEM researcher can see which preparation was tested, which outcome was measured and whether a study enrolled Thai participants. A lab reviewer can inspect the papers, record inclusion decisions and save a study brief with a mock partner match.

## Run the reviewer

From this checkout, use Python 3.11. Dependency installation needs internet access. The installed reviewer runs offline.

```sh
python3.11 -m venv .venv
. .venv/bin/activate
python -m pip install -e ".[dev]"
TAMRA_OFFLINE=1 streamlit run app/ui.py --server.address 127.0.0.1
```

Open [the local reviewer](http://127.0.0.1:8501). The first screen shows the pandan question. The examples also cover Thai input, fasting glucose and an herb without a matching study.

## Test the pandan flow

1. Start with **Can we say our pandan extract helps control blood sugar?** The report narrows the broad question to postprandial blood glucose. Both papers for that endpoint start pending. The grade is empty until a reviewer includes evidence.
2. Open the Thai crossover trial and the mouse study. Check the preparation, comparator, time points and direction of effect. Approve the metadata if it represents the paper accurately. A reviewer can record an exclusion reason for an unsuitable record. All sources and decisions stay visible.
3. If you approve both records, expect **C · Thai**. The positive result comes from the mouse study. The Thai trial tested a dried-leaf beverage and found no improvement in glucose regulation. Population relevance records who was studied. For these two results, Tamra proposes a review of formulations and endpoints before further recruitment. [Thai crossover trial](https://he01.tci-thaijo.org/index.php/JNAT/article/view/249738) · [mouse study](https://doi.org/10.1016/j.apjtb.2016.08.010)
4. Open the English and Thai brief tabs. Inspect the mock partners and cost/time bands, then approve the brief. Restart the app to check persistence. The fasting-glucose example opens a separate rat study for a different endpoint. [Fasting-glucose study](https://doi.org/10.1186/s12906-019-2627-0)
5. Try a turmeric question or an explicit glucose-raising claim. The prototype has no supporting grade for those questions. A draft can be previewed while evidence is pending. Final approval requires all sources for the selected endpoint to have a recorded review decision.

For a fresh test, set `TAMRA_STATE_DIR` to a new empty directory when launching the app. By default, Tamra saves local decisions in `data/reviews.json` and drafts and approved briefs in `data/briefs.json`. These files are excluded from Git. Run the prototype locally as a single-reviewer workspace.

Illustrative, not regulatory advice. Thai FDA review required.

## Data and decisions

The prototype includes six herbs and 38 phytochemical entries from the supplied 70-plant export. Some entries, including all three pandan entries, describe compound classes. Three source-linked pandan studies have study-level metadata. The remaining herbs demonstrate catalogue browsing and the no-evidence state. Six mock research partners provide illustrative capability, budget and time estimates. Full citations, extracted endpoints and the reasons for omitting ambiguous evidence are in the [data notes](data/README.md).

```mermaid
flowchart LR
    Q[Thai or English question] --> P[Parse herb and endpoint]
    C[Validated CSVs] --> E[Scoped evidence]
    P --> E
    R[Local expert decisions] --> E
    E --> G[Grade strength and relevance]
    G --> B[Choose design and sample size]
    B --> M[Rank mock partners]
    M --> T[Draft bilingual brief]
    T --> S[Save reviewed brief]
```

Grading, design selection, sample sizes, illustrative wording tiers and partner rankings use deterministic rules. Only the language adapter can call a model. The default adapter uses local fixtures. A reviewer who configures a live key can opt into a structured-output SDK call. See the [specification](SPEC.md) and [implementation plan](PLANS.md).

Two cases extend the specification's study-design table. Grade C with reviewed human evidence triggers a comparison of the existing endpoints and preparations. Grade B with Thai relevance proposes a confirmatory Thai trial. For a two-arm design, the default calculation requires 63 evaluable participants per arm. Allowing for 15% dropout gives 75 to recruit per arm, 150 in total. A single-arm pilot uses the specified fixed target of 30. Each estimate is for study planning.

## API and checks

```sh
TAMRA_OFFLINE=1 uvicorn api.main:app --host 127.0.0.1
ruff check .
TAMRA_OFFLINE=1 pytest -q
TAMRA_OFFLINE=1 pytest -q tests/test_rules.py --cov=tamra.grading --cov=tamra.gaps --cov=tamra.stats --cov=tamra.matching --cov-branch --cov-fail-under=90
TAMRA_OFFLINE=1 python -m scripts.smoke_llm
TAMRA_OFFLINE=1 python eval/run_extraction_eval.py
```

Open [interactive API documentation](http://127.0.0.1:8000/docs) after starting Uvicorn. `GET /herbs` lists the catalogue. `POST /query` accepts a JSON object with a `question` string. `POST /review/{study_id}` accepts the displayed candidate row. `POST /exclude/{study_id}` accepts the displayed row in `expected` and a nonempty `reason`. `POST /approve/{brief_id}` saves the reviewed brief. A stale snapshot or a pending source returns HTTP 409 when finalizing a draft.

The rule suite measures both line and branch coverage. The live SDK smoke script accepts `--live` with a configured `OPENAI_API_KEY` and optional `TAMRA_MODEL`. The offline tests exercise the SDK response schema using a local mock transport. The extraction evaluator currently has **0 independently labelled abstracts**. Accuracy is unmeasured. [Evaluation report](eval/results.md) · [Gold-set ticket](https://github.com/XDMcShots/Codex_Hackathon_Imperial/issues/8)

## Use of Codex

Eight implementation tickets correspond to eight single-job pull requests. Sol subagents handled source research, data import, API integration, UI and evaluation. Astra handled the deterministic rules and the language adapter. The release checks used the offline configuration. [Job log](docs/codex-log.md) · [GitHub tickets](https://github.com/XDMcShots/Codex_Hackathon_Imperial/issues?q=is%3Aissue%20Tamra%20in%3Atitle)

Release review found that a positive mouse study could produce a final pilot brief while a contrary Thai trial was still pending. The fix preserves draft previews and requires a decision on each matching source before finalizing a brief. The original plant export also had no study URLs. Following the evidence rules in AGENTS.md, the research job traced primary publications and queued them for local review. [Project instructions](AGENTS.md)

The next milestones are independent extraction labels, broader human-reviewed study coverage and expert review of the illustrative study-planning rules. More verified records can enter through the same CSV contracts. Long-term use as a shared research catalogue will also require reviewer identity and a shared approval store.
