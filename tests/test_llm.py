"""Language functions preserve the boundary between prose and database facts."""

import pytest

from tamra import llm
from tamra.models import Herb


@pytest.fixture
def pandan() -> Herb:
    return Herb(
        herb_id="pandan",
        name_en="Bai tei",
        name_th="ใบเตย",
        scientific_name="Pandanus amaryllifolius Roxb.",
        part_used="Leaves",
        traditional_uses="",
    )


@pytest.mark.parametrize(
    "question",
    [
        "Can we say our pandan extract helps control blood sugar?",
        "สารสกัดใบเตยช่วยควบคุมน้ำตาลในเลือดได้ไหม",
    ],
)
def test_parse_bilingual(question: str, pandan: Herb) -> None:
    parsed = llm.parse_question(
        question, [pandan], iter(["blood_glucose"]), offline=True
    )
    assert (parsed.herb_id, parsed.outcome, parsed.product_type) == (
        "pandan",
        "blood_glucose",
        "extract",
    )


def test_only_known_entities(pandan: Herb) -> None:
    parsed = llm.parse_question(
        "pandanorama and sleep", [pandan], ["obesity"], offline=True
    )
    assert parsed.herb_id is None
    assert parsed.outcome is None


def test_extract_canned_excerpt() -> None:
    draft = llm.extract_study(
        "LPS-stimulated human vascular endothelial cells. "
        "Significantly attenuated the level of IL-6 released",
        offline=True,
    )
    assert (draft.design, draft.population, draft.effect) == (
        "in_vitro",
        "non_human",
        "positive",
    )
    assert draft.n is None and draft.country is None


def test_unknown_excerpt() -> None:
    assert all(
        value is None
        for value in llm.extract_study("Unlabelled abstract", offline=True)
        .model_dump()
        .values()
    )


def test_offline_protocol() -> None:
    result = llm.draft_protocol("Pilot", "30 participants", "Mock Lab", offline=True)
    for language in (result.en, result.th):
        assert "30 participants" in language and "Mock Lab" in language
    assert "การวิจัย" in result.th


@pytest.mark.parametrize("translation", ["", "30 plus 90", "300", "30%", "๓๐"])
def test_live_number_guard(translation: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        llm, "_structured", lambda *_: llm.ProtocolText(en="30", th=translation)
    )
    with pytest.raises(ValueError, match="preserve"):
        llm.draft_protocol("Pilot", "30", "Mock Lab", offline=False)


@pytest.mark.parametrize(
    ("term", "expected"),
    [
        ("blood sugar", "postprandial blood glucose"),
        ("น้ำตาลในเลือด", "postprandial blood glucose"),
        ("fasting blood sugar", "fasting plasma glucose"),
        ("น้ำตาลในเลือดขณะอดอาหาร", "fasting plasma glucose"),
    ],
)
def test_resolve_glucose_endpoint(term: str, expected: str, pandan: Herb) -> None:
    parsed = llm.parse_question(
        f"pandan extract {term}",
        [pandan],
        ["blood sugar", "postprandial blood glucose", "fasting plasma glucose"],
        offline=True,
    )
    assert parsed.outcome == expected


def test_live_schema_and_catalogue_boundary(
    pandan: Herb, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json

    import httpx
    import openai

    def reply(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert body["response_format"]["type"] == "json_schema"
        assert body["response_format"]["json_schema"]["strict"]
        return httpx.Response(
            200,
            json={
                "id": "offline-test",
                "object": "chat.completion",
                "created": 0,
                "model": body["model"],
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "stop",
                        "message": {
                            "role": "assistant",
                            "content": json.dumps(
                                {
                                    "herb_id": "not-in-catalogue",
                                    "outcome": "not-in-catalogue",
                                    "product_type": "extract",
                                }
                            ),
                        },
                    }
                ],
            },
        )

    with httpx.Client(transport=httpx.MockTransport(reply)) as http:
        sdk = openai.OpenAI(api_key="offline-test", http_client=http)
        monkeypatch.setattr(openai, "OpenAI", lambda: sdk)
        parsed = llm.parse_question(
            "pandan extract", [pandan], ["inflammation"], offline=False
        )
    assert parsed.herb_id is None and parsed.outcome is None


@pytest.mark.parametrize(
    "question",
    [
        "Can we say our pandan extract raises postprandial blood glucose?",
        "Does pandan reduce or increase blood sugar?",
        "Pandan does not lower blood sugar.",
        "Pandan doesn’t lower blood sugar.",
        "Does blood sugar go up with pandan?",
        "Does pandan leave blood sugar unchanged?",
        "สารสกัดใบเตยทำให้น้ำตาลในเลือดสูงขึ้นไหม",
        "ใบเตยเพิ่มหรือลดระดับน้ำตาลในเลือด",
        "ใบเตยไม่ได้ช่วยลดน้ำตาลในเลือดหรือไม่",
    ],
)
@pytest.mark.parametrize("offline", [True, False])
def test_glucose_direction_guard(
    question: str, offline: bool, pandan: Herb, monkeypatch: pytest.MonkeyPatch
) -> None:
    endpoint = "postprandial blood glucose"
    monkeypatch.setattr(
        llm,
        "_structured",
        lambda *_: llm.ParsedQuery(
            herb_id="pandan", outcome=endpoint, product_type="extract"
        ),
    )
    parsed = llm.parse_question(question, [pandan], [endpoint], offline=offline)
    assert parsed.herb_id == "pandan" and parsed.outcome is None


@pytest.mark.parametrize(
    ("question", "endpoint"),
    [
        ("Does pandan affect fasting plasma glucose?", "fasting plasma glucose"),
        ("Pandan extract for blood sugar control", "postprandial blood glucose"),
        ("ใบเตยช่วยลดน้ำตาลในเลือดหรือไม่", "postprandial blood glucose"),
    ],
)
def test_glucose_endpoint_browsing(question: str, endpoint: str, pandan: Herb) -> None:
    parsed = llm.parse_question(question, [pandan], [endpoint], offline=True)
    assert parsed.outcome == endpoint


def test_pandan_protocol_translates_review_endpoint_and_enrollment() -> None:
    from tamra.gaps import recommend_study

    gap = recommend_study("C", "Thai")
    assert gap is not None
    context = f"{gap.description.rstrip('.')} Herb: Pandan. Endpoint: postprandial blood glucose"
    protocol = llm.draft_protocol(
        context, "No participant enrollment", "Mock Lab", offline=True
    )
    assert "ทบทวนผลลัพธ์ที่วัด" in protocol.th
    assert "ใบเตย" in protocol.th and "ระดับน้ำตาลในเลือดหลังอาหาร" in protocol.th
    assert "ไม่มีการรับสมัคร" in protocol.th and "Mock Lab" in protocol.th
    assert "Review endpoints" not in protocol.th and "No participant" not in protocol.th
    assert "Review endpoints" in protocol.en


@pytest.mark.parametrize(
    ("sample", "thai"),
    [
        ("30 participants in one arm", "รับผู้เข้าร่วม 30 คนในกลุ่มเดียว"),
        (
            "63 analyzable and 75 enrolled per arm (150 total enrolled)",
            "ต้องมีข้อมูลสำหรับวิเคราะห์กลุ่มละ 63 คน จึงรับสมัครกลุ่มละ 75 คน รวมทั้งสิ้น 150 คน",
        ),
    ],
)
def test_protocol_preserves_enrollment_counts_in_thai(sample: str, thai: str) -> None:
    protocol = llm.draft_protocol("Pilot", sample, "Mock Lab", offline=True)
    assert sample in protocol.en and thai in protocol.th
