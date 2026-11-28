#!/usr/bin/env python3
"""Build HerbGrade's app data from the four raw CSVs.

Inputs (data/raw/):
  thai_food_plants_database.csv                 70 plants: compounds, uses, lab evidence
  thai_dish_filled_complete.csv                 324 dishes (the working dish table)
  thai_dish.csv                                 325-row original draft (used for provenance)
  thai_dish_filled_complete_analysis_copy.csv   checked for being a duplicate

Config (config/):
  ingredient_rules.json   dish -> plant matching rules
  plants_extra.json       English names, marker compounds, hero flags
  markets.json, grading.json  copied through for the app

Outputs (app/data/):
  plants.json, dishes.json, markets.json, grading.json, quality.json

Standard library only. Run:  python3 scripts/build_data.py
"""
from __future__ import annotations

import csv
import hashlib
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
RAW = ROOT / "data" / "raw"
CONFIG = ROOT / "config"
OUT = ROOT / "app" / "data"

PLANTS_CSV = RAW / "thai_food_plants_database.csv"
DISHES_CSV = RAW / "thai_dish_filled_complete.csv"
DRAFT_CSV = RAW / "thai_dish.csv"
COPY_CSV = RAW / "thai_dish_filled_complete_analysis_copy.csv"

STRAINS = {
    "Antibacterial: S. aureus": "S. aureus",
    "Antibacterial: E. coli": "E. coli",
    "Antibacterial: P. aeruginosa": "P. aeruginosa",
    "Antibacterial: K. pneumoniae": "K. pneumoniae",
}
REF_COLUMNS = [
    "Refs (phytochemicals)", "Refs (medicinal uses)", "Refs (anti-inflammatory)",
    "Refs (antibacterial)", "Refs (antiviral)",
]
REF_GROUP_LABELS = {
    "Refs (phytochemicals)": "Phytochemistry",
    "Refs (medicinal uses)": "Traditional use & pharmacology",
    "Refs (anti-inflammatory)": "Anti-inflammatory assays",
    "Refs (antibacterial)": "Antibacterial tests",
    "Refs (antiviral)": "Antiviral tests",
}
REGION_MAP = {"Northern": "North", "Southern": "South"}
EMPTY = {"", "–", "-", "—"}


# ---------------------------------------------------------------- helpers
def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8-sig") as f:  # tolerate a BOM
        return list(csv.DictReader(f))


def clean(value: str | None) -> str | None:
    """Trim a cell; return None for blanks and dash placeholders."""
    if value is None:
        return None
    value = value.strip()
    return None if value in EMPTY else value


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def plant_id(botanical: str) -> str:
    """'Allium cepa var. aggregatum G. Don' -> 'allium-cepa-aggregatum'.
    Drops hybrid signs (x) and the authority."""
    tokens = botanical.replace("×", " ").split()
    pid = [tokens[0], tokens[1]]
    if "var." in tokens:
        pid.append(tokens[tokens.index("var.") + 1])
    return slugify(" ".join(pid))


