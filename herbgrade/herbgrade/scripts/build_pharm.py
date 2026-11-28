#!/usr/bin/env python3
"""Ingest the Mahidol University PHARM database export into HerbGrade.

Inputs (data/raw/):
  pharm_profiles.jsonl              1,149 plant profiles: names, biological activities, article counts
  pharm_biological_activities.csv   the same activities, one row each (used to cross-check the JSONL)
  pharm_errors.jsonl                errors logged while collecting (empty = clean run)

Config (config/):
  pharm_areas.json   activity name -> health areas, safety signals, non-medical, food
  pharm_links.json   synonyms that link PHARM records to the 70 core plants

Outputs (app/data/):
  atlas.json              one compact record per PHARM plant (for the Atlas and Opportunity Finder)
  pharm/<record_id>.json  every activity of one plant, loaded on demand
  pharm_quality.json      ingest checks

Called by scripts/build_data.py; can also run alone:  python3 scripts/build_pharm.py
"""
from __future__ import annotations

import csv
import json
import math
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
CONFIG = ROOT / "config"
OUT = ROOT / "app" / "data"

PROFILES = RAW / "pharm_profiles.jsonl"
ACTIVITIES_CSV = RAW / "pharm_biological_activities.csv"
ERRORS = RAW / "pharm_errors.jsonl"

FAMILY_RE = re.compile(r"^([A-Z][A-Z\-]+(?:\s*\([A-Z\-]+\))?(?:\s*-\s*[A-Z]+)?)\s+(.*)$")
BINOMIAL_RE = re.compile(r"\b([A-Z][a-z]+)\s+(?:(?:x|×)\s*)?([a-z][a-z\-]+)")
INFRA_RE = re.compile(r"\b(var|subsp|ssp|f)\.\s+([a-z][a-z\-]+)")
THAI_RE = re.compile(r"[฀-๿]")


# ------------------------------------------------------------------ parsing
def parse_heading(heading: str) -> dict:
    """'LEGUMINOSAE (FABACEAE) - MIMOSOIDEAE Leucaena leucocephala (Lam.) de Wit' ->
    family 'Fabaceae', subfamily 'Mimosoideae', binomial 'Leucaena leucocephala'."""
    m = FAMILY_RE.match(heading.strip())
    family_raw, rest = (m.group(1), m.group(2)) if m else ("", heading.strip())
    alt = re.search(r"\(([A-Z\-]+)\)", family_raw)
    sub = re.search(r"-\s*([A-Z]+)$", family_raw)
    base = re.sub(r"\s*\(.*?\)|\s*-\s*[A-Z]+$", "", family_raw).strip()
    family = (alt.group(1) if alt else base).title()
    b = BINOMIAL_RE.search(rest)
    binomial = f"{b.group(1)} {b.group(2)}" if b else rest.split(" (")[0]
    infra = INFRA_RE.search(rest[b.end():] if b else "")
    return {
        "family": family,
        "familyTraditional": base.title() if alt else None,
        "subfamily": sub.group(1).title() if sub else None,
        "binomial": binomial,
        "infraspecific": f"{infra.group(1)}. {infra.group(2)}" if infra else None,
        "scientificName": rest,
    }


def split_names(names: list[str]) -> tuple[list[str], list[str]]:
    """Thai names vs English names. PHARM marks the preferred Thai name with '*'."""
    thai, english = [], []
    for n in names:
        clean = n.replace("*", "").strip()
        if not clean:
            continue
        (thai if THAI_RE.search(clean) else english).append(clean)
    preferred = [n.replace("*", "").strip() for n in names if n.endswith("*")]
    if preferred and preferred[0] in thai:
        thai.remove(preferred[0])
        thai.insert(0, preferred[0])
    english = [e.title() if e.isupper() else e for e in english]
    return thai, english


