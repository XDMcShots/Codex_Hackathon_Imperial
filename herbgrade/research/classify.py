"""Reads one paper and decides: is it relevant, what kind of study is it, which way does it point,
and how was the subject given (eaten, applied, inhaled, lab only)?

Rules are transparent on purpose: each decision records the words that triggered it, which the
app shows under "why". With an Anthropic API key, research/llm.py can re-read the top papers and
override these heuristics.
"""
from __future__ import annotations

import re

# Study designs, strongest first. weight = how much one study counts toward the verdict.
DESIGNS = {
    "meta-analysis": {"label": "Systematic review / meta-analysis", "weight": 5.0, "human": True},
    "rct":           {"label": "Randomised controlled trial", "weight": 4.0, "human": True},
    "clinical":      {"label": "Other human study", "weight": 2.5, "human": True},
    "animal":        {"label": "Animal study", "weight": 1.0, "human": False},
    "in-vitro":      {"label": "Lab (cells / microbes)", "weight": 0.6, "human": False},
    "review":        {"label": "Narrative review", "weight": 0.3, "human": False},
    "other":         {"label": "Other / unclear", "weight": 0.3, "human": False},
}

PUBTYPE_DESIGN = [
    (r"meta-analysis|systematic review|systematic-review", "meta-analysis"),
    (r"randomized controlled trial|randomised controlled trial", "rct"),
    (r"clinical trial|controlled clinical trial|observational study|comparative study|case reports|multicenter study", "clinical"),
    (r"^review$|review-article|^review article$", "review"),
]

TEXT_DESIGN = [
    ("meta-analysis", r"\bmeta-?analys[ie]s\b|\bsystematic review\b|\bpooled analysis\b"),
    ("rct", r"\brandomi[sz]ed\b.{0,60}\b(trial|controlled|placebo|double-blind)\b|\bdouble-blind\b|\bplacebo-controlled\b"),
    ("clinical", r"\b(patients|participants|volunteers|subjects|children|adults|women|men|infants)\b.{0,80}\b(received|were given|treated|enrolled|recruited|randomi[sz]ed|consumed|applied)\b|\bclinical (trial|study)\b|\bcohort\b|\bcase[- ]control\b|\bcross-sectional\b|\bpilot study\b"),
    ("animal", r"\b(rats?|mice|mouse|murine|rabbits?|guinea pigs?|zebrafish|broilers?|piglets?|dogs|in vivo)\b"),
    ("in-vitro", r"\bin vitro\b|\bcell lines?\b|\bcultured cells\b|\bminimum inhibitory concentration\b|\bMIC\b|\bstrains?\b|\bisolates\b|\bbiofilms?\b|\bagar\b|\bRAW ?264\.7\b|\bassays?\b"),
    ("review", r"\b(this|the present) review\b|\bwe review\b|\breview(s|ed)? (the|recent)\b|\boverview\b"),
]

ROUTES = [
    ("topical", r"\btopical(ly)?\b|\bdressings?\b|\bointment\b|\bcream\b|\bgel\b|\bapplied to\b|\bwound\b|\bmouthwash\b|\bgargle\b|\bnasal (spray|rinse|irrigation)\b|\bsinus rinse\b"),
    ("inhaled", r"\binhal(ed|ation)\b|\bnebuli[sz]ed\b|\baerosol\b"),
    ("oral", r"\boral(ly)?\b|\bingest(ed|ion)\b|\bconsum(ed|ption)\b|\bdietary\b|\bsupplement(ation|ed)?\b|\bcapsules?\b|\bdrink\b|\beaten\b|\bdaily dose\b|\bmg/kg\b|\bfed\b|\bgavage\b"),
]

POSITIVE = [
    r"\bsignificant(ly)? (improv|reduc|decreas|lower|inhibit|attenuat|alleviat|enhanc|increas|protect|suppress|shorten|faster)\w*",
    r"\b(improved|reduced|decreased|lowered|inhibited|attenuated|alleviated|ameliorated|suppressed|prevented|accelerated|enhanced|shortened)\b",
    r"\b(effective|efficacious|beneficial|protective|superior to|promising|potent|safe and effective)\b",
    r"\b(exhibited|showed|demonstrated|displayed|possess(es)?) (strong|significant|potent|marked|good|notable)? ?(antibacterial|antimicrobial|anti-inflammatory|antioxidant|antiviral|protective|healing|activity|effects?)\b",
    r"\bbetter than\b|\bmore effective\b|\bhastened\b|\bfaster healing\b",
]
NEGATIVE = [
    r"\bno (significant|statistically significant|clinically relevant|meaningful|measurable)? ?(difference|effect|benefit|improvement|change|association|reduction)s?\b",
    r"\bnot (significant(ly)?|effective|superior|associated|better|beneficial)\b",
    r"\bdid not (significantly )?(improve|reduce|differ|change|affect|show|alter|prevent|decrease)\b",
    r"\b(failed to|was not|were not) (show|reduce|improve|demonstrate|effective|significant)\w*",
    r"\b(ineffective|inconclusive|insufficient evidence|no evidence|lack of (evidence|efficacy)|not supported|limited evidence)\b",
    r"\bcomparable to (placebo|control)\b|\bsimilar to (placebo|control)\b",
]
HARM = [
    r"\b(adverse (events?|effects?|reactions?)|toxicity|toxic|hepatotoxic\w*|nephrotoxic\w*|harmful|allergic reactions?|anaphyla\w+|contraindicat\w+|worsen\w*|increased risk)\b",
]
HEDGE = r"\b(may|might|could|potential(ly)?|suggest(s|ed)?|preliminary|further (studies|research)|warrant)\b"

