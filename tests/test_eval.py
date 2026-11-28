import csv
from pathlib import Path
from runpy import run_path

import pytest

from tamra.llm import StudyDraft

SCRIPT = Path(__file__).resolve().parents[1] / "eval" / "run_extraction_eval.py"
runner = run_path(str(SCRIPT))
evaluate = runner["evaluate"]
read_gold = runner["read_gold"]


def test_scores_fields_and_design_confusion(tmp_path: Path) -> None:
    gold = tmp_path / "gold.csv"
    with gold.open("w", encoding="utf-8", newline="") as stream:
        csv.writer(stream).writerows(
            [
                ("abstract", "design", "population", "effect"),
                ("ข้อความ,\nภาษาไทย", "rct", "thai", "positive"),
                ("Test input", "animal", "non_human", "null"),
            ]
        )

    cases = read_gold(gold)
    assert cases[0].abstract == "ข้อความ,\nภาษาไทย"
    predictions = iter(
        [
            StudyDraft(
                design="animal",
                population="thai",
                effect="positive",
                country=None,
                n=None,
                outcome=None,
            ),
            StudyDraft(
                design=None,
                population="non_human",
                effect=None,
                country=None,
                n=None,
                outcome=None,
            ),
        ]
    )

    report = evaluate(cases, lambda _: next(predictions), offline=False)

    assert "| design | 0 | 2 | 0.0% |" in report
    assert "| population | 2 | 2 | 100.0% |" in report
    assert "| effect | 1 | 2 | 50.0% |" in report
    assert "| rct | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 |" in report
    assert "| animal | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |" in report


def test_empty_eval_does_not_call_extractor() -> None:
    def fail_if_called(_: str) -> StudyDraft:
        pytest.fail("An empty dataset must not call the extractor")

    report = evaluate([], fail_if_called, offline=True)

    assert "Human-labelled abstracts — 0" in report
    assert "Accuracy and design confusion counts are unavailable" in report
    assert "%" not in report


def test_gold_rejects_incomplete_labels(tmp_path: Path) -> None:
    gold = tmp_path / "gold.csv"
    gold.write_text(
        "abstract,design,population,effect\nTest input,rct,thai,\n",
        encoding="utf-8",
    )

    with pytest.raises(ValueError, match=r"gold\.csv:2: invalid effect"):
        read_gold(gold)
