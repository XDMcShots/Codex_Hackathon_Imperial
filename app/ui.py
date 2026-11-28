"""Streamlit review workspace for Tamra's offline-first evidence pipeline."""

import os

import streamlit as st
from openai import OpenAIError

from tamra.grading import study_relevance, study_strength
from tamra.models import CLAIM_DISCLAIMER, Compound, Study
from tamra.pipeline import (
    EvidenceReport,
    StudyBrief,
    approve_brief,
    approve_study,
    exclude_study,
    run_query,
)

EXAMPLES = (
    ("Pandan", "Can we say our pandan extract helps control blood sugar?"),
    ("ใบเตย", "สารสกัดใบเตยช่วยควบคุมน้ำตาลในเลือดได้ไหม"),
    ("Pandan · fasting glucose", "Does pandan affect fasting plasma glucose?"),
    ("Turmeric", "Can turmeric extract support joint health?"),
)
DESIGNS = {
    "meta_analysis": "Meta-analysis",
    "rct": "Randomised controlled trial",
    "human_observational": "Human observational study",
    "human_pilot": "Human pilot",
    "animal": "Animal study",
    "in_vitro": "In vitro study",
    "traditional_text": "Traditional text",
    "bioassay": "In vitro bioassay",
    "thai_bridging_rct": "Thai bridging study",
    "thai_confirmatory_rct": "Thai confirmatory trial",
    "standardisation_assay": "Product standardisation assay",
    "evidence_review": "Evidence review",
}
TIERS = {
    "traditional_use_only": "Traditional use only",
    "general_wellbeing": "General wellbeing",
    "structure_function": "Structure/function",
    "not_supported": "Unsupported by the reviewed evidence",
}

STYLE = """
<style>
@media (prefers-color-scheme: light) {
.stApp {
    background: #f5f5ee;
    color: #1d382f;
}
[data-testid="stHeader"] { background: #f5f5ee; }
[data-testid="stSidebar"] { background: #e7eee3; }
[data-testid="stAppViewContainer"] .block-container {
    max-width: 67rem;
    padding-top: 3rem;
    padding-bottom: 3rem;
}
[data-testid="stAppViewContainer"] h1 {
    font-size: 3.5rem;
    letter-spacing: -.055em;
    line-height: 1.2;
    color: #173e31;
}
[data-testid="stAppViewContainer"] h2 { color: #173e31; letter-spacing: -.025em; }
[data-testid="stVerticalBlockBorderWrapper"] {
    background: #fffefa;
    border-radius: .8rem;
}
button[data-testid^="stBaseButton-primary"] {
    background: #22634a;
    border-color: #22634a;
    color: white;
}
[data-testid="stLinkButton"] a { color: #22634a; }
}
</style>
"""


def _select_example(question: str) -> None:
    st.session_state.question = question
    st.session_state.active_question = question
    st.session_state.report_offline = True


def _label(value: str) -> str:
    return value.replace("_", " ").capitalize()


def _show_compounds(compounds: list[Compound]) -> None:
    if not compounds:
        st.caption("No compound records are available for this herb.")
        return
    rows = [
        {
            "Compound": compound.compound,
            "Class": compound.compound_class,
            "Concentration": (
                f"{compound.concentration:g} {compound.unit or ''}".strip()
                if compound.concentration is not None
                else None
            ),
            "Reference": compound.reference,
            "Source": compound.source_url,
        }
        for compound in compounds
    ]
    st.dataframe(
        rows,
        hide_index=True,
        column_config={
            "Source": (
                st.column_config.LinkColumn(display_text="Open source")
                if any(compound.source_url for compound in compounds)
                else None
            ),
            "Concentration": (
                st.column_config.TextColumn()
                if any(compound.concentration is not None for compound in compounds)
                else None
            ),
        },
    )


def _save_study(study: Study) -> None:
    try:
        approve_study(study.study_id, expected=study)
    except (OSError, ValueError) as error:
        st.session_state.report_offline = True
        st.session_state.save_error = str(error)
    else:
        st.session_state.report_offline = True
        st.session_state.saved_notice = "Study metadata saved locally. Grade recalculated."


