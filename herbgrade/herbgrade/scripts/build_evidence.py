#!/usr/bin/env python3
"""Ingest the curated Thai traditional medicine evidence file into HerbGrade.

Input:   data/raw/thai_traditional_medicine_herb_evidence.csv   (107 curated records)
Output:  app/data/evidence.json

Each record is kept with its own evidence level and limitation note, and gets:
  - a normalised evidence tier (human RCT, human controlled, systematic review, animal, lab,
    analytical chemistry, traditional use, official standard, evidence synthesis, gap, catalogue)
  - links to the 70 core herbs and to PHARM atlas plants, found from scientific names, Thai names
    and English names anywhere in the record (including formula ingredient lists)

The source file itself says it is a first-pass index, not a clinical decision tool; the app keeps
that framing: every record shows its limitation text next to its finding.

Called by scripts/build_data.py; can also run alone after a build:  python3 scripts/build_evidence.py
"""
from __future__ import annotations

import csv
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "thai_traditional_medicine_herb_evidence.csv"
OUT = ROOT / "app" / "data"

# Names in the evidence file that PHARM / the plants file spell differently
SYNONYMS = {
    "zingiber montanum": "zingiber cassumunar",
    "piper chaba": "piper retrofractum",
    "ocimum tenuiflorum": "ocimum sanctum",
}

TYPE_LABEL = {
    "herb_record": "Herb record",
    "clinical_trial": "Clinical trial",
    "product_formula": "Thai formula or product",
    "analytical_chemistry": "Marker chemistry",
    "bioactivity_evidence": "Bioactivity",
    "interaction_evidence": "Interaction",
    "research_gap": "Research gap",
    "source_catalog": "Source",
    "dataset_note": "Dataset note",
}

# Tiers, strongest first. 'human' marks evidence from people.
TIERS = [
    ("human-rct",        "Human randomised trial",        True,  r"randomi[sz]ed.*(controlled|crossover|placebo)|\brct\b|crossover"),
    ("human-controlled", "Human controlled study",        True,  r"human (controlled|clinical|pk)|healthy volunteers|registered human|phase i\b|pharmacokinetic study"),
    ("review",           "Systematic review",             False, r"systematic review|meta-analys"),
    ("clinical-guidance","Clinical guidance",             True,  r"clinical guidance|clinical trial and review|human clinical evidence"),
    ("synthesis",        "Evidence synthesis",            False, r"synthesis|scoping review|review-level|review/report|review-scope"),
    ("animal",           "Animal study",                  False, r"animal|in-vivo|in vivo|rodent|mouse|mice|\brat"),
    ("in-vitro",         "Lab study",                     False, r"in[- ]vitro|cell|assay|ex-vivo|enzyme"),
    ("analytical",       "Analytical chemistry",          False, r"analytical|chemistry|hplc|marker|metabolomic|method validation|laboratory service"),
    ("traditional",      "Traditional use",               False, r"traditional-use|ethnobotan|consensus|fidelity"),
    ("official",         "Official standard or listing",  False, r"official|pharmacopoeia|monograph|compendium|regulat|government knowledge"),
    ("gap",              "Evidence gap",                  False, r"gap"),
    ("catalogue",        "Source or database",            False, r"database|catalog|portal|service|resource"),
]

BINOMIAL = re.compile(r"\b([A-Z][a-z]{2,})\s+(?:×\s*|x\s+)?([a-z][a-z\-]{2,})\b")
THAI_RUN = re.compile(r"[฀-๿]+")
NOT_SPECIES = {"not", "multiple", "thai", "various", "five", "native", "species"}


def camel(key: str) -> str:
    parts = key.split("_")
    return parts[0] + "".join(p.title() for p in parts[1:])


