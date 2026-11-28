"""Optional AI reading with Claude. Used only when ANTHROPIC_API_KEY is set.

Two calls:
  1. review_papers: re-classifies the top abstracts (design, direction, route) more accurately
     than the keyword rules.
  2. synthesise: writes a plain-English answer to the hypothesis, citing only the papers given.
     Citations are checked against the paper ids sent; unknown ids are dropped.

The rule-based verdict is always computed too, so the app works without a key.
"""
from __future__ import annotations

import json
import os
import re

API_URL = "https://api.anthropic.com/v1/messages"
DEFAULT_MODEL = "claude-sonnet-5-5"
MAX_ABSTRACT_CHARS = 1400

SYSTEM = (
    "You are a careful evidence reviewer for herbal and natural products. You read study abstracts "
    "and judge what they show about a specific hypothesis. Be strict: lab and animal findings are not "
    "evidence in humans; topical use is not oral use; a narrative review is not new evidence. Use only "
    "the abstracts provided. Reply with JSON only, no prose around it."
)


def available() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY"))


def _model() -> str:
    return os.environ.get("HERBGRADE_LLM_MODEL", DEFAULT_MODEL)


def _call(http, prompt: str, max_tokens: int = 4000) -> dict:
    res = http.post_json(API_URL, {
        "model": _model(), "max_tokens": max_tokens, "system": SYSTEM,
        "messages": [{"role": "user", "content": prompt}],
    }, headers={"x-api-key": os.environ["ANTHROPIC_API_KEY"], "anthropic-version": "2023-06-01"})
    text = "".join(block.get("text", "") for block in res.get("content", []) if block.get("type") == "text")
    return parse_json(text)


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