def _save_exclusion(study: Study) -> None:
    reason = st.session_state[f"reason_{study.study_id}"].strip()
    if not reason:
        st.session_state.save_error = "Enter a reason before excluding the study."
        return
    try:
        exclude_study(study.study_id, expected=study, reason=reason)
    except (OSError, ValueError) as error:
        st.session_state.save_error = str(error)
    else:
        st.session_state.saved_notice = "Exclusion saved locally. The study remains visible."
    st.session_state.report_offline = True


def _show_study(
    study: Study, *, pending: bool = False, exclusion_reason: str | None = None
) -> None:
    with st.container(border=True):
        st.markdown(f"**{study.title}** ({study.year})")
        strength = study_strength(study) or "Ungraded"
        relevance = study_relevance(study)
        if exclusion_reason:
            status, color = "Excluded", "gray"
        elif pending:
            status, color = "Pending review", "orange"
        else:
            status, color = "Approved", "green"
        st.markdown(
            f":{color}-badge[{status}] :gray-badge[Strength {strength}] "
            f":blue-badge[Relevance {relevance}] · {DESIGNS[study.design]}"
        )
        measured = study.outcome.replace("_", " ")
        st.markdown(f"**Recorded outcome** · {measured} · **Study effect** · {study.effect}")
        population = study.population.replace("_", " ")
        sample = f"n = {study.n}" if study.n is not None else "Sample size unavailable"
        st.caption(" · ".join(filter(None, [population, study.country, sample, study.compound])))
        if study.notes:
            st.write(study.notes)
        if exclusion_reason:
            st.write("Exclusion reason", exclusion_reason)
        source, approval = st.columns(2)
        source.link_button("Open study source", study.url)
        if pending:
            approval.button(
                "Approve study metadata",
                key=f"approve_{study.study_id}",
                help="Save the reviewed study locally, regardless of its effect direction.",
                on_click=_save_study,
                args=(study,),
            )
            with (
                st.expander("Exclude with a reason"),
                st.form(f"exclusion_{study.study_id}"),
            ):
                st.text_input("Exclusion reason", key=f"reason_{study.study_id}")
                st.form_submit_button("Exclude study", on_click=_save_exclusion, args=(study,))


def _save_brief(brief_id: str) -> None:
    try:
        approve_brief(brief_id)
    except (OSError, ValueError) as error:
        st.session_state.report_offline = True
        st.session_state.save_error = str(error)
    else:
        st.session_state.saved_notice = "Study brief saved locally."


def _show_brief(brief: StudyBrief, *, pending: bool) -> None:
    with st.container(border=True):
        st.markdown(f"### {DESIGNS.get(brief.design, _label(brief.design))}")
        st.write(brief.description)
        st.markdown(f"**Sample plan** · {brief.sample}")
        if brief.partners:
            st.markdown("**Ranked research partners · Mock**")
            st.dataframe(
                [
                    {
                        "Partner": partner.name,
                        "Region": partner.region,
                        "Mock cost (THB)": "–".join(
                            f"{int(bound):,}" for bound in partner.cost_band_thb.split("-")
                        ),
                        "Mock timeline (weeks)": partner.typical_weeks.replace("-", "–"),
                    }
                    for partner in brief.partners
                ],
                hide_index=True,
            )
        else:
            st.caption("No matching mock research partner is available.")
        english, thai = st.tabs(["English", "ภาษาไทย"])
        english.write(brief.protocol.en)
        thai.write(brief.protocol.th)
        st.button(
            "Approve brief",
            key="approve_brief",
            disabled=pending,
            on_click=_save_brief,
            args=(brief.brief_id,),
        )


