"""Illustrative enrollment for the prototype's two clinical designs."""

import math
from dataclasses import dataclass
from fractions import Fraction


@dataclass(frozen=True)
class SampleSize:
    per_arm: int
    enroll_per_arm: int
    total: int
    arms: int


def sample_size(design: str, effect_size: float = 0.5) -> SampleSize | None:
    """Return analyzable and enrolled counts, including 15% attrition for trials."""
    if design in {"bioassay", "standardisation_assay", "evidence_review"}:
        return None
    if design == "human_pilot":
        return SampleSize(30, 30, 30, 1)
    if design not in {"thai_bridging_rct", "thai_confirmatory_rct"}:
        raise ValueError(f"Unknown study design: {design}")
    if not math.isfinite(effect_size) or effect_size <= 0:
        raise ValueError("Effect size must be positive and finite")
    z_sum = Fraction("1.96") + Fraction("0.84")
    per_arm = math.ceil(2 * (z_sum / Fraction(str(effect_size))) ** 2)
    enroll_per_arm = (100 * per_arm + 84) // 85  # ceil(per_arm / 0.85)
    return SampleSize(per_arm, enroll_per_arm, 2 * enroll_per_arm, 2)