def tier_for(rec: dict) -> tuple[str, str, bool]:
    if rec["record_type"] == "research_gap":
        return "gap", "Evidence gap", False
    if rec["record_type"] == "source_catalog":
        return "catalogue", "Source or database", False
    text = f"{rec.get('evidence_level', '')} | {rec.get('study_or_data_type', '')}".lower()
    for key, label, human, pattern in TIERS:
        if re.search(pattern, text):
            return key, label, human
    return "other", "Other", False


def species_in(text: str) -> list[str]:
    out = []
    for genus, epithet in BINOMIAL.findall(text or ""):
        if genus.lower() in NOT_SPECIES or epithet in ("and", "the", "of"):
            continue
        name = f"{genus} {epithet}".lower()
        out.append(SYNONYMS.get(name, name))
    return out


def build_indexes(core_plants: list[dict], atlas: list[dict]):
    core_by_bin = {}
    for p in core_plants:
        core_by_bin[p["binomial"].lower()] = p["id"]
    core_by_thai = defaultdict(set)
    core_by_en = {}
    for p in core_plants:
        core_by_thai[p["thai"]].add(p["id"])
        if p.get("english"):
            core_by_en[re.sub(r"\s*\(.*\)", "", p["english"]).lower()] = p["id"]
    atlas_by_bin = defaultdict(list)
    atlas_by_thai = defaultdict(set)
    for r in atlas:
        atlas_by_bin[r["binomial"].lower()].append(r["id"])
        for t in r.get("thaiNames", [])[:3]:
            atlas_by_thai[t].add(r["id"])
    return core_by_bin, core_by_thai, core_by_en, atlas_by_bin, atlas_by_thai


def _resolve(species: list[str], thai_text: str, en: str, idx) -> tuple[set, set]:
    core_by_bin, core_by_thai, core_by_en, atlas_by_bin, atlas_by_thai = idx
    core, atl = set(), set()
    for s in species:
        if s in core_by_bin:
            core.add(core_by_bin[s])
        atl.update(atlas_by_bin.get(s, []))
    for t in THAI_RUN.findall(thai_text or ""):
        core.update(core_by_thai.get(t, set()))
        atl.update(atlas_by_thai.get(t, set()))
    if en and en in core_by_en:
        core.add(core_by_en[en])
    return core, atl


def link(rec: dict, idx) -> dict:
    """Two kinds of link: the herb(s) a record is ABOUT, and herbs only MENTIONED
    (formula ingredients, comparison species in the findings)."""
    subject_fields = ["scientific_name", "herb_name_en", "interacting_agent_a"]
    mention_fields = ["formula_species_and_parts", "product_or_formula", "key_finding_or_coverage", "interacting_agent_b"]
    subj_species = list(dict.fromkeys(s for f in subject_fields for s in species_in(rec.get(f, ""))))
    ment_species = list(dict.fromkeys(s for f in mention_fields for s in species_in(rec.get(f, ""))))
    thai = " ".join(rec.get(f, "") for f in ("herb_name_th", "interacting_agent_a"))
    en = (rec.get("herb_name_en") or "").lower()
    core, atl = _resolve(subj_species, thai, en, idx)
    mcore, matl = _resolve(ment_species, "", "", idx)
    known = set(idx[0]) | set(idx[3])
    return {
        "core": sorted(core), "atlas": sorted(atl),
        "coreMentions": sorted(mcore - core), "atlasMentions": sorted(matl - atl),
        "species": [s for s in dict.fromkeys(subj_species + ment_species) if s in known],
    }


