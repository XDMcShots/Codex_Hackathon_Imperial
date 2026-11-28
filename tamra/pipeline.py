"""Evidence query, protocol drafting and local human approvals."""

import json
import os
from dataclasses import asdict
from hashlib import sha256
from pathlib import Path

from pydantic import TypeAdapter

from tamra.data import load_data
from tamra.gaps import Gap, claim_tier, recommend_study
from tamra.grading import Grade, grade_claim, study_relevance
from tamra.llm import draft_protocol, parse_question
from tamra.matching import rank_partners
from tamra.models import (
    Database,
    EvidenceReport,
    ExcludedStudy,
    Herb,
    Partner,
    SavedBrief,
    Study,
    StudyBrief,
)
from tamra.stats import SampleSize, sample_size
from tamra.store import (
    ApprovalConflict,
    RecordNotFound,
    locked_state,
    read_records,
    state_dir,
    write_records,
)

_BRIEF_RECORDS = TypeAdapter(dict[str, SavedBrief])
_STUDY_REVIEWS = TypeAdapter(dict[str, Study | ExcludedStudy])
_GLUCOSE_OUTCOMES = {
    "postprandial blood glucose",
    "fasting plasma glucose",
    "blood glucose",
}


def _matches_review(study: Study, decision: Study | ExcludedStudy | None) -> bool:
    if isinstance(decision, ExcludedStudy):
        return study.model_copy(update={"approved": False}) == decision.study
    return study.model_copy(update={"approved": True}) == decision


def _reviewed_evidence(
    database: Database,
    directory: Path,
    herb_id: str | None,
    outcome: str | None,
) -> tuple[list[Study], list[Study], list[ExcludedStudy]]:
    if herb_id is None or outcome is None:
        return [], [], []
    reviews = read_records(directory / "reviews.json", _STUDY_REVIEWS)
    approved, pending, excluded = [], [], []
    for study in sorted(database.studies, key=lambda row: row.study_id):
        if (study.herb_id, study.outcome) != (herb_id, outcome):
            continue
        decision = reviews.get(study.study_id)
        if study.approved:
            approved.append(study)
        elif not _matches_review(study, decision):
            pending.append(study)
        elif isinstance(decision, ExcludedStudy):
            excluded.append(decision)
        else:
            approved.append(study.model_copy(update={"approved": True}))
    return approved, pending, excluded


def _message(
    herb: Herb | None, studies: list[Study], grade: Grade, outcome: str | None
) -> str:
    if herb is None:
        return "No evidence in the database. A single supported herb could not be identified."
    if not studies:
        return "No approved evidence in the database for this herb and outcome."
    lowering = outcome in _GLUCOSE_OUTCOMES
    if grade.strength is None:
        if lowering:
            return "The approved studies did not establish a glucose-lowering effect."
        return "The approved studies do not provide a positive result for the requested effect."
    if grade.strength == "C":
        message = (
            "The glucose-lowering hypothesis has Grade C strength."
            if lowering
            else "The strength grade is C. Review each study's effect and preparation."
        )
        if not grade.conflicting and any(
            row.design == "animal" and row.effect == "positive" for row in studies
        ):
            message = "A positive animal result contributes to the Grade C strength."
            if lowering:
                message = (
                    "An animal study reported lower glucose, contributing to Grade C."
                )
        if grade.relevance == "Thai":
            message += " Thai relevance reflects the presence of a reviewed study in Thai people."
            if not any(
                study_relevance(row) == "Thai" and row.effect == "positive"
                for row in studies
            ):
                if lowering:
                    message += " The reviewed Thai human evidence did not show a glucose-lowering effect."
                else:
                    message += " The reviewed Thai human evidence did not show the requested effect."
        return (
            message
            + " Evidence for a different formulation requires its own evaluation."
        )
    subject = "the glucose-lowering hypothesis" if lowering else "this outcome"
    return f"The grade summarizes approved studies for {subject}. The findings apply to the preparations tested."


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
        "language_template": "bilingual-v1" if offline else os.getenv("TAMRA_MODEL", "gpt-4o-mini"),
    }
    brief_id = sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    path = directory / "briefs.json"
    if existing := read_records(path, _BRIEF_RECORDS).get(brief_id):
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
        excluded_snapshot=report.excluded,
    )
    with locked_state(directory):
        records = read_records(path, _BRIEF_RECORDS)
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
    studies, candidates, excluded = _reviewed_evidence(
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
        excluded=excluded,
        grade=grade,
        message=_message(herb, studies, grade, parsed.outcome),
        tier=claim_tier(grade.strength, grade.relevance, database.claim_tiers),
    )
    if gap := recommend_study(grade.strength, grade.relevance):
        report.brief = _draft_brief(
            report, gap, database.partners, directory, offline=use_offline
        )
    return report


def approve_study(study_id: str, *, expected: Study) -> Study:
    """Persist the exact published study row the human reviewed."""
    decision = expected.model_copy(update={"approved": True})
    _save_study_review(study_id, decision, expected=expected)
    return decision


def exclude_study(study_id: str, *, expected: Study, reason: str) -> ExcludedStudy:
    """Record a source-specific exclusion from the grading set."""
    decision = ExcludedStudy(
        study=expected.model_copy(update={"approved": False}), reason=reason
    )
    _save_study_review(study_id, decision, expected=expected)
    return decision


def _save_study_review(
    study_id: str,
    decision: Study | ExcludedStudy,
    *,
    expected: Study,
) -> None:
    directory = state_dir()
    with locked_state(directory):
        candidates = [row for row in load_data().studies if row.study_id == study_id]
        if not candidates:
            raise RecordNotFound("The study is no longer in the evidence database.")
        current = candidates[0]
        if len(candidates) != 1 or not _matches_review(
            current, expected.model_copy(update={"approved": True})
        ):
            raise ApprovalConflict(
                "The study metadata changed. Reopen the source before recording your decision."
            )
        path = directory / "reviews.json"
        reviews = read_records(path, _STUDY_REVIEWS)
        previous = reviews.get(study_id)
        if previous == decision:
            return
        if _matches_review(current, previous) or (
            current.approved and isinstance(decision, ExcludedStudy)
        ):
            raise ApprovalConflict("A decision is already recorded for this study.")
        reviews[study_id] = decision
        write_records(path, reviews)


def approve_brief(brief_id: str) -> SavedBrief:
    """Approve the displayed draft once if its reviewed evidence remains current."""
    directory = state_dir()
    path = directory / "briefs.json"
    with locked_state(directory):
        records = read_records(path, _BRIEF_RECORDS)
        record = records.get(brief_id)
        if record is None:
            raise RecordNotFound(
                "The study brief is unavailable. Run the evidence query again."
            )
        if record.approved and not record.pending_snapshot:
            return record
        studies, candidates, excluded = _reviewed_evidence(
            load_data(), directory, record.parsed.herb_id, record.parsed.outcome
        )
        if (
            record.studies != studies
            or record.pending_snapshot != candidates
            or record.excluded_snapshot != excluded
        ):
            raise ApprovalConflict(
                "The reviewed evidence changed. Open the current brief."
            )
        if candidates:
            raise ApprovalConflict(
                "Review all pending studies before approving this brief."
            )
        record.approved = True
        write_records(path, records)
        return record
