"""Study recommendations and illustrative claim wording."""

from collections.abc import Iterable
from dataclasses import dataclass

from tamra.models import CLAIM_DISCLAIMER, ClaimTier

DISCLAIMER = CLAIM_DISCLAIMER


@dataclass(frozen=True)
class Gap:
    design: str
    description: str
    required: tuple[str, ...]
    preferred: tuple[str, ...] = ()


def recommend_study(strength: str | None, relevance: str) -> Gap | None:
    if strength is None:
        return None
    if strength in {"Tradition", "D"}:
        return Gap(
            "bioassay",
            "In vitro bioassay with phytochemical standardisation.",
            ("in_vitro_bioassay",),
            ("phytochemical_assay",),
        )
    if strength == "C" and relevance in {"Thai", "Asian", "Western"}:
        return Gap(
            "evidence_review",
            "Review endpoints, formulations and existing human findings with a clinical "
            "research unit before proposing another study.",
            ("clinical_trial_unit",),
        )
    if strength == "C" and relevance == "Non-human":
        return Gap(
            "human_pilot", "Single-arm human pilot study.", ("clinical_trial_unit",)
        )
    if strength in {"A", "B"} and relevance in {"Western", "Asian"}:
        return Gap(
            "thai_bridging_rct",
            "Thai bridging study in a randomised trial of Thai adults.",
            ("clinical_trial_unit", "thai_cohort_access"),
        )
    if strength == "B" and relevance == "Thai":
        return Gap(
            "thai_confirmatory_rct",
            "Confirmatory randomised trial in Thai adults.",
            ("clinical_trial_unit", "thai_cohort_access"),
        )
    if strength == "A" and relevance == "Thai":
        return Gap(
            "standardisation_assay",
            "No new clinical study needed. Standardise the product.",
            ("phytochemical_assay",),
        )
    raise ValueError(f"Unexpected evidence grades: {strength}, {relevance}")


def claim_tier(strength: str | None, relevance: str, tiers: Iterable[ClaimTier]) -> str:
    if strength is None:
        return "not_supported"
    for row in tiers:
        if row.strength == strength and row.relevance == relevance:
            return row.tier
    raise ValueError(f"Missing claim tier for {strength}, {relevance}")
