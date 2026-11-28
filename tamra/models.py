"""Shared contracts for the catalogue, language adapter, evidence reports and review records."""

from dataclasses import dataclass
from typing import Annotated, Literal, Self

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    HttpUrl,
    StringConstraints,
    TypeAdapter,
    field_validator,
    model_validator,
)

Design = Literal[
    "meta_analysis",
    "rct",
    "human_observational",
    "human_pilot",
    "animal",
    "in_vitro",
    "traditional_text",
]
Population = Literal["thai", "asian_other", "western", "mixed", "non_human"]
Effect = Literal["positive", "null", "negative", "mixed"]
Strength = Literal["A", "B", "C", "D", "Tradition"]
Relevance = Literal["Thai", "Asian", "Western", "Non-human"]
ClaimWording = Literal[
    "traditional_use_only", "general_wellbeing", "structure_function", "not_supported"
]
CLAIM_DISCLAIMER = "Illustrative, not regulatory advice. Thai FDA review required."

NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
_http_url = TypeAdapter(HttpUrl)


def _validate_url(value: str) -> str:
    _http_url.validate_python(value)
    return value


def _blank_as_none(value: object) -> object:
    return None if isinstance(value, str) and not value.strip() else value


UrlText = Annotated[NonEmptyText, AfterValidator(_validate_url)]
OptionalText = Annotated[NonEmptyText | None, BeforeValidator(_blank_as_none)]
OptionalUrl = Annotated[UrlText | None, BeforeValidator(_blank_as_none)]
RangeText = Annotated[
    str, StringConstraints(strip_whitespace=True, pattern=r"^[0-9]+-[0-9]+$")
]


class Herb(BaseModel):
    herb_id: NonEmptyText
    name_en: NonEmptyText
    name_th: NonEmptyText
    scientific_name: NonEmptyText
    part_used: NonEmptyText
    traditional_uses: str
    reference_notes: OptionalText = None


class Compound(BaseModel):
    herb_id: NonEmptyText
    compound: NonEmptyText
    compound_class: OptionalText = None
    concentration: Annotated[float | None, BeforeValidator(_blank_as_none)] = None
    unit: OptionalText = None
    source_url: OptionalUrl = None
    reference: OptionalText = None


class Study(BaseModel):
    study_id: NonEmptyText
    herb_id: NonEmptyText
    compound: OptionalText = None
    outcome: NonEmptyText
    design: Design
    population: Population
    country: OptionalText = None
    n: Annotated[int | None, Field(gt=0), BeforeValidator(_blank_as_none)] = None
    effect: Effect
    year: Annotated[int, Field(gt=0)]
    title: NonEmptyText
    url: UrlText
    approved: bool = False
    notes: OptionalText = None


class ExcludedStudy(BaseModel):
    study: Study
    reason: NonEmptyText


class Partner(BaseModel):
    partner_id: NonEmptyText
    name: NonEmptyText
    type: NonEmptyText
    capabilities: list[NonEmptyText]
    region: NonEmptyText
    cost_band_thb: RangeText
    typical_weeks: RangeText

    @field_validator("capabilities", mode="before")
    @classmethod
    def _split_capabilities(cls, value: object) -> object:
        if isinstance(value, str):
            return value.split(";")
        return value

    @field_validator("cost_band_thb", "typical_weeks")
    @classmethod
    def _validate_range(cls, value: str) -> str:
        low, high = (int(bound) for bound in value.split("-", maxsplit=1))
        if low > high:
            raise ValueError("lower bound must be at most the upper bound")
        return value


class ClaimTier(BaseModel):
    strength: Strength
    relevance: Relevance
    tier: ClaimWording
    disclaimer: Literal[
        "Illustrative, not regulatory advice. Thai FDA review required."
    ] = CLAIM_DISCLAIMER


class Database(BaseModel):
    herbs: list[Herb]
    compounds: list[Compound]
    studies: list[Study]
    partners: list[Partner]
    claim_tiers: list[ClaimTier]

    @model_validator(mode="after")
    def _check_herb_ids(self) -> Self:
        for filename, keys in (
            ("herbs.csv", [row.herb_id for row in self.herbs]),
            ("studies.csv", [row.study_id for row in self.studies]),
            ("partners.csv", [row.partner_id for row in self.partners]),
            (
                "claim_tiers.csv",
                [(row.strength, row.relevance) for row in self.claim_tiers],
            ),
        ):
            if len(keys) != len(set(keys)):
                raise ValueError(f"{filename}: duplicate record key")
        herb_ids = {herb.herb_id for herb in self.herbs}
        for filename, rows in (
            ("compounds.csv", self.compounds),
            ("studies.csv", self.studies),
        ):
            for row_number, row in enumerate(rows, start=2):
                if row.herb_id not in herb_ids:
                    raise ValueError(
                        f"{filename}, row {row_number}: unknown herb_id {row.herb_id!r}"
                    )
        return self


@dataclass(frozen=True)
class Grade:
    strength: str | None
    relevance: str
    conflicting: bool


class LanguageResult(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ParsedQuery(LanguageResult):
    herb_id: str | None
    product_type: str
    outcome: str | None


class StudyDraft(LanguageResult):
    design: Design | None
    population: Population | None
    country: str | None
    n: int | None
    effect: Effect | None
    outcome: str | None


class ProtocolText(LanguageResult):
    en: str
    th: str


class StudyBrief(BaseModel):
    brief_id: str
    design: str
    description: str
    sample: str
    partners: list[Partner]
    protocol: ProtocolText


class EvidenceReport(BaseModel):
    question: str
    parsed: ParsedQuery
    herb: Herb | None
    compounds: list[Compound]
    studies: list[Study]
    candidates: list[Study]
    excluded: list[ExcludedStudy]
    grade: Grade
    message: str
    tier: str
    disclaimer: str = CLAIM_DISCLAIMER
    brief: StudyBrief | None = None


class SavedBrief(BaseModel):
    brief: StudyBrief
    question: str
    parsed: ParsedQuery
    grade: Grade
    studies: list[Study]
    evidence_ids: list[str]
    pending_snapshot: list[Study] = Field(default_factory=list)
    excluded_snapshot: list[ExcludedStudy] = Field(default_factory=list)
    approved: bool = False


class Question(BaseModel):
    question: NonEmptyText


class Exclusion(BaseModel):
    expected: Study
    reason: NonEmptyText