def build_evidence(core_plants: list[dict], atlas: list[dict], write: bool = True) -> dict:
    with RAW.open(newline="", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    idx = build_indexes(core_plants, atlas)

    records = []
    for r in rows:
        tier, tier_label, human = tier_for(r)
        links = link(r, idx)
        rec = {camel(k): v.strip() for k, v in r.items() if v and v.strip()}
        rec.update({
            "id": r["record_id"],
            "typeLabel": TYPE_LABEL.get(r["record_type"], r["record_type"]),
            "tier": tier,
            "tierLabel": tier_label,
            "human": human,
            **links,
            "title": (r.get("herb_name_en") or r.get("product_or_formula") or r.get("interacting_agent_a")
                      or r.get("source_title") or r["record_id"]).strip(),
            "sourceUrls": [u.strip() for u in (r.get("source_url") or "").split("|") if u.strip()],
        })
        records.append(rec)

    by_core, by_atlas = defaultdict(list), defaultdict(list)
    for rec in records:
        if rec["recordType"] in ("source_catalog", "dataset_note"):
            continue
        for c in rec["core"]:
            by_core[c].append({"id": rec["id"], "role": "subject"})
        for c in rec["coreMentions"]:
            by_core[c].append({"id": rec["id"], "role": "mentioned"})
        for a in rec["atlas"]:
            by_atlas[a].append({"id": rec["id"], "role": "subject"})
        for a in rec["atlasMentions"]:
            by_atlas[a].append({"id": rec["id"], "role": "mentioned"})

    interactions = [r for r in records if r["recordType"] in ("interaction_evidence", "research_gap") and r.get("interactingAgentA")]
    drugs = sorted({r["interactingAgentB"] for r in interactions if r.get("interactingAgentB")}, key=str.lower)

    # Marker compounds and assay methods per core herb (for grading)
    markers = defaultdict(list)
    for rec in records:
        # only records ABOUT a herb, and only analytical work with a named marker
        if rec.get("markerOrActiveCompounds") and rec["core"] and rec["recordType"] in ("analytical_chemistry", "product_formula") \
                and not re.search(r"unassigned|not assigned|unspecified|no common", rec["markerOrActiveCompounds"], re.I):
            for c in rec["core"]:
                markers[c].append({"record": rec["id"], "markers": rec["markerOrActiveCompounds"],
                                   "method": rec.get("analyticalChemistryMethods", ""), "context": rec.get("productOrFormula", ""),
                                   "source": rec["sourceUrls"][0] if rec["sourceUrls"] else None})

    quality = {
        "records": len(records),
        "byType": dict(Counter(r["recordType"] for r in records)),
        "byTier": dict(Counter(r["tierLabel"] for r in records)),
        "humanRecords": sum(1 for r in records if r["human"]),
        "linkedToCore": sum(1 for r in records if r["core"]),
        "mentionsCore": sum(1 for r in records if r["coreMentions"] and not r["core"]),
        "linkedToAtlas": sum(1 for r in records if r["atlas"]),
        "coreHerbsWithEvidence": len(by_core),
        "atlasPlantsWithEvidence": len(by_atlas),
        "interactions": len(interactions),
        "drugsOrAgents": len(drugs),
        "accessDates": sorted({r.get("accessDate", "") for r in records} - {""}),
        "unlinkedHerbRecords": [r["id"] for r in records if r["recordType"] == "herb_record" and not (r["core"] or r["atlas"])],
    }
    out = {
        "source": "Thai traditional medicine herb evidence index (curated, first pass)",
        "note": next((r.get("keyFindingOrCoverage") for r in records if r["recordType"] == "dataset_note"), ""),
        "caution": next((r.get("limitationsOrInterpretation") for r in records if r["recordType"] == "dataset_note"), ""),
        "records": records,
        "byCore": dict(by_core),
        "byAtlas": dict(by_atlas),
        "drugs": drugs,
        "markers": dict(markers),
        "quality": quality,
    }
    if write:
        (OUT / "evidence.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"  wrote app/data/evidence.json ({len(records)} records, {quality['linkedToCore']} linked to core herbs, "
              f"{quality['linkedToAtlas']} to PHARM plants)")
    return out


def main() -> None:
    core = json.loads((OUT / "plants.json").read_text(encoding="utf-8"))
    atlas = json.loads((OUT / "atlas.json").read_text(encoding="utf-8"))["plants"]
    build_evidence(core, atlas)


if __name__ == "__main__":
    main()
