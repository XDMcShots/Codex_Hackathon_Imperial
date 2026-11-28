"""Turns a subject and a plain-English hypothesis into search terms.

    resolve_subject("boesenbergia-rotunda")  -> label + synonyms (English, Latin, Thai, local, marker)
    resolve_subject("manuka honey")          -> from config/research_lexicon.json subjects, or free text
    parse_hypothesis("helps the lungs", ...) -> outcome concepts, search terms, claim type
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


@dataclass
class Subject:
    id: str
    label: str
    terms: list[str]           # names searched for
    markers: list[str] = field(default_factory=list)   # marker compounds, searched as a fallback
    source: str = "free text"  # plants file | PHARM atlas | lexicon | free text
    pharm_records: list[str] = field(default_factory=list)  # PHARM record ids, if known


@dataclass
class Hypothesis:
    text: str
    claim: str                 # benefit | harm | open
    outcomes: list[dict]       # matched outcome concepts
    terms: list[str]           # outcome search terms
    keywords: list[str]        # leftover words when no concept matched


def load_lexicon(path: Path | None = None) -> dict:
    return json.loads((path or ROOT / "config" / "research_lexicon.json").read_text(encoding="utf-8"))


def load_plants(path: Path | None = None) -> dict:
    p = path or ROOT / "app" / "data" / "plants.json"
    if not p.exists():
        return {}
    return {x["id"]: x for x in json.loads(p.read_text(encoding="utf-8"))}


def load_atlas(path: Path | None = None) -> list[dict]:
    p = path or ROOT / "app" / "data" / "atlas.json"
    if not p.exists():
        return []
    return json.loads(p.read_text(encoding="utf-8"))["plants"]


def _strip_parens(text: str) -> list[str]:
    """'Fingerroot (krachai)' -> ['Fingerroot', 'krachai']"""
    main = re.sub(r"\s*\(.*?\)", "", text).strip()
    inner = re.findall(r"\((.*?)\)", text)
    return [t for t in [main, *inner] if t]


def resolve_subject(query: str, plants: dict, lexicon: dict, atlas: list[dict] | None = None) -> Subject:
    q = (query or "").strip()
    key = q.lower()
    atlas = atlas or []

    plant = plants.get(key)
    if plant is None:
        # match by English, local or binomial name
        for p in plants.values():
            names = [p.get("english") or "", p.get("local") or "", p.get("binomial") or ""]
            if key and any(key == n.lower() or key in [s.lower() for s in _strip_parens(n)] for n in names):
                plant = p
                break
    if plant:
        terms = []
        for n in _strip_parens(plant.get("english") or ""):
            terms.append(n)
        terms += [plant["binomial"], plant["local"]]
        markers = [plant["marker"]] if plant.get("marker") else []
        # 'Lime', 'Mint', 'Onion' are ambiguous alone; the Latin binomial carries the search.
        terms = list(dict.fromkeys(t for t in terms if t and len(t) > 2))
        pharm = (plant.get("pharm") or {}).get("records", [])
        return Subject(plant["id"], plant.get("english") or plant["local"], terms, markers, "plants file", pharm)

    rec = _match_atlas(key, atlas)
    if rec:
        if rec.get("core") and rec["core"] in plants:
            return resolve_subject(rec["core"], plants, lexicon, atlas)
        same = [r["recordId"] for r in atlas if r["binomial"].lower() == rec["binomial"].lower()]
        english = [e for e in rec.get("englishNames", []) if len(e) > 3][:3]
        label = english[0] if english else rec["binomial"]
        return Subject(rec["id"], label, list(dict.fromkeys([rec["binomial"], *english])), [], "PHARM atlas", same)

    subjects = lexicon.get("subjects", {})
    for sid, s in subjects.items():
        if key == sid or key == s["label"].lower() or key in [t.lower() for t in s["terms"]]:
            return Subject(sid, s["label"], s["terms"], s.get("markers", []), "lexicon")

    if not q:
        raise ValueError("Choose a herb or type a subject.")
    return Subject(re.sub(r"[^a-z0-9]+", "-", key).strip("-"), q, [q], [], "free text")


def _match_atlas(key: str, atlas: list[dict]) -> dict | None:
    """Find a PHARM plant by atlas id, Latin binomial, Thai or English common name."""
    if not key:
        return None
    for r in atlas:
        if key == r["id"] or key == r["binomial"].lower():
            return r
    for r in atlas:
        if key in [n.lower() for n in r.get("englishNames", [])] or key in r.get("thaiNames", []):
            return r
    return None


def _trigger_hit(trigger: str, text: str) -> bool:
    """Triggers match at a word start ('inflam' hits 'inflammation'); short ones (<=3 letters) must be whole words."""
    pattern = rf"\b{re.escape(trigger)}\b" if len(trigger) <= 3 else rf"\b{re.escape(trigger)}"
    return re.search(pattern, text) is not None


def parse_hypothesis(text: str, subject: Subject, lexicon: dict) -> Hypothesis:
    t = (text or "").lower()
    claims = lexicon.get("claims", {})
    if any(re.search(rf"\b{re.escape(w)}\b", t) for w in claims.get("harm", [])):
        claim = "harm"
    elif any(re.search(rf"\b{re.escape(w)}\b", t) for w in claims.get("benefit", [])):
        claim = "benefit"
    else:
        claim = "open"

    outcomes = [o for o in lexicon.get("outcomes", [])
                if any(_trigger_hit(trig, t) for trig in o["triggers"])]
    terms: list[str] = []
    for o in outcomes:
        terms += o["terms"]

    keywords: list[str] = []
    if not outcomes:
        subject_words = {w.lower() for term in subject.terms for w in term.split()}
        claim_words = {word for phrases in claims.values() for phrase in phrases for word in phrase.split()}
        stop = set(lexicon.get("stopwords", [])) | claim_words
        keywords = [w for w in re.findall(r"[a-z][a-z\-]{2,}", t) if w not in stop and w not in subject_words]
        terms = keywords[:6]

    return Hypothesis(text=text, claim=claim, outcomes=outcomes, terms=list(dict.fromkeys(terms)), keywords=keywords)
