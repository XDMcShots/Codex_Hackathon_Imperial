"""Measure exact-match extraction accuracy against human-labelled abstracts."""

import csv
import os
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import get_args

from tamra.llm import StudyDraft, extract_study
from tamra.models import Design, Effect, Population

EVAL_DIR = Path(__file__).resolve().parent
LABELS = {
    "design": get_args(Design),
    "population": get_args(Population),
    "effect": get_args(Effect),
}
GOLD_COLUMNS = ("abstract", *LABELS)


@dataclass(frozen=True)
class GoldCase:
    abstract: str
    design: str
    population: str
    effect: str


def read_gold(path: Path) -> list[GoldCase]:
    """Validate the full CSV before sending any abstracts to the extractor."""
    cases = []
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        if reader.fieldnames != list(GOLD_COLUMNS):
            raise ValueError(f"{path}: expected columns {', '.join(GOLD_COLUMNS)}")
        for row in reader:
            location = f"{path}:{reader.line_num}"
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"{location}: expected {len(GOLD_COLUMNS)} columns")
            if not row["abstract"].strip():
                raise ValueError(f"{location}: abstract is required")
            for field, allowed in LABELS.items():
                if row[field] not in allowed:
                    raise ValueError(
                        f"{location}: invalid {field} label {row[field]!r}"
                    )
            cases.append(GoldCase(**row))
    return cases


def evaluate(
    cases: list[GoldCase],
    extractor: Callable[[str], StudyDraft],
    *,
    offline: bool,
) -> str:
    """Evaluate each abstract once and return the Markdown report."""
    mode = "Offline fixtures" if offline else "Live model"
    lines = [
        "# Extraction evaluation",
        "",
        f"Mode — {mode}",
        "",
        f"Human-labelled abstracts — {len(cases)}",
        "",
    ]
    if offline:
        lines += ["Offline results describe canned extractor behavior.", ""]
    if not cases:
        lines += [
            "Accuracy and design confusion counts are unavailable until gold labels are added."
        ]
        return "\n".join(lines) + "\n"

    correct = Counter[str]()
    design_counts = Counter[tuple[str, str]]()
    for case in cases:
        prediction = extractor(case.abstract)
        for field in LABELS:
            correct[field] += getattr(prediction, field) == getattr(case, field)
        design_counts[case.design, prediction.design or "Missing"] += 1

    lines += [
        "## Per-field accuracy",
        "",
        "Exact label matches divided by the number of abstracts. Missing predictions count as misses.",
        "",
        "| Field | Correct | Total | Accuracy |",
        "| --- | ---: | ---: | ---: |",
    ]
    for field in LABELS:
        lines.append(
            f"| {field} | {correct[field]} | {len(cases)} | {correct[field] / len(cases):.1%} |"
        )

    actual_designs = [
        design for design in LABELS["design"] if any(c.design == design for c in cases)
    ]
    predicted_designs = (*LABELS["design"], "Missing")
    lines += [
        "",
        "## Design confusion table",
        "",
        f"| Gold / Predicted | {' | '.join(predicted_designs)} |",
        f"| --- | {' | '.join('---:' for _ in predicted_designs)} |",
    ]
    for actual in actual_designs:
        counts = " | ".join(
            str(design_counts[actual, predicted]) for predicted in predicted_designs
        )
        lines.append(f"| {actual} | {counts} |")
    return "\n".join(lines) + "\n"


def main() -> None:
    offline = os.getenv("TAMRA_OFFLINE", "1") != "0"
    cases = read_gold(EVAL_DIR / "gold.csv")
    report = evaluate(
        cases,
        lambda abstract: extract_study(abstract, offline=offline),
        offline=offline,
    )
    (EVAL_DIR / "results.md").write_text(report, encoding="utf-8")
    print(report, end="")


if __name__ == "__main__":
    main()