def split_refs(text: str | None) -> list[str]:
    if not text:
        return []
    return [r.strip() for r in text.split(";") if r.strip()]


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# ---------------------------------------------------------------- plants
def build_plants(rows: list[dict[str, str]], extra: dict) -> list[dict]:
    plants = []
    for r in rows:
        botanical = r["Botanical name"].strip()
        pid = plant_id(botanical)
        ex = extra.get(pid, {})

        strains = {}
        for col, label in STRAINS.items():
            v = clean(r.get(col))
            strains[label] = {"+": "positive", "−": "negative", "-": "negative"}.get(v or "", "not tested")
        ab_pos = sum(1 for v in strains.values() if v == "positive")

        antiviral = clean(r.get("Antiviral activity"))
        ai_model = clean(r.get("Anti-inflammatory: assay/model"))

        # citations grouped by topic (for the evidence map on Core herbs), and the full de-duplicated list
        reference_groups = {
            REF_GROUP_LABELS[col]: sorted(set(split_refs(clean(r.get(col))))) for col in REF_COLUMNS
        }
        refs = sorted({ref for group in reference_groups.values() for ref in group})

        plants.append({
            "id": pid,
            "no": int(r["No"]),
            "family": r["Family"].strip(),
            "botanical": botanical,
            "binomial": " ".join(botanical.replace("×", "").split()[:2]),
            "english": ex.get("english"),
            "local": r["Local name (romanized)"].strip(),
            "thai": r["Thai name"].strip(),
            "foodPreparation": clean(r.get("Food preparation")),
            "partUsedAsFood": clean(r.get("Part used as food")),
            "phytochemicals": clean(r.get("Phytochemicals")),
            "medicinalPart": clean(r.get("Medicinal part")),
            "ethnomedicinalUses": clean(r.get("Ethnomedicinal uses")),
            "pharmacology": clean(r.get("Pharmacological properties")),
            "antiInflammatory": {
                "sample": clean(r.get("Anti-inflammatory: tested sample")),
                "model": ai_model,
                "result": clean(r.get("Anti-inflammatory: results & mechanisms")),
                "refs": clean(r.get("Refs (anti-inflammatory)")),
            } if ai_model else None,
            "antibacterial": strains,
            "antibacterialRefs": clean(r.get("Refs (antibacterial)")),
            "antiviral": {
                "activity": antiviral,
                "dose": clean(r.get("Antiviral dose (as printed)")),
                "refs": clean(r.get("Refs (antiviral)")),
            } if antiviral else None,
            "evidence": {
                "antibacterialPositive": ab_pos,
                "hasAntiviral": bool(antiviral),
                "hasAntiInflammatoryAssay": bool(ai_model),
                # 0-7: strains positive (0-4) + 2 for antiviral data + 1 for an anti-inflammatory assay
                "score": ab_pos + (2 if antiviral else 0) + (1 if ai_model else 0),
                "referenceCount": len(refs),
            },
            "references": refs,
            "referenceGroups": reference_groups,
            "marker": ex.get("marker"),
            "supply": ex.get("supply"),
            "hero": bool(ex.get("hero")),
        })
    return plants


# ---------------------------------------------------------------- dishes
def build_dishes(rows: list[dict[str, str]], draft_rows: list[dict[str, str]]) -> list[dict]:
    # Index draft rows by name + occurrence so duplicate names (Khao Mao, Roti) pair up in order.
    draft_by_key: dict[tuple[str, int], dict[str, str]] = {}
    seen: Counter = Counter()
    for d in draft_rows:
        name = d["en_name"].strip()
        draft_by_key[(name, seen[name])] = d
        seen[name] += 1

    dishes, used_ids, seen = [], Counter(), Counter()
    for r in rows:
        name = r["en_name"].strip()
        occurrence = seen[name]
        seen[name] += 1

        base = slugify(name)
        used_ids[base] += 1
        did = base if used_ids[base] == 1 else f"{base}-{used_ids[base]}"

        region_raw = r["region"].strip()
        draft = draft_by_key.get((name, occurrence))
        filled = []
        if draft:
            for field in ("ingredients", "province", "region"):
                if draft.get(field, "").strip() == "Unknown" and r[field].strip() != "Unknown":
                    filled.append(field)

        dishes.append({
            "id": did,
            "name": name,
            "thai": r["th_name"].strip(),
            "ingredientsRaw": r["ingredients"].strip(),
            "ingredients": [s.strip() for s in re.split(r"[+,]", r["ingredients"]) if s.strip()],
            "course": r["course"].strip().lower(),
            "province": r["province"].strip(),
            "region": REGION_MAP.get(region_raw, region_raw),
            "regionRaw": region_raw,
            "provenance": {"inDraft": draft is not None, "filledFields": filled},
            "genericHerbs": bool(re.search(r"\bherbs\b", r["ingredients"], re.I)),
        })
    return dishes


