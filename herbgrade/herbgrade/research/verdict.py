"""Weighs classified papers into a verdict on the hypothesis.

Each on-topic paper with a clear direction adds its design weight (classify.DESIGNS) to
'supports' or 'against'; 'mixed' adds half to each. Human studies and lab/animal studies are
tallied separately, because lab results often don't hold in people.
"""
from __future__ import annotations

from collections import Counter

from .classify import DESIGNS

VERDICTS = {
    "supported":     "Supported by human studies",
    "leaning":       "Some human support, not conclusive",
    "mixed":         "Mixed human evidence",
    "not-supported": "Not supported by human studies",
    "lab-only":      "Promising in the lab, unproven in people",
    "lab-against":   "Lab studies don't support it",
    "insufficient":  "Not enough research to say",
}


def tally(papers: list[dict]) -> dict:
    t = {"human": {"supports": 0.0, "against": 0.0}, "lab": {"supports": 0.0, "against": 0.0}}
    for p in papers:
        if p["design"] == "review":
            continue  # narrative reviews summarise others; don't double-count
        side = "human" if p["human"] else "lab"
        w = DESIGNS[p["design"]]["weight"] * (0.75 if p.get("hedged") and not p["human"] else 1.0)
        if p["direction"] == "supports":
            t[side]["supports"] += w
        elif p["direction"] == "against":
            t[side]["against"] += w
        elif p["direction"] == "mixed":
            t[side]["supports"] += w / 2
            t[side]["against"] += w / 2
    return t


def decide(t: dict, counts: Counter) -> tuple[str, int]:
    """Return (verdict key, score 0-100 where 50 = balanced)."""
    hs, ha = t["human"]["supports"], t["human"]["against"]
    ls, la = t["lab"]["supports"], t["lab"]["against"]
    human_total, lab_total = hs + ha, ls + la

    if human_total >= 2.5:
        share = hs / human_total
        score = round(100 * share)
        strong = counts["meta-analysis"] + counts["rct"] >= 2
        if share >= 0.75 and (strong or human_total >= 8):
            return "supported", score
        if share >= 0.6:
            return "leaning", score
        if share > 0.4:
            return "mixed", score
        return "not-supported", score
    if lab_total >= 1.5:
        share = ls / lab_total
        return ("lab-only" if share >= 0.5 else "lab-against"), round(40 * share + 5)
    return "insufficient", 50


def confidence(counts: Counter, on_topic: int) -> str:
    strong = counts["meta-analysis"] * 2 + counts["rct"]
    if strong >= 4 and on_topic >= 10:
        return "moderate"  # never 'high' from automated reading
    if strong >= 1 or counts["clinical"] >= 3:
        return "low"
    return "very low"


def build_verdict(papers: list[dict], trials: list[dict], hypothesis, subject) -> dict:
    on_topic = [p for p in papers if p["onTopic"]]
    counts = Counter(p["design"] for p in on_topic)
    t = tally(on_topic)
    key, score = decide(t, counts)

    by_design = {}
    for d in DESIGNS:
        rows = [p for p in on_topic if p["design"] == d]
        if rows:
            by_design[d] = {"label": DESIGNS[d]["label"], "total": len(rows),
                            **Counter(p["direction"] for p in rows)}

    human = [p for p in on_topic if p["human"]]
    routes = Counter(p["route"] for p in human) if human else Counter(p["route"] for p in on_topic)

    caveats = []
    if not hypothesis.outcomes and hypothesis.terms:
        caveats.append(f"The hypothesis didn't match a known body system, so it was searched as keywords: {', '.join(hypothesis.terms)}.")
    if not hypothesis.terms:
        caveats.append("No specific outcome was found in the hypothesis, so this covers all research on the subject.")
    topical = sum(v for k, v in routes.items() if "topical" in k)
    oral = sum(v for k, v in routes.items() if "oral" in k)
    if topical and topical > oral:
        caveats.append("Most human studies applied it to the skin, mouth or nose rather than eating it; results may not carry over to eating it.")
    if key == "lab-only":
        caveats.append("Lab and animal results often don't hold in people, and lab doses are usually far higher than food amounts.")
    if counts["review"] and counts["review"] >= len(on_topic) / 2:
        caveats.append("Many results are narrative reviews, which summarise other work rather than test the claim.")
    if any(o["id"] in ("cancer", "viral") for o in hypothesis.outcomes):
        caveats.append("For serious illness, natural products are studied as add-ons at most; don't replace medical treatment.")
    registered = [x for x in trials if x.get("status") in ("RECRUITING", "NOT_YET_RECRUITING", "ACTIVE_NOT_RECRUITING", "ENROLLING_BY_INVITATION")]
    if registered:
        caveats.append(f"{len(registered)} registered trial(s) are still under way, so the picture may change.")

    return {
        "key": key,
        "label": VERDICTS[key],
        "score": score,
        "confidence": confidence(counts, len(on_topic)),
        "tally": {k: {kk: round(vv, 1) for kk, vv in v.items()} for k, v in t.items()},
        "counts": {"found": len(papers), "onTopic": len(on_topic), "human": len(human),
                   "trials": len(trials), "trialsWithResults": sum(1 for x in trials if x.get("hasResults"))},
        "byDesign": by_design,
        "routes": dict(routes),
        "caveats": caveats,
        "method": "rules",
    }
