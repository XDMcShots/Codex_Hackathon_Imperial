import pytest

from tamra.gaps import claim_tier, recommend_study
from tamra.grading import Grade, grade_claim, study_strength
from tamra.matching import rank_partners
from tamra.models import ClaimTier, Partner, Study
from tamra.stats import sample_size


def row(
    design: str = "rct",
    population: str = "thai",
    effect: str = "positive",
    approved: bool = True,
) -> Study:
    # Exercise rule inputs without manufacturing a bibliographic record.
    return Study.model_construct(
        design=design,
        population=population,
        effect=effect,
        approved=approved,
    )


@pytest.mark.parametrize(
    ("design", "population", "expected"),
    [
        ("meta_analysis", "western", "A"),
        ("rct", "asian_other", "A"),
        ("human_pilot", "thai", "B"),
        ("human_observational", "mixed", "B"),
        ("animal", "non_human", "C"),
        ("in_vitro", "non_human", "D"),
        ("traditional_text", "thai", "Tradition"),
        ("rct", "non_human", None),
    ],
)
def test_design(design: str, population: str, expected: str | None) -> None:
    assert study_strength(row(design, population)) == expected


@pytest.mark.parametrize("effect", ["null", "negative", "mixed"])
def test_conflict_at_best_positive_grade_only(effect: str) -> None:
    studies = [row("human_pilot"), row(effect="negative")]
    assert grade_claim(studies) == Grade("B", "Thai", False)
    studies.append(row("human_observational", effect=effect))
    assert grade_claim(studies) == Grade("C", "Thai", True)


@pytest.mark.parametrize(
    ("design", "population", "expected"),
    [
        ("rct", "thai", "B"),
        ("animal", "non_human", "D"),
        ("in_vitro", "non_human", "Tradition"),
        ("traditional_text", "thai", "Tradition"),
    ],
)
def test_conflict_downgrade_floor(design: str, population: str, expected: str) -> None:
    studies = [row(design, population), row(design, population, "null")]
    assert grade_claim(studies).strength == expected


def test_approved_only_and_no_positive() -> None:
    assert grade_claim([]) == Grade(None, "Non-human", False)
    assert grade_claim([row("meta_analysis", "non_human")]) == Grade(
        None, "Non-human", False
    )
    assert grade_claim(
        [row(approved=False), row(population="mixed", effect="null")]
    ) == Grade(None, "Western", False)
    assert grade_claim([row(), row(effect="null", approved=False)]) == Grade(
        "A", "Thai", False
    )


def test_relevance_human_studies_only_and_precedence() -> None:
    studies = [row("animal", "thai"), row("traditional_text", "thai")]
    assert grade_claim(studies).relevance == "Non-human"
    for population, expected in [
        ("western", "Western"),
        ("mixed", "Western"),
        ("asian_other", "Asian"),
        ("thai", "Thai"),
    ]:
        studies.append(row(population=population, effect="mixed"))
        assert grade_claim(studies).relevance == expected


@pytest.mark.parametrize(
    ("strength", "relevance", "design"),
    [
        ("Tradition", "Non-human", "bioassay"),
        ("D", "Non-human", "bioassay"),
        ("C", "Non-human", "human_pilot"),
        ("A", "Western", "thai_bridging_rct"),
        ("B", "Asian", "thai_bridging_rct"),
        ("B", "Thai", "thai_confirmatory_rct"),
        ("A", "Thai", "standardisation_assay"),
    ],
)
def test_gaps(strength: str, relevance: str, design: str) -> None:
    gap = recommend_study(strength, relevance)
    assert gap and gap.design == design


@pytest.mark.parametrize("population", ["thai", "asian_other", "western", "mixed"])
def test_review_existing_human_evidence_before_another_pilot(population: str) -> None:
    grade = grade_claim([row("animal", "non_human"), row("rct", population, "null")])
    gap = recommend_study(grade.strength, grade.relevance)
    assert gap and gap.design == "evidence_review"
    assert gap.required == ("clinical_trial_unit",)
    assert sample_size(gap.design) is None


def test_no_gap_and_tier() -> None:
    assert recommend_study(None, "Western") is None
    tiers = [
        ClaimTier.model_construct(
            strength="C", relevance="Thai", tier="traditional_use_only"
        )
    ]
    assert claim_tier("C", "Thai", tiers) == "traditional_use_only"
    assert claim_tier(None, "Thai", tiers) == "not_supported"
    with pytest.raises(ValueError, match="C.*Asian"):
        claim_tier("C", "Asian", tiers)


def test_sample_sizes() -> None:
    for design in ["thai_bridging_rct", "thai_confirmatory_rct"]:
        count = sample_size(design)
        assert (count.per_arm, count.enroll_per_arm, count.total, count.arms) == (
            63,
            75,
            150,
            2,
        )
        assert sample_size(design, effect_size=1).per_arm == 16
    pilot = sample_size("human_pilot")
    assert (pilot.per_arm, pilot.enroll_per_arm, pilot.total, pilot.arms) == (
        30,
        30,
        30,
        1,
    )
    assert sample_size("bioassay") is None
    assert sample_size("standardisation_assay") is None


def test_unknown_rule_inputs_raise() -> None:
    with pytest.raises(ValueError, match="Unexpected evidence grades"):
        recommend_study("A", "Non-human")
    with pytest.raises(ValueError, match="Unknown study design"):
        sample_size("unknown")


def test_finite_effects_at_numeric_boundaries() -> None:
    assert sample_size("thai_bridging_rct", effect_size=1e200).per_arm == 1
    assert sample_size("thai_bridging_rct", effect_size=1e-200).per_arm > 10**400


@pytest.mark.parametrize("effect", [0.0, -1.0, float("inf"), float("nan")])
def test_reject_invalid_effect(effect: float) -> None:
    with pytest.raises(ValueError):
        sample_size("thai_bridging_rct", effect_size=effect)


def partner(key: str, capabilities: list[str], cost: str) -> Partner:
    return Partner.model_construct(
        partner_id=key, capabilities=capabilities, cost_band_thb=cost
    )


def test_bridging_requires_both_capabilities() -> None:
    gap = recommend_study("B", "Asian")
    partners = [
        partner("trial", ["clinical_trial_unit"], "10-20"),
        partner("cohort", ["thai_cohort_access"], "10-20"),
        partner("both", ["thai_cohort_access", "clinical_trial_unit"], "200-300"),
    ]
    assert rank_partners(partners, gap) == partners[2:]


def test_rank_coverage_then_numeric_cost_then_id() -> None:
    gap = recommend_study("D", "Non-human")
    assay = ["in_vitro_bioassay"]
    both = assay + ["phytochemical_assay"]
    partners = [
        partner("alone", assay, "1-5"),
        partner("higher", both, "100-120"),
        partner("b", both, "20-40"),
        partner("a", both, "20-40"),
        partner("lab", ["phytochemical_assay"], "1-2"),
    ]
    assert [p.partner_id for p in rank_partners(partners, gap)] == [
        "a",
        "b",
        "higher",
        "alone",
    ]