# ---------------------------------------------------------------- links
def build_links(dishes: list[dict], plants: list[dict], rules: dict) -> tuple[list[dict], list[str]]:
    """Return link records {dish, plant, source, detail} and any unknown plant ids in the rules."""
    plant_ids = {p["id"] for p in plants}
    by_name = defaultdict(list)
    for d in dishes:
        by_name[d["name"]].append(d["id"])

    unknown: set[str] = set()
    links: dict[tuple[str, str], dict] = {}
    rank = {"ingredient": 0, "plant_db": 1, "paste": 2, "recipe": 3}

    def add(dish_id: str, pid: str, source: str, detail: str) -> None:
        if pid not in plant_ids:
            unknown.add(pid)
            return
        key = (dish_id, pid)
        # Keep the strongest source when several rules link the same pair.
        if key not in links or rank[source] < rank[links[key]["source"]]:
            links[key] = {"dish": dish_id, "plant": pid, "source": source, "detail": detail}

    direct = [(re.compile(x["pattern"]), x["plant"]) for x in rules["direct"]]
    pastes = [(re.compile(x["pattern"]), x["label"], x["plants"]) for x in rules["pastes"]]

    for d in dishes:
        text = d["ingredientsRaw"].lower()
        for rx, pid in direct:
            m = rx.search(text)
            if m:
                add(d["id"], pid, "ingredient", m.group(0))
        for rx, label, pids in pastes:
            if rx.search(text):
                for pid in pids:
                    add(d["id"], pid, "paste", label)

    for recipe in rules["recipes"]:
        for did in by_name.get(recipe["dish"], []):
            for pid in recipe["plants"]:
                add(did, pid, "recipe", f"Typical {recipe['dish']} recipe")

    aliases = {k: v for k, v in rules["plant_db_dish_aliases"].items() if not k.startswith("_")}
    for p in plants:
        prep = (p["foodPreparation"] or "").lower()
        for alias, dish_name in aliases.items():
            if alias.lower() in prep:
                for did in by_name.get(dish_name, []):
                    add(did, p["id"], "plant_db", f"Plants file: \"{alias}\"")

    return sorted(links.values(), key=lambda x: (x["dish"], x["plant"])), sorted(unknown)


# ---------------------------------------------------------------- quality
def build_quality(dishes, draft_rows, plants, links, unknown_ids, copy_identical) -> dict:
    direct_dishes = {l["dish"] for l in links if l["source"] in ("ingredient", "plant_db")}
    any_dishes = {l["dish"] for l in links}
    linked_plants = {l["plant"] for l in links}
    names = Counter(d["name"] for d in dishes)
    draft_names = Counter(d["en_name"].strip() for d in draft_rows)
    return {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "files": {
            "plants": {"rows": len(plants)},
            "dishes": {"rows": len(dishes)},
            "draft": {
                "rows": len(draft_rows),
                "unknownIngredients": sum(1 for d in draft_rows if d["ingredients"].strip() == "Unknown"),
                "duplicateNames": sorted(n for n, c in draft_names.items() if c > 1),
            },
            "analysisCopy": {"identicalToDishTable": copy_identical},
        },
        "dishes": {
            "filledFromDraft": sum(1 for d in dishes if d["provenance"]["filledFields"]),
            "notInDraft": [d["name"] for d in dishes if not d["provenance"]["inDraft"]],
            "duplicateNames": sorted(n for n, c in names.items() if c > 1),
            "genericHerbs": sum(1 for d in dishes if d["genericHerbs"]),
            "curryPaste": sum(1 for d in dishes if "curry paste" in d["ingredientsRaw"].lower()),
            "regionLabelsRaw": dict(Counter(d["regionRaw"] for d in dishes)),
            "regionLabelsClean": dict(Counter(d["region"] for d in dishes)),
            "withDirectLink": len(direct_dishes),
            "withAnyLink": len(any_dishes),
            "withNoLink": len(dishes) - len(any_dishes),
        },
        "links": {
            "total": len(links),
            "bySource": dict(Counter(l["source"] for l in links)),
            "unknownPlantIdsInRules": unknown_ids,
        },
        "plants": {
            "linkedToDishes": len(linked_plants),
            "notLinked": len(plants) - len(linked_plants),
            "withMarker": sum(1 for p in plants if p["marker"]),
            "withAntiviral": sum(1 for p in plants if p["evidence"]["hasAntiviral"]),
            "withAntiInflammatoryAssay": sum(1 for p in plants if p["evidence"]["hasAntiInflammatoryAssay"]),
            "antibacterialAllFour": sum(1 for p in plants if p["evidence"]["antibacterialPositive"] == 4),
            "supplyKnown": sum(1 for p in plants if p["supply"] is not None),
        },
    }


