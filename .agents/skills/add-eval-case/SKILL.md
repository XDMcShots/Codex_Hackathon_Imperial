---
name: add-eval-case
description: Append an independently human-labelled research abstract to Tamra's extraction gold set. Use when the user supplies or identifies a published abstract and confirms its design, population, and effect labels.
---

# Add an extraction eval case

1. Obtain the published abstract and the expert's confirmed labels for all three fields. If a label or the abstract is missing, ask for it before editing the gold set. Never use the extractor's output as a gold label. Use the abstract text the expert labelled.
2. Read `eval/gold.csv` and check whether the abstract is already present. If it is, report the existing case. If the supplied labels conflict with that case, ask which labels the expert confirms before changing it.
3. Append one row with Python's `csv.writer` using UTF-8 and `newline=""`. Preserve the existing header `abstract,design,population,effect` and field order. CSV quoting preserves commas, line breaks, and quotation marks in abstract text.
4. Use the exact labels defined by `Design`, `Population`, and `Effect` in `tamra/models.py`. The effect label `null` means a null finding. Abstracts without expert-confirmed labels belong outside the gold set.
5. Run `TAMRA_OFFLINE=1 python eval/run_extraction_eval.py` to validate and regenerate `eval/results.md`. The offline report measures canned extractor behavior. Run live only when the user requests it because live extraction sends abstracts to the configured model service.
