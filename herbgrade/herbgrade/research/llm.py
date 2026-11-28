"""Optional AI reading with the OpenAI API. Used only when OPENAI_API_KEY is set.

Two calls:
  1. review_papers: re-classifies the top abstracts (design, direction, route) more accurately
     than the keyword rules.
  2. synthesise: writes a plain-English answer to the hypothesis, citing only the papers given.
     Citations are checked against the paper ids sent; unknown ids are dropped.

The rule-based verdict is always computed too, so the app works without a key.

Environment
  OPENAI_API_KEY    required to switch the AI layer on
  OPENAI_MODEL      model id (default gpt-6.2-sol; gpt-6-luna is cheaper, gpt-6.2-astra stronger)
  OPENAI_BASE_URL   optional, for an OpenAI-compatible endpoint or proxy (default https://api.openai.com/v1)
  OPENAI_ORG_ID / OPENAI_PROJECT_ID   optional, sent as OpenAI-Organization / OpenAI-Project headers
"""
from __future__ import annotations

import json
import os
import re

from .http import FetchError

DEFAULT_BASE_URL = "https://api.openai.com/v1"
DEFAULT_MODEL = "gpt-6.2-sol"
MAX_ABSTRACT_CHARS = 1400

SYSTEM = (
    "You are a careful evidence reviewer for herbal and natural products. You read study abstracts "
    "and judge what they show about a specific hypothesis. Be strict: lab and animal findings are not "
    "evidence in humans; topical use is not oral use; a narrative review is not new evidence. Use only "
    "the abstracts provided. Reply with a single JSON object only, no prose around it."
)


def available() -> bool:
    return bool(os.environ.get("OPENAI_API_KEY"))


def _model() -> str:
    # HERBGRADE_LLM_MODEL still works as an override for older setups
    return os.environ.get("OPENAI_MODEL") or os.environ.get("HERBGRADE_LLM_MODEL") or DEFAULT_MODEL


def _endpoint() -> str:
    base = (os.environ.get("OPENAI_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
    return f"{base}/chat/completions"


def _headers() -> dict:
    h = {"Authorization": f"Bearer {os.environ['OPENAI_API_KEY']}"}
    if os.environ.get("OPENAI_ORG_ID"):
        h["OpenAI-Organization"] = os.environ["OPENAI_ORG_ID"]
    if os.environ.get("OPENAI_PROJECT_ID"):
        h["OpenAI-Project"] = os.environ["OPENAI_PROJECT_ID"]
    return h


def _call(http, prompt: str, max_tokens: int = 4000) -> dict:
    """One Chat Completions call that must return a JSON object.

    Asks for JSON mode (response_format json_object). If the endpoint or model rejects that
    parameter, retries once without it; parse_json still extracts the object from plain text.
    """
    payload = {
        "model": _model(),
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}],
        "max_completion_tokens": max_tokens,
        "response_format": {"type": "json_object"},
    }
    try:
        res = http.post_json(_endpoint(), payload, headers=_headers())
    except FetchError as e:
        if "response_format" not in str(e) and "json_object" not in str(e):
            raise
        payload.pop("response_format")
        res = http.post_json(_endpoint(), payload, headers=_headers())
    choices = res.get("choices") or []
    if not choices:
        raise ValueError(f"OpenAI reply had no choices: {str(res)[:200]}")
    msg = choices[0].get("message") or {}
    if msg.get("refusal"):
        raise ValueError(f"Model declined: {msg['refusal'][:200]}")
    if choices[0].get("finish_reason") == "length":
        raise ValueError("Reply was cut off (max tokens reached); try fewer papers or a larger limit")
    return parse_json(msg.get("content") or "")


def check(http) -> dict:
    """Tiny round trip to confirm the key, model and endpoint work. Costs a few tokens."""
    if not available():
        return {"ok": False, "error": "OPENAI_API_KEY is not set"}
    try:
        data = _call(http, 'Reply with exactly this JSON: {"ok": true}', max_tokens=50)
        return {"ok": bool(data.get("ok")), "model": _model(), "endpoint": _endpoint()}
    except Exception as e:  # report, never raise
        return {"ok": False, "model": _model(), "endpoint": _endpoint(), "error": str(e)[:300]}


def parse_json(text: str) -> dict:
    """Accept a bare JSON object or one wrapped in ``` fences."""
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError("AI reply had no JSON object")
    return json.loads(m.group(0))


def _paper_block(i: str, p: dict) -> str:
    abstract = (p.get("abstract") or "(no abstract)")[:MAX_ABSTRACT_CHARS]
    types = ", ".join(p.get("pubTypes", [])[:4])
    return f"[{i}] {p.get('title','')} ({p.get('year') or 'n.d.'}; {p.get('journal','')}; types: {types})\n{abstract}"


def review_papers(http, papers: list[dict], subject: str, hypothesis: str) -> dict[str, dict]:
    """Return {paper id: {design, direction, route, relevant, note}} for the papers sent."""
    blocks = "\n\n".join(_paper_block(p["id"], p) for p in papers)
    prompt = f"""Hypothesis: "{hypothesis}"
Subject: {subject}

For each abstract below, return:
- relevant: true if it actually tests or directly informs this hypothesis for this subject
- design: one of meta-analysis, rct, clinical, animal, in-vitro, review, other
- direction: supports, against, mixed or unclear (relative to the hypothesis)
- route: oral, topical, inhaled, lab-only or unclear
- note: under 20 words on what it found

Return JSON: {{"papers": [{{"id": "...", "relevant": true, "design": "...", "direction": "...", "route": "...", "note": "..."}}]}}

Abstracts:

{blocks}"""
    data = _call(http, prompt, max_tokens=6000)
    valid = {p["id"] for p in papers}
    out = {}
    for row in data.get("papers", []):
        if row.get("id") in valid:
            out[row["id"]] = row
    return out


def synthesise(http, papers: list[dict], trials: list[dict], subject: str, hypothesis: str, rule_verdict: dict) -> dict:
    blocks = "\n\n".join(_paper_block(p["id"], p) for p in papers)
    trial_lines = "\n".join(f"- {t['nct']}: {t['title']} ({t['status']}; results posted: {t['hasResults']})" for t in trials[:10]) or "none"
    prompt = f"""Hypothesis: "{hypothesis}"
Subject: {subject}

An automated keyword reading rated this "{rule_verdict['label']}". Make your own judgement from the abstracts.

Return JSON:
{{
 "verdict": one of "supported", "leaning", "mixed", "not-supported", "lab-only", "lab-against", "insufficient",
 "answer": "2-4 plain-English sentences answering the hypothesis directly, for a non-scientist",
 "keyFindings": [{{"text": "one finding in plain English", "cite": ["paper ids"]}}],   (3-6 items)
 "gaps": ["what's missing, e.g. no human trials of eating it"],
 "bestNextStudy": "one sentence on the study that would settle it"
}}
Cite only ids from the list. Distinguish human from lab/animal evidence and topical from oral use.

Registered trials:
{trial_lines}

Abstracts:

{blocks}"""
    data = _call(http, prompt, max_tokens=3000)
    valid = {p["id"] for p in papers}
    findings = []
    for f in data.get("keyFindings", []):
        cites = [c for c in f.get("cite", []) if c in valid]
        findings.append({"text": f.get("text", ""), "cite": cites})
    return {
        "verdict": data.get("verdict"),
        "answer": data.get("answer", ""),
        "keyFindings": findings,
        "gaps": data.get("gaps", []),
        "bestNextStudy": data.get("bestNextStudy", ""),
        "model": _model(),
    }