SENT_SPLIT = re.compile(r"(?<=[.!?])\s+(?=[A-Z(])")


def sentences(text: str) -> list[str]:
    return [s.strip() for s in SENT_SPLIT.split(text or "") if s.strip()]


def _term_regex(terms: list[str]) -> re.Pattern | None:
    terms = [t for t in terms if t]
    if not terms:
        return None
    return re.compile("|".join(rf"\b{re.escape(t.lower())}" for t in sorted(terms, key=len, reverse=True)), re.I)


def classify_design(p: dict) -> tuple[str, str]:
    """Return (design key, reason). Specific publication types beat text cues; a generic
    'review' type only wins if the text doesn't show it's a systematic review or meta-analysis."""
    text = f"{p.get('title', '')} {p.get('abstract', '')}"
    generic_review = None
    for t in p.get("pubTypes", []):
        for pattern, design in PUBTYPE_DESIGN:
            if re.search(pattern, t.lower()):
                if design == "review":
                    generic_review = t
                else:
                    return design, f"publication type: {t}"
    for design, pattern in TEXT_DESIGN:
        if generic_review and design not in ("meta-analysis",):
            continue
        m = re.search(pattern, text, re.I)
        if m:
            return design, f'text: "{m.group(0)[:60]}"'
    if generic_review:
        return "review", f"publication type: {generic_review}"
    return "other", "no design cues found"


def classify_route(text: str) -> str:
    found = [name for name, pattern in ROUTES if re.search(pattern, text, re.I)]
    if not found:
        return "unclear"
    return found[0] if len(found) == 1 else "+".join(found)


def _cue_spans(patterns, text):
    spans = []
    for pat in patterns:
        spans += [(m.start(), m.end(), m.group(0)) for m in re.finditer(pat, text, re.I)]
    return spans


def _overlaps(span, others, slack=4):
    return any(span[0] < o[1] + slack and o[0] < span[1] for o in others)


def classify_direction(p: dict, outcome_rx, claim: str) -> dict:
    """Score conclusion-like sentences, preferring ones that mention the outcome."""
    secs = p.get("sections") or []
    concl = " ".join(s["text"] for s in secs if re.search(r"conclu|interpret|summary|implication", s.get("label", ""), re.I))
    sents = sentences(p.get("abstract", ""))
    focus = []
    if outcome_rx:
        focus = [s for s in sents if outcome_rx.search(s)]
    candidates = sentences(concl) + focus[-3:] + sents[-2:]
    # Drop repeats, ignoring section labels ("Conclusions: ...") that PubMed abstracts carry.
    seen, unique = set(), []
    for c in candidates:
        k = re.sub(r"^[A-Z][A-Za-z ]{2,30}:\s*", "", c)
        if k not in seen:
            seen.add(k)
            unique.append(k)
    candidates = unique
    text = " ".join(candidates)

    neg_spans = _cue_spans(NEGATIVE, text)
    # A negation phrase often contains a positive word ("did not improve", "not superior to");
    # a positive cue that overlaps a negative one counts once, as negative.
    pos_spans = []
    for sp in sorted(_cue_spans(POSITIVE, text), key=lambda x: (x[0], -(x[1] - x[0]))):
        # skip cues inside a negation, and shorter cues inside a longer one already counted
        if not _overlaps(sp, neg_spans) and not _overlaps(sp, pos_spans, slack=0):
            pos_spans.append(sp)
    pos = [sp[2] for sp in pos_spans]
    neg = [sp[2] for sp in neg_spans]
    harm = [sp[2] for sp in _cue_spans(HARM, text)]

    if claim == "harm":
        support, against = len(harm), len(neg) + (len(pos) if not harm else 0)
    else:
        support, against = len(pos), len(neg) + len(harm) * 0.5

    if support == 0 and against == 0:
        direction = "unclear"
    elif support and against and min(support, against) / max(support, against) >= 0.5:
        direction = "mixed"
    elif support > against:
        direction = "supports"
    else:
        direction = "against"

    key = next((s for s in candidates if outcome_rx and outcome_rx.search(s)), candidates[0] if candidates else "")
    return {
        "direction": direction,
        "hedged": bool(re.search(HEDGE, text, re.I)),
        "cues": {"positive": pos[:4], "negative": neg[:4], "harm": harm[:4]},
        "keySentence": key[:400],
    }


def classify_paper(p: dict, subject_terms: list[str], outcome_terms: list[str], claim: str) -> dict:
    """Annotate a paper in place and return it."""
    title, abstract = p.get("title", ""), p.get("abstract", "")
    text = f"{title} {abstract}"
    srx, orx = _term_regex(subject_terms), _term_regex(outcome_terms)

    subj_title = bool(srx and srx.search(title))
    subj_any = bool(srx and srx.search(text))
    out_title = bool(orx and orx.search(title))
    out_any = bool(orx and orx.search(text)) if orx else True
    relevance = (2 if subj_title else 1 if subj_any else 0) + (2 if out_title else 1 if out_any else 0)

    design, design_reason = classify_design(p)
    p.update({
        "design": design,
        "designLabel": DESIGNS[design]["label"],
        "designReason": design_reason,
        "human": DESIGNS[design]["human"],
        "route": "lab-only" if design == "in-vitro" else classify_route(text),
        "relevance": relevance,            # 0-4
        "onTopic": subj_any and out_any,   # mentions both the subject and the outcome
        "noAbstract": not abstract,
        "method": "rules",
        **classify_direction(p, orx, claim),
    })
    return p
