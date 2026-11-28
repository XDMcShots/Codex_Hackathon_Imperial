"""Run the seeded evidence and local approval workflows through their entry points."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from api.main import app
from tamra import pipeline
from tamra.data import load_data
from tamra.models import CLAIM_DISCLAIMER
from tamra.pipeline import approve_brief, approve_study, exclude_study, run_query
from tamra.store import ApprovalConflict, RecordNotFound

QUESTION = "Can we say our pandan extract helps control blood sugar?"
ANIMAL_STUDY = "pandan-saenthaweesuk-2016"
THAI_STUDY = "pandan-booranasuksakul-2023"


@pytest.fixture(autouse=True)
def use_offline_workspace(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("TAMRA_OFFLINE", "1")
    monkeypatch.setenv("TAMRA_STATE_DIR", str(tmp_path))


def test_pending_and_reviewed_pandan_flow(tmp_path: Path) -> None:
    report = run_query(QUESTION)
    assert report.disclaimer == CLAIM_DISCLAIMER
    assert report.herb is not None and report.herb.name_th == "ใบเตย"
    assert report.parsed.outcome == "postprandial blood glucose"
    assert len(report.compounds) == 3
    assert report.studies == []
    assert report.grade.strength is None
    assert report.tier == "not_supported"
    assert report.brief is None
    candidates = {row.study_id: row for row in report.candidates}
    assert set(candidates) == {ANIMAL_STUDY, THAI_STUDY}

    animal = approve_study(ANIMAL_STUDY, expected=candidates[ANIMAL_STUDY])
    assert animal.approved
    assert animal == approve_study(ANIMAL_STUDY, expected=candidates[ANIMAL_STUDY])
    assert [row.study_id for row in run_query(QUESTION).candidates] == [THAI_STUDY]

    thai = approve_study(THAI_STUDY, expected=candidates[THAI_STUDY])
    report = run_query(QUESTION)
    assert report.candidates == []
    assert report.studies == [thai, animal]
    assert report.grade.strength == "C"
    assert report.grade.relevance == "Thai"
    assert "An animal study reported lower glucose" in report.message
    assert (
        "Thai human evidence did not show a glucose-lowering effect" in report.message
    )
    assert report.brief is not None
    assert report.brief.design == "evidence_review"
    assert report.brief.sample == "No participant enrollment"
    assert report.brief.partners[0].name.startswith("Mock ")
    assert report.brief.protocol.en and report.brief.protocol.th
    assert run_query(QUESTION).brief == report.brief

    saved = approve_brief(report.brief.brief_id)
    assert saved.approved
    assert saved.brief == report.brief
    assert saved.evidence_ids == [THAI_STUDY, ANIMAL_STUDY]
    assert saved.studies == report.studies
    assert saved == approve_brief(saved.brief.brief_id)
    briefs = json.loads((tmp_path / "briefs.json").read_text(encoding="utf-8"))
    assert briefs[saved.brief.brief_id]["approved"] is True


@pytest.mark.parametrize(
    ("question", "herb_id"),
    [
        ("Can an unknown herb help?", None),
        ("Can turmeric help joint health?", "turmeric"),
    ],
)
def test_unknown_or_unmatched_question(question: str, herb_id: str | None) -> None:
    report = run_query(question)
    assert (report.herb.herb_id if report.herb else None) == herb_id
    assert not report.studies
    assert not report.candidates
    assert report.grade.strength is None
    assert report.brief is None
    assert "database" in report.message


def test_additional_relevant_approval_invalidates_draft() -> None:
    candidates = {row.study_id: row for row in run_query(QUESTION).candidates}
    approve_study(ANIMAL_STUDY, expected=candidates[ANIMAL_STUDY])
    first = run_query(QUESTION).brief
    assert first is not None
    assert first.design == "human_pilot"
    assert "30 participants" in first.sample
    with pytest.raises(ApprovalConflict, match="Review all pending studies"):
        approve_brief(first.brief_id)

    fasting = run_query("Does pandan affect fasting plasma glucose?").candidates[0]
    approve_study(fasting.study_id, expected=fasting)
    assert run_query(QUESTION).brief == first
    approve_study(THAI_STUDY, expected=candidates[THAI_STUDY])
    with pytest.raises(ApprovalConflict, match="reviewed evidence changed"):
        approve_brief(first.brief_id)


def test_seed_change_requires_a_fresh_review(monkeypatch: pytest.MonkeyPatch) -> None:
    animal = next(
        row for row in run_query(QUESTION).candidates if row.study_id == ANIMAL_STUDY
    )
    approve_study(ANIMAL_STUDY, expected=animal)
    brief = run_query(QUESTION).brief
    assert brief is not None

    database = load_data()
    index = next(
        i for i, row in enumerate(database.studies) if row.study_id == ANIMAL_STUDY
    )
    database.studies[index] = animal.model_copy(
        update={"notes": "Updated source notes."}
    )
    monkeypatch.setattr(pipeline, "load_data", lambda: database)
    assert run_query(QUESTION).grade.strength is None
    with pytest.raises(ApprovalConflict, match="metadata changed"):
        approve_study(ANIMAL_STUDY, expected=animal)
    with pytest.raises(ApprovalConflict, match="reviewed evidence changed"):
        approve_brief(brief.brief_id)
    with pytest.raises(RecordNotFound):
        approve_brief("absent")


def test_pending_source_change_invalidates_draft(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    candidates = {row.study_id: row for row in run_query(QUESTION).candidates}
    approve_study(ANIMAL_STUDY, expected=candidates[ANIMAL_STUDY])
    brief = run_query(QUESTION).brief
    assert brief is not None

    database = load_data()
    index = next(
        i for i, row in enumerate(database.studies) if row.study_id == THAI_STUDY
    )
    database.studies[index] = candidates[THAI_STUDY].model_copy(
        update={"notes": "Updated notes."}
    )
    monkeypatch.setattr(pipeline, "load_data", lambda: database)

    with pytest.raises(ApprovalConflict, match="reviewed evidence changed"):
        approve_brief(brief.brief_id)
    assert run_query(QUESTION).brief != brief


def test_exclusion_persists_reason_and_allows_finalization(tmp_path: Path) -> None:
    candidates = {row.study_id: row for row in run_query(QUESTION).candidates}
    thai = candidates[THAI_STUDY]
    animal = approve_study(ANIMAL_STUDY, expected=candidates[ANIMAL_STUDY])
    before = run_query(QUESTION).brief
    assert before is not None

    with pytest.raises(ValueError, match="at least 1 character"):
        exclude_study(THAI_STUDY, expected=thai, reason="   ")

    reason = "Leaf powder is outside this review’s extract-only protocol."
    excluded = exclude_study(THAI_STUDY, expected=thai, reason=reason)
    assert excluded.study == thai
    assert excluded.reason == reason
    assert exclude_study(THAI_STUDY, expected=thai, reason=reason) == excluded
    with pytest.raises(ApprovalConflict, match="already recorded"):
        approve_study(THAI_STUDY, expected=thai)

    loaded = json.loads((tmp_path / "reviews.json").read_text(encoding="utf-8"))
    assert loaded[ANIMAL_STUDY] == animal.model_dump(mode="json")
    assert loaded[THAI_STUDY] == excluded.model_dump(mode="json")

    report = run_query(QUESTION)
    assert report.excluded == [excluded]
    assert report.studies == [animal]
    assert report.candidates == []
    assert report.brief is not None
    with pytest.raises(ApprovalConflict, match="reviewed evidence changed"):
        approve_brief(before.brief_id)
    saved = approve_brief(report.brief.brief_id)
    assert saved.approved
    assert saved.excluded_snapshot == [excluded]
    assert saved.evidence_ids == [ANIMAL_STUDY]
    assert approve_brief(report.brief.brief_id) == saved


def test_exclusion_expires_when_study_changes(monkeypatch: pytest.MonkeyPatch) -> None:
    candidates = {row.study_id: row for row in run_query(QUESTION).candidates}
    thai = candidates[THAI_STUDY]
    approve_study(ANIMAL_STUDY, expected=candidates[ANIMAL_STUDY])
    exclude_study(THAI_STUDY, expected=thai, reason="Source has unresolved metadata.")
    before = run_query(QUESTION).brief
    assert before is not None

    database = load_data()
    index = next(
        i for i, row in enumerate(database.studies) if row.study_id == THAI_STUDY
    )
    corrected = thai.model_copy(update={"notes": "Updated source notes."})
    database.studies[index] = corrected
    monkeypatch.setattr(pipeline, "load_data", lambda: database)
    report = run_query(QUESTION)
    assert report.excluded == []
    assert report.candidates == [corrected]
    with pytest.raises(ApprovalConflict, match="metadata changed"):
        exclude_study(
            THAI_STUDY, expected=thai, reason="Source has unresolved metadata."
        )
    with pytest.raises(ApprovalConflict, match="reviewed evidence changed"):
        approve_brief(before.brief_id)
    assert approve_study(THAI_STUDY, expected=corrected).approved


def test_api_review_validation_and_stale_brief() -> None:
    client = TestClient(app)
    assert client.get("/herbs").status_code == 200
    assert client.post("/query", json={"question": "  "}).status_code == 422
    response = client.post("/query", json={"question": QUESTION})
    assert response.status_code == 200
    candidates = {row["study_id"]: row for row in response.json()["candidates"]}
    animal = candidates[ANIMAL_STUDY]
    assert client.post("/review/absent", json=animal).status_code == 404
    assert (
        client.post(
            f"/review/{ANIMAL_STUDY}", json={**animal, "effect": "null"}
        ).status_code
        == 409
    )
    assert (
        client.post(f"/review/{ANIMAL_STUDY}", json=animal).json()["approved"] is True
    )

    before = client.post("/query", json={"question": QUESTION}).json()["brief"][
        "brief_id"
    ]
    assert client.post(f"/approve/{before}").status_code == 409
    assert (
        client.post(f"/review/{THAI_STUDY}", json=candidates[THAI_STUDY]).status_code
        == 200
    )
    assert client.post(f"/approve/{before}").status_code == 409
    assert client.post("/approve/absent").status_code == 404
    after = client.post("/query", json={"question": QUESTION}).json()["brief"][
        "brief_id"
    ]
    assert client.post(f"/approve/{after}").json()["approved"] is True


def test_api_exclusion_validation() -> None:
    client = TestClient(app)
    report = client.post("/query", json={"question": QUESTION}).json()
    thai = next(row for row in report["candidates"] if row["study_id"] == THAI_STUDY)
    url = f"/exclude/{THAI_STUDY}"
    assert client.post(url, json={"expected": thai, "reason": " "}).status_code == 422
    body = {"expected": thai, "reason": "Outside the extract-only review."}
    assert client.post("/exclude/absent", json=body).status_code == 404
    response = client.post(url, json=body)
    assert response.status_code == 200
    excluded = {"study": thai, "reason": body["reason"]}
    assert response.json() == excluded
    assert client.post("/query", json={"question": QUESTION}).json()["excluded"] == [
        excluded
    ]
