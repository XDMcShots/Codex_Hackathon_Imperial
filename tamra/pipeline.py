"""Evidence query, protocol drafting and local human approvals."""

import json
import os
from dataclasses import asdict
from hashlib import sha256
from pathlib import Path

from pydantic import BaseModel, Field

from tamra.data import load_data
from tamra.gaps import Gap, claim_tier, recommend_study
from tamra.grading import Grade, grade_claim, study_relevance
from tamra.llm import ParsedQuery, ProtocolText, draft_protocol, parse_question
from tamra.matching import rank_partners
from tamra.models import CLAIM_DISCLAIMER, Compound, Database, Herb, Partner, Study
from tamra.stats import SampleSize, sample_size
from tamra.store import (
    ApprovalConflict,
    RecordNotFound,
    locked_state,
    read_records,
    state_dir,
    write_records,
)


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
    approved: bool = False


def _reviewed_evidence(
    database: Database,
    directory: Path,
    herb_id: str | None,
    outcome: str | None,
) -> tuple[list[Study], list[Study]]:
    if herb_id is None or outcome is None:
        return [], []
    reviews = read_records(directory / "reviews.json", Study)
    approved, pending = [], []
    for study in sorted(database.studies, key=lambda row: row.study_id):
        if (study.herb_id, study.outcome) != (herb_id, outcome):
            continue
        reviewed = study.model_copy(update={"approved": True})
        if study.approved or reviews.get(study.study_id) == reviewed:
            approved.append(reviewed)
        else:
            pending.append(study)
    return approved, pending


def _message(herb: Herb | None, studies: list[Study], grade: Grade) -> str:
    if herb is None:
        return "No evidence in the database. A single supported herb could not be identified."
    if not studies:
        return "No approved evidence in the database for this herb and outcome."
    if grade.strength is None:
        return "The approved studies do not provide a positive result for the requested effect."
    if grade.strength == "C":
        message = "The strength grade is C. Review each study's effect and preparation."
        if not grade.conflicting and any(
            row.design == "animal" and row.effect == "positive" for row in studies
        ):
            message = "A positive animal result contributes to the Grade C strength."
        if grade.relevance == "Thai":
            message += " Thai relevance reflects the presence of a reviewed study in Thai people."
            if not any(
                study_relevance(row) == "Thai" and row.effect == "positive"
                for row in studies
            ):
                message += " The reviewed Thai human evidence did not show the requested benefit."
        return (
            message
            + " Evidence for a different formulation requires its own evaluation."
        )
    return (
        "The grade summarizes the approved studies for this outcome. "
        "The findings apply to the preparations tested."
    )


def _sample_text(size: SampleSize | None) -> str:
    if size is None:
        return "No participant enrollment"
    if size.arms == 1:
        return f"{size.total} participants in one arm"
    return (
        f"{size.per_arm} analyzable and {size.enroll_per_arm} enrolled per arm "
        f"({size.total} total enrolled)"
    )


def _draft_brief(
    report: EvidenceReport,
    gap: Gap,
    partners: list[Partner],
    directory: Path,
    *,
    offline: bool,
) -> StudyBrief:
    sample = _sample_text(sample_size(gap.design))
    ranked = rank_partners(partners, gap)
    identity = {
        "report": report.model_dump(mode="json", exclude={"brief"}),
        "gap": asdict(gap),
        "sample": sample,
        "partners": [partner.model_dump(mode="json") for partner in ranked],
        "offline": offline,
    }
    brief_id = sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    path = directory / "briefs.json"
    if existing := read_records(path, SavedBrief).get(brief_id):
        return existing.brief

    assert report.herb is not None
    context = (
        f"{gap.description.rstrip('.')} "
        f"Herb: {report.herb.name_en}. Endpoint: {report.parsed.outcome}"
    )
    protocol = draft_protocol(
        context,
        sample,
        ranked[0].name if ranked else "No matching mock partner",
        offline=offline,
    )
    brief = StudyBrief(
        brief_id=brief_id,
        design=gap.design,
        description=gap.description,
        sample=sample,
        partners=ranked,
        protocol=protocol,
    )
    record = SavedBrief(
        brief=brief,
        question=report.question,
        parsed=report.parsed,
        grade=report.grade,
        studies=report.studies,
        evidence_ids=[row.study_id for row in report.studies],
        pending_snapshot=report.candidates,
    )
    with locked_state(directory):
        records = read_records(path, SavedBrief)
        if brief_id not in records:
            records[brief_id] = record
            write_records(path, records)
        return records[brief_id].brief


def run_query(question: str, *, offline: bool | None = None) -> EvidenceReport:
    """Resolve an English or Thai question against the current study snapshot."""
    directory = state_dir()
    database = load_data()
    setting = os.environ.get("TAMRA_OFFLINE")
    use_offline = setting == "1" or (offline if offline is not None else setting != "0")
    parsed = parse_question(
        question,
        database.herbs,
        (row.outcome for row in database.studies),
        offline=use_offline,
    )
    herb = next((row for row in database.herbs if row.herb_id == parsed.herb_id), None)
    studies, candidates = _reviewed_evidence(
        database, directory, parsed.herb_id, parsed.outcome
    )
    grade = grade_claim(studies)
    report = EvidenceReport(
        question=question,
        parsed=parsed,
        herb=herb,
        compounds=[row for row in database.compounds if row.herb_id == parsed.herb_id],
        studies=studies,
        candidates=candidates,
        grade=grade,
        message=_message(herb, studies, grade),
        tier=claim_tier(grade.strength, grade.relevance, database.claim_tiers),
    )
    if gap := recommend_study(grade.strength, grade.relevance):
        report.brief = _draft_brief(
            report, gap, database.partners, directory, offline=use_offline
        )
    return report


def approve_study(study_id: str, *, expected: Study) -> Study:
    """Persist the exact published study row the human reviewed."""
    directory = state_dir()
    with locked_state(directory):
        candidates = [row for row in load_data().studies if row.study_id == study_id]
        if not candidates:
            raise RecordNotFound("The study is no longer in the evidence database.")
        current = candidates[0].model_copy(update={"approved": True})
        if len(candidates) != 1 or current != expected.model_copy(
            update={"approved": True}
        ):
            raise ApprovalConflict(
                "The study metadata changed. Reopen the source before approving."
            )
        path = directory / "reviews.json"
        reviews = read_records(path, Study)
        if reviews.get(study_id) != current:
            reviews[study_id] = current
            write_records(path, reviews)
        return current


def approve_brief(brief_id: str) -> SavedBrief:
    """Approve the displayed draft once if its reviewed evidence remains current."""
    directory = state_dir()
    path = directory / "briefs.json"
    with locked_state(directory):
        records = read_records(path, SavedBrief)
        record = records.get(brief_id)
        if record is None:
            raise RecordNotFound(
                "The study brief is unavailable. Run the evidence query again."
            )
        if record.approved:
            return record
        studies, candidates = _reviewed_evidence(
            load_data(), directory, record.parsed.herb_id, record.parsed.outcome
        )
        if record.studies != studies or record.pending_snapshot != candidates:
            raise ApprovalConflict(
                "The reviewed evidence changed. Open the current brief."
            )
        record.approved = True
        write_records(path, records)
        return record
