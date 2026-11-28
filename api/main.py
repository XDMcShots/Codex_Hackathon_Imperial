"""FastAPI entry points for the local Tamra prototype."""

from fastapi import FastAPI, HTTPException

from tamra.data import load_data
from tamra.models import ExcludedStudy, Exclusion, Herb, Question, Study
from tamra.pipeline import (
    EvidenceReport,
    SavedBrief,
    approve_brief,
    approve_study,
    exclude_study,
    run_query,
)
from tamra.store import ApprovalConflict, RecordNotFound

app = FastAPI(title="Tamra")


@app.post("/query")
def query(body: Question) -> EvidenceReport:
    return run_query(body.question)


@app.post("/review/{study_id}")
def review(study_id: str, expected: Study) -> Study:
    try:
        return approve_study(study_id, expected=expected)
    except RecordNotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ApprovalConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/approve/{brief_id}")
def approve(brief_id: str) -> SavedBrief:
    try:
        return approve_brief(brief_id)
    except RecordNotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ApprovalConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/exclude/{study_id}")
def exclude(study_id: str, body: Exclusion) -> ExcludedStudy:
    try:
        return exclude_study(study_id, expected=body.expected, reason=body.reason)
    except RecordNotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ApprovalConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/herbs")
def herbs() -> list[Herb]:
    return load_data().herbs