# ------------------------------------------------------------------ activity classification
class ActivityClassifier:
    def __init__(self, cfg: dict):
        def comp(pats):
            return [re.compile(p, re.I) for p in pats]
        self.areas = [(a["id"], a["label"], comp(a["include"]), comp(a.get("exclude", []))) for a in cfg["areas"]]
        self.severe = comp(cfg["safety"]["severe"])
        self.general_safety = comp(cfg["safety"]["general"])
        self.non_medical = comp(cfg["nonMedical"]["patterns"])
        self.general = comp(cfg["general"]["patterns"])
        self.food = comp(cfg["food"]["patterns"])
        self.protective = comp([rf"\b{w}\w*\s*$" for w in cfg["safety"].get("protectiveSuffixes", [])])
        self._cache: dict[str, dict] = {}

    def classify(self, name: str) -> dict:
        if name in self._cache:
            return self._cache[name]
        n = name.upper()
        protective = n.startswith("ANTI") or any(r.search(n) for r in self.protective)
        out = {
            "areas": [aid for aid, _, inc, exc in self.areas
                      if any(r.search(n) for r in inc) and not any(r.search(n) for r in exc)],
            "safety": None if protective else ("severe" if any(r.search(n) for r in self.severe)
                                               else "general" if any(r.search(n) for r in self.general_safety) else None),
            "nonMedical": any(r.search(n) for r in self.non_medical),
            "general": any(r.search(n) for r in self.general),
            "food": any(r.search(n) for r in self.food),
        }
        if out["safety"]:
            out["food"] = False
        if out["nonMedical"]:
            out["areas"] = []
        self._cache[name] = out
        return out


# ------------------------------------------------------------------ core links
def build_core_index(core_plants: list[dict], links_cfg: dict) -> tuple[dict, dict]:
    by_binomial: dict[str, list[str]] = defaultdict(list)
    for p in core_plants:
        names = [p["binomial"], *links_cfg.get("synonyms", {}).get(p["id"], [])]
        for n in names:
            by_binomial[n.lower()].append(p["id"])
    by_thai = defaultdict(list)
    for p in core_plants:
        by_thai[p["thai"]].append(p)
    return by_binomial, by_thai


def link_core(rec: dict, by_binomial, by_thai, excluded: set) -> tuple[str | None, str | None]:
    if rec["recordId"] in excluded:
        return None, None
    ids = by_binomial.get(rec["binomial"].lower())
    if ids:
        return ids[0], "latin name"
    genus = rec["binomial"].split()[0].lower()
    for t in rec["thaiNames"]:
        for p in by_thai.get(t, []):
            if p["binomial"].split()[0].lower() == genus:
                return p["id"], "Thai name + genus"
    return None, None


# ------------------------------------------------------------------ build
def log_norm(x: float, max_x: float) -> float:
    return round(math.log1p(x) / math.log1p(max_x), 4) if max_x > 0 else 0.0