# ---------------------------------------------------------------- main
def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(name: str, data) -> None:
    path = OUT / name
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"  wrote {path.relative_to(ROOT)} ({path.stat().st_size // 1024} KB)")


def build(write_pharm: bool = False) -> dict:
    rules = load_json(CONFIG / "ingredient_rules.json")
    extra = load_json(CONFIG / "plants_extra.json")["plants"]

    plants = build_plants(read_csv(PLANTS_CSV), extra)
    missing_extra = sorted({p["id"] for p in plants} - set(extra))
    if missing_extra:
        print(f"  warning: no plants_extra entry for {missing_extra}", file=sys.stderr)

    draft_rows = read_csv(DRAFT_CSV)
    dishes = build_dishes(read_csv(DISHES_CSV), draft_rows)
    links, unknown = build_links(dishes, plants, rules)
    if unknown:
        print(f"  warning: rules name unknown plant ids {unknown}", file=sys.stderr)

    # Attach links both ways so the app needs no joins.
    by_dish, by_plant = defaultdict(list), defaultdict(list)
    for l in links:
        by_dish[l["dish"]].append({"plant": l["plant"], "source": l["source"], "detail": l["detail"]})
        by_plant[l["plant"]].append({"dish": l["dish"], "source": l["source"], "detail": l["detail"]})
    for d in dishes:
        d["plants"] = by_dish.get(d["id"], [])
    for p in plants:
        p["dishes"] = by_plant.get(p["id"], [])

    # PHARM database (Mahidol University): plant atlas + research profile for the core plants
    pharm_quality = None
    ph = {"atlas": []}
    import build_pharm
    if build_pharm.PROFILES.exists():
        ph = build_pharm.build_atlas(plants, write=write_pharm)
        for p in plants:
            p["pharm"] = ph["coreSummary"].get(p["id"])
        pharm_quality = ph["quality"]
    else:
        print("  note: data/raw/pharm_profiles.jsonl not found; skipping the PHARM atlas", file=sys.stderr)

    # Curated Thai traditional medicine evidence index: trials, formulas, marker chemistry, interactions
    evidence_quality = None
    import build_evidence
    if build_evidence.RAW.exists():
        atlas_plants = ph["atlas"] if build_pharm.PROFILES.exists() else []
        ev = build_evidence.build_evidence(plants, atlas_plants, write=write_pharm)
        by_id = {r["id"]: r for r in ev["records"]}
        for p in plants:
            refs = ev["byCore"].get(p["id"], [])
            subject = [by_id[x["id"]] for x in refs if x["role"] == "subject"]
            p["curated"] = {
                "records": len(refs),
                "subject": len(subject),
                "human": sum(1 for r in subject if r["human"]),
                "interactions": sum(1 for r in subject if r["recordType"] == "interaction_evidence"),
                "markerEvidence": ev["markers"].get(p["id"], []),
            } if refs else None
            # A published assay method gives a herb without a configured marker its marker
            if not p["marker"] and ev["markers"].get(p["id"]):
                first = ev["markers"][p["id"]][0]
                items = [x.strip() for x in first["markers"].split(";") if x.strip() and "artifact" not in x.lower()]
                p["marker"] = " / ".join(items[:2])
                p["markerSource"] = first["record"]
        evidence_quality = ev["quality"]

    copy_identical = COPY_CSV.exists() and sha256(COPY_CSV) == sha256(DISHES_CSV)
    quality = build_quality(dishes, draft_rows, plants, links, unknown, copy_identical)
    quality["pharm"] = pharm_quality
    quality["evidence"] = evidence_quality
    return {
        "plants": plants,
        "dishes": dishes,
        "quality": quality,
        "markets": load_json(CONFIG / "markets.json"),
        "grading": load_json(CONFIG / "grading.json"),
        "research_lexicon": load_json(CONFIG / "research_lexicon.json"),
    }


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    print("Building HerbGrade data")
    data = build(write_pharm=True)
    for name in ("plants", "dishes", "quality", "markets", "grading", "research_lexicon"):
        write_json(f"{name}.json", data[name])
    q = data["quality"]
    print(f"  {q['files']['plants']['rows']} plants, {q['files']['dishes']['rows']} dishes, "
          f"{q['links']['total']} dish-plant links {q['links']['bySource']}")


if __name__ == "__main__":
    main()
