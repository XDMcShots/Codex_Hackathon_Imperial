"""Exercise the Streamlit entry point with the real offline database."""

from pathlib import Path

from pytest import MonkeyPatch
from streamlit.testing.v1 import AppTest

from tamra import pipeline
from tamra.models import CLAIM_DISCLAIMER

UI_PATH = Path(__file__).resolve().parents[1] / "app" / "ui.py"


def test_thai_pandan_question_and_local_approvals(
    monkeypatch: MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("TAMRA_STATE_DIR", str(tmp_path))
    app = AppTest.from_file(str(UI_PATH)).run()
    assert not app.exception
    assert any("2 pending review" in item.value for item in app.caption)
    app.button(key="ใบเตย").click().run()
    assert "ใบเตย" in app.text_input[0].value
    assert not app.exception
    assert any("ใบเตย" in header.value for header in app.header)
    evidence = "\n".join(item.value for item in app.markdown)
    assert "postprandial blood glucose" in evidence
    assert "negative" in evidence
    assert "positive" in evidence
    assert any(CLAIM_DISCLAIMER in item.value for item in app.caption)
    assert any("positive means lower glucose" in item.value for item in app.caption)

    app.button(key="approve_pandan-saenthaweesuk-2016").click().run()
    assert not app.exception
    assert any("Claim grade · C / Non-human" == item.value for item in app.subheader)
    assert any("Preliminary evidence review" in item.value for item in app.warning)
    assert {item.label for item in app.tabs} == {"English", "ภาษาไทย"}
    assert app.button(key="approve_brief").disabled

    app.button(key="approve_pandan-booranasuksakul-2023").click().run()
    assert not app.exception
    assert any("Claim grade · C / Thai" == item.value for item in app.subheader)
    assert any("2 approved · 0 pending review · 0 excluded" == item.value for item in app.caption)
    assert any("Evidence review" in item.value for item in app.markdown)
    assert not app.button(key="approve_brief").disabled
    app.button(key="approve_brief").click().run()
    assert not app.exception
    assert any("Study brief saved locally" in item.value for item in app.success)


def test_fasting_turmeric_and_unsupported_inverse_question(
    monkeypatch: MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("TAMRA_STATE_DIR", str(tmp_path))
    app = AppTest.from_file(str(UI_PATH)).run()
    assert not app.exception
    app.button(key="Pandan · fasting glucose").click().run()
    assert "fasting plasma glucose" in app.text_input[0].value
    assert not app.exception
    assert any("**Study effect** · mixed" in item.value for item in app.markdown)
    assert not any("**Study effect** · negative" in item.value for item in app.markdown)

    app.button(key="Turmeric").click().run()
    assert "turmeric" in app.text_input[0].value
    assert not app.exception
    assert any("Claim grade unavailable" == item.value for item in app.subheader)

    app.text_input(key="question").set_value(
        "Can we say our pandan extract raises postprandial blood glucose?"
    )
    app.button(key="FormSubmitter:query-Review evidence").click().run()
    assert not app.exception
    assert any("Claim grade unavailable" == item.value for item in app.subheader)
    assert not any("approve_pandan" in (button.key or "") for button in app.button)


def test_live_mode_requires_form_submission(
    monkeypatch: MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("TAMRA_STATE_DIR", str(tmp_path))
    monkeypatch.delenv("TAMRA_OFFLINE", raising=False)
    run_offline = pipeline.run_query
    live_requests: list[str] = []

    def track_live_request(question: str, *, offline: bool) -> pipeline.EvidenceReport:
        if not offline:
            live_requests.append(question)
        return run_offline(question, offline=True)

    monkeypatch.setattr(pipeline, "run_query", track_live_request)
    app = AppTest.from_file(str(UI_PATH)).run()
    app.toggle[0].set_value(False).run()
    app.button(key="Pandan · fasting glucose").click().run()
    assert not app.exception
    assert live_requests == []

    question = "Can we say our pandan extract helps control blood sugar?"
    app.text_input[0].set_value(question)
    app.button(key="FormSubmitter:query-Review evidence").click().run()
    app.run()
    assert not app.exception
    assert live_requests == [question]


def test_exclusion_requires_reason_and_keeps_source_visible(
    monkeypatch: MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("TAMRA_STATE_DIR", str(tmp_path))
    app = AppTest.from_file(str(UI_PATH)).run()
    study_id = "pandan-booranasuksakul-2023"
    exclude_key = f"FormSubmitter:exclusion_{study_id}-Exclude study"
    app.button(key=exclude_key).click().run()
    assert not app.exception
    assert any("Enter a reason before excluding" in error.value for error in app.error)

    reason = "Dried leaf beverage differs from the product's extract."
    app.text_input(key=f"reason_{study_id}").set_value(reason)
    app.button(key=exclude_key).click().run()
    assert not app.exception
    assert any("1 pending review · 1 excluded" in item.value for item in app.caption)
    assert any(reason in item.value for item in app.markdown)
    assert any("Leaf Beverage" in item.value for item in app.markdown)
