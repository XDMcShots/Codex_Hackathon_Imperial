"""Deterministic grades for an herb and outcome's approved evidence."""

from collections.abc import Iterable
from dataclasses import dataclass

from tamra.models import Study

_STRENGTHS = ("A", "B", "C", "D", "Tradition")
_DESIGN_STRENGTH = {
    "rct": "A",
    "meta_analysis": "A",
    "human_pilot": "B",
    "human_observational": "B",
    "animal": "C",
    "in_vitro": "D",
    "traditional_text": "Tradition",
}
_HUMAN_DESIGNS = {"meta_analysis", "rct", "human_pilot", "human_observational"}
_POPULATIONS = {
    "thai": "Thai",
    "asian_other": "Asian",
    "western": "Western",
    "mixed": "Western",
}
_RELEVANCES = ("Thai", "Asian", "Western", "Non-human")


@dataclass(frozen=True)
class Grade:
    strength: str | None
    relevance: str
    conflicting: bool


def study_strength(study: Study) -> str | None:
    """Human designs require a human population to support an A or B grade."""
    if study.design in _HUMAN_DESIGNS and study.population == "non_human":
        return None
    return _DESIGN_STRENGTH[study.design]


def study_relevance(study: Study) -> str:
    if study.design in _HUMAN_DESIGNS:
        return _POPULATIONS.get(study.population, "Non-human")
    return "Non-human"


def grade_claim(studies: Iterable[Study]) -> Grade:
    """Grade one herb/outcome pair. Relevance considers every approved human study."""
    effects: dict[str, set[str]] = {}
    relevances = {"Non-human"}
    for study in studies:
        if study.approved:
            relevances.add(study_relevance(study))
            strength = study_strength(study)
            if strength is not None:
                effects.setdefault(strength, set()).add(study.effect)

    relevance = next(label for label in _RELEVANCES if label in relevances)
    for index, strength in enumerate(_STRENGTHS):
        outcomes = effects.get(strength, set())
        if "positive" in outcomes:
            conflicting = len(outcomes) > 1
            if conflicting:
                strength = _STRENGTHS[min(index + 1, len(_STRENGTHS) - 1)]
            return Grade(strength, relevance, conflicting)
    return Grade(None, relevance, False)