def _show_report(report: EvidenceReport) -> None:
    if report.herb:
        st.header(f"{report.herb.name_en} · {report.herb.name_th}")
        st.caption(f"{report.herb.scientific_name} · {report.herb.part_used}")
        st.caption(f"Question under review · {report.question}")
        st.caption(
            f"Product · {_label(report.parsed.product_type or 'unspecified')} "
            f"  |  Outcome · {_label(report.parsed.outcome or 'unspecified')}"
        )

    with st.container(border=True):
        if not report.studies:
            st.subheader("Claim grade unavailable")
        else:
            strength = report.grade.strength or "No supporting grade"
            st.subheader(f"Claim grade · {strength} / {report.grade.relevance}")
        st.write(report.message)
        if report.candidates:
            st.warning(
                "Preliminary evidence review. The grade uses approved studies. "
                "Check every pending source, including null, negative and mixed findings, "
                "before interpreting the evidence."
            )
        if report.grade.conflicting:
            st.warning("Conflicting approved evidence affected the claim grade.")
        st.markdown(f"**Illustrative claim tier** · {TIERS.get(report.tier, _label(report.tier))}")
        st.caption(report.disclaimer)

    if not report.herb:
        return

    st.subheader("Evidence map · แผนที่หลักฐาน")
    st.caption(
        f"{len(report.studies)} approved · {len(report.candidates)} pending review"
        f" · {len(report.excluded)} excluded"
    )
    if report.studies or report.candidates or report.excluded:
        st.caption(
            "Relevance describes the study population. Check the effect and limitations on each row."
        )
        if report.parsed.outcome in {"postprandial blood glucose", "fasting plasma glucose"}:
            st.caption(
                "For this endpoint, positive means lower glucose against the comparator. "
                "Negative means higher glucose against the comparator. See each study's "
                "preparation, measurement times and limitations."
            )
    for study in report.candidates:
        _show_study(study, pending=True)
    for study in report.studies:
        _show_study(study)
    for excluded in report.excluded:
        _show_study(excluded.study, exclusion_reason=excluded.reason)
    if not (report.studies or report.candidates or report.excluded):
        st.caption("No studies are recorded for this question.")

    st.subheader("Compounds · สารประกอบ")
    _show_compounds(report.compounds)

    st.subheader("Study brief · แผนการศึกษา")
    if report.brief:
        if report.candidates:
            st.caption("Review every pending source before approving the study brief.")
        _show_brief(report.brief, pending=bool(report.candidates))
    else:
        st.caption("A study brief is unavailable for the current evidence grade.")


def _load_report(question: str, *, offline: bool) -> tuple[EvidenceReport | None, str | None]:
    try:
        return run_query(question, offline=offline), None
    except (OSError, ValueError) as error:
        return None, str(error)
    except OpenAIError:
        return None, "The configured OpenAI API could not complete this query."


def main() -> None:
    st.set_page_config(page_title="Tamra | Thai herb evidence", page_icon="🌿", layout="wide")
    st.markdown(STYLE, unsafe_allow_html=True)
    forced_offline = os.environ.get("TAMRA_OFFLINE") == "1"
    with st.sidebar:
        st.header("Tamra")
        offline = st.toggle("Offline mode", value=True, disabled=forced_offline)
        if forced_offline or offline:
            st.caption("Uses built-in language fixtures and local evidence files.")
        else:
            st.caption("Submitting the form uses the configured OpenAI API.")
        st.caption("The sample questions run offline.")
        st.caption("Approvals are saved to the local evidence workspace.")
    st.title("Tamra · ตำรา")
    st.write("Review the evidence behind a Thai herbal product claim.")
    example_columns = st.columns(len(EXAMPLES))
    for column, (label, example) in zip(example_columns, EXAMPLES, strict=True):
        column.button(label, key=label, on_click=_select_example, args=(example,))
    st.session_state.setdefault("question", EXAMPLES[0][1])
    st.session_state.setdefault("active_question", EXAMPLES[0][1])
    st.session_state.setdefault("report_offline", True)
    with st.form("query"):
        question = st.text_input("Product claim question · คำถามเกี่ยวกับผลิตภัณฑ์", key="question")
        submitted = st.form_submit_button("Review evidence", type="primary")
    if submitted:
        if question.strip():
            st.session_state.active_question = question.strip()
            st.session_state.report_offline = forced_offline or offline
            st.session_state.pop("live_result", None)
        else:
            st.error("Enter a product claim question.")
    if notice := st.session_state.pop("saved_notice", None):
        st.success(notice)
    if error := st.session_state.pop("save_error", None):
        st.error(error)

    active = st.session_state.active_question
    if forced_offline or st.session_state.report_offline:
        report, error = _load_report(active, offline=True)
        if not (forced_offline or offline):
            st.caption("Showing an offline report. Submit the form to use the configured API.")
    else:
        if "live_result" not in st.session_state:
            st.session_state.live_result = _load_report(active, offline=False)
        report, error = st.session_state.live_result
        if offline:
            st.caption("Showing the last live report. Submit the form to run offline.")
    if error:
        st.error(error)
        st.caption(CLAIM_DISCLAIMER)
    elif report:
        _show_report(report)


if __name__ == "__main__":
    main()
