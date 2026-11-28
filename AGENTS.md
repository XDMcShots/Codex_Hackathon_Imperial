# AGENTS.md: Tamra

Tamra is a hackathon prototype: an evidence engine for Thai herbs. It grades published evidence for a product claim by **strength** and by **Thai-population relevance**, recommends the next study, and matches it to a research partner. The full spec is in `SPEC.md`; read it before any task.

## Non-negotiables

- **The LLM never decides numbers or grades.** Grades, sample sizes, costs, claim tiers and partner rankings come from pure functions in `tamra/grading.py`, `gaps.py`, `stats.py` and `matching.py`. The LLM (`tamra/llm.py`) only parses questions, extracts study metadata and writes prose.
- **Never invent studies, compounds or URLs.** Data comes only from `data/*.csv` provided by humans. Mock data (partners, costs) must be labelled "Mock".
- **No medical or regulatory claims.** Claim tiers are illustrative. Always show: "Illustrative, not regulatory advice. Thai FDA review required."
- **Offline first.** Everything must run with `TAMRA_OFFLINE=1` (canned LLM fixtures). CI runs offline.
- Thai and English text must both render; keep Thai strings in UTF-8.

## Conventions

- Python 3.11, pydantic v2 models in `tamra/models.py`, type hints everywhere, ruff clean.
- Tests in `tests/` with pytest. Write the test before the logic for anything in `grading.py`, `gaps.py`, `stats.py` or `matching.py`.
- Small PRs, one job each. Run `ruff check . && pytest` before you finish.
- After finishing a task, append one row to `docs/codex-log.md`: `time | job | surface | model | outcome | human fix`.

## Commands

- Install: `pip install -e ".[dev]"`
- Test: `TAMRA_OFFLINE=1 pytest -q`
- UI: `streamlit run app/ui.py`
- API: `uvicorn api.main:app --reload`
- Eval: `python eval/run_extraction_eval.py`

## Done means

Tests pass offline, lint passes, the pandan demo question runs end to end, and the log row is added.