def build_atlas(core_plants: list[dict], write: bool = True) -> dict:
    areas_cfg = json.loads((CONFIG / "pharm_areas.json").read_text(encoding="utf-8"))
    links_cfg = json.loads((CONFIG / "pharm_links.json").read_text(encoding="utf-8"))
    clf = ActivityClassifier(areas_cfg)
    area_ids = [a["id"] for a in areas_cfg["areas"]]

    profiles = [json.loads(line) for line in PROFILES.read_text(encoding="utf-8").splitlines() if line.strip()]
    errors = [line for line in ERRORS.read_text(encoding="utf-8").splitlines() if line.strip()] if ERRORS.exists() else []

    by_binomial, by_thai = build_core_index(core_plants, links_cfg)
    excluded = {rid for rids in links_cfg.get("exclude", {}).values() for rid in rids}

    atlas, shards = [], {}
    activity_stats: dict[str, dict] = {}
    for prof in profiles:
        h = parse_heading(prof["profile_heading"])
        thai, english = split_names(prof.get("common_names", []))
        rid = prof["record_id"]
        area_refs, area_acts = Counter(), Counter()
        safety_severe, safety_general = [], []
        health_refs = non_med_refs = food_refs = 0
        acts = []
        for a in prof.get("biological_activities", []):
            name, refs = a["activity"].strip(), int(a.get("reference_count") or 0)
            c = clf.classify(name)
            acts.append({"name": name, "refs": refs, "url": a.get("references_url"),
                         "areas": c["areas"], "safety": c["safety"], "nonMedical": c["nonMedical"]})
            st = activity_stats.setdefault(name, {"plants": 0, "refs": 0, **c})
            st["plants"] += 1
            st["refs"] += refs
            if c["nonMedical"]:
                non_med_refs += refs
                continue
            if c["general"]:
                continue
            if c["safety"] == "severe":
                safety_severe.append({"name": name, "refs": refs})
                continue  # a harm study is not evidence of benefit: keep it out of area totals
            if c["safety"] == "general":
                safety_general.append({"name": name, "refs": refs})
                continue
            health_refs += refs
            for area in c["areas"]:
                area_refs[area] += refs
                area_acts[area] += 1
            if c["food"]:
                food_refs += refs
        acts.sort(key=lambda x: -x["refs"])
        articles = {k.replace(" ARTICLE(S)", "").title(): v.get("reference_count", 0)
                    for k, v in (prof.get("article_categories") or {}).items()}
        rec = {
            "id": f"pharm-{rid}",
            "recordId": rid,
            **h,
            "thaiNames": thai,
            "englishNames": english,
            "url": prof.get("profile_url"),
            "activityCount": len(acts),
            "totalRefs": sum(x["refs"] for x in acts),
            "healthRefs": health_refs,
            "nonMedicalRefs": non_med_refs,
            "foodSignal": food_refs,
            "articles": articles,
            "areaRefs": {k: area_refs[k] for k in area_ids if area_refs[k]},
            "areaActivities": {k: area_acts[k] for k in area_ids if area_acts[k]},
            "safetySevere": sorted(safety_severe, key=lambda x: -x["refs"]),
            "safetyRefs": sum(x["refs"] for x in safety_severe) + sum(x["refs"] for x in safety_general),
            "safetyGeneralRefs": sum(x["refs"] for x in safety_general),
            "topActivities": [{"name": x["name"], "refs": x["refs"]} for x in acts if not x["nonMedical"]][:6],
        }
        core_id, how = link_core(rec, by_binomial, by_thai, excluded)
        rec["core"] = core_id
        rec["coreMatch"] = how
        atlas.append(rec)
        shards[rid] = {"recordId": rid, "heading": prof["profile_heading"], "url": prof.get("profile_url"),
                       "retrievedAt": prof.get("retrieved_at"), "activities": acts}

    # Research depth, normalised across the whole atlas (log scale)
    max_health = max((r["healthRefs"] for r in atlas), default=0)
    for r in atlas:
        r["depth"] = log_norm(r["healthRefs"], max_health)

    # Core plant -> PHARM summary (a binomial can have several PHARM records; take the union)
    core_links = defaultdict(list)
    for r in atlas:
        if r["core"]:
            core_links[r["core"]].append(r)
    core_summary = {}
    for cid, recs in core_links.items():
        area = Counter()
        for r in recs:
            area.update(r["areaRefs"])
        core_summary[cid] = {
            "records": [r["recordId"] for r in recs],
            "match": recs[0]["coreMatch"],
            "healthRefs": sum(r["healthRefs"] for r in recs),
            "activityCount": sum(r["activityCount"] for r in recs),
            "areaRefs": dict(area.most_common()),
            "safetySevere": sorted({s["name"] for r in recs for s in r["safetySevere"]}),
            "depth": max(r["depth"] for r in recs),
            "url": recs[0]["url"],
        }

    quality = check_quality(profiles, atlas, errors, activity_stats, core_plants, core_summary, areas_cfg)

    if write:
        OUT.mkdir(parents=True, exist_ok=True)
        (OUT / "atlas.json").write_text(json.dumps({
            "source": "Mahidol University PHARM Database (medplant.mahidol.ac.th/pharm)",
            "retrievedAt": max((p.get("retrieved_at") or "" for p in profiles), default=""),
            "areas": [{"id": a["id"], "label": a["label"]} for a in areas_cfg["areas"]],
            "maxHealthRefs": max_health,
            "plants": atlas,
        }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        shard_dir = OUT / "pharm"
        shard_dir.mkdir(exist_ok=True)
        for old in shard_dir.glob("*.json"):
            old.unlink()
        for rid, shard in shards.items():
            (shard_dir / f"{rid}.json").write_text(json.dumps(shard, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        (OUT / "pharm_quality.json").write_text(json.dumps(quality, ensure_ascii=False, indent=1), encoding="utf-8")
        size = (OUT / "atlas.json").stat().st_size // 1024
        print(f"  wrote app/data/atlas.json ({size} KB), {len(shards)} shards in app/data/pharm/, pharm_quality.json")
    return {"atlas": atlas, "coreSummary": core_summary, "quality": quality, "shards": shards}


def check_quality(profiles, atlas, errors, stats, core_plants, core_summary, areas_cfg) -> dict:
    jsonl_rows = Counter()
    for p in profiles:
        for a in p.get("biological_activities", []):
            jsonl_rows[(p["record_id"], a["activity"].strip(), int(a.get("reference_count") or 0))] += 1
    csv_rows = Counter()
    if ACTIVITIES_CSV.exists():
        with ACTIVITIES_CSV.open(newline="", encoding="utf-8-sig") as f:
            for r in csv.DictReader(f):
                csv_rows[(r["record_id"], r["activity"].strip(), int(r["reference_count"] or 0))] += 1
    total_refs = sum(s["refs"] for s in stats.values())
    def mapped(s):
        return s["areas"] or s["nonMedical"] or s["general"] or s["safety"] or s["food"]
    mapped_refs = sum(s["refs"] for s in stats.values() if mapped(s))
    unmapped = sorted(((n, s["refs"], s["plants"]) for n, s in stats.items() if not mapped(s)), key=lambda x: -x[1])
    area_totals = Counter()
    for r in atlas:
        area_totals.update(r["areaRefs"])
    labels = {a["id"]: a["label"] for a in areas_cfg["areas"]}
    linked = set(core_summary)
    return {
        "profiles": len(profiles),
        "profilesWithActivities": sum(1 for r in atlas if r["activityCount"]),
        "activityRows": sum(jsonl_rows.values()),
        "distinctActivities": len(stats),
        "totalReferences": total_refs,
        "csvRows": sum(csv_rows.values()),
        "csvMatchesJsonl": csv_rows == jsonl_rows,
        "collectionErrors": len(errors),
        "duplicateBinomials": sorted(b for b, c in Counter(r["binomial"].lower() for r in atlas).items() if c > 1),
        "families": len({r["family"] for r in atlas}),
        "referencesMapped": round(mapped_refs / total_refs, 3) if total_refs else 0,
        "topUnmappedActivities": [{"name": n, "refs": refs, "plants": pl} for n, refs, pl in unmapped[:25]],
        "areaTotals": [{"id": k, "label": labels[k], "refs": v} for k, v in area_totals.most_common()],
        "plantsWithSevereSafety": sum(1 for r in atlas if r["safetySevere"]),
        "core": {
            "linked": len(linked),
            "total": len(core_plants),
            "byMatch": dict(Counter(s["match"] for s in core_summary.values())),
            "notLinked": sorted(p["id"] for p in core_plants if p["id"] not in linked),
        },
    }


def main() -> None:
    plants_path = OUT / "plants.json"
    if not plants_path.exists():
        sys.exit("Run scripts/build_data.py first (it builds plants.json and then calls this).")
    core = json.loads(plants_path.read_text(encoding="utf-8"))
    res = build_atlas(core)
    q = res["quality"]
    print(f"  {q['profiles']} PHARM plants, {q['activityRows']} activity rows, {q['core']['linked']}/{q['core']['total']} core plants linked")


if __name__ == "__main__":
    main()
