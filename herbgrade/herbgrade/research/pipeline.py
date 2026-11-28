"""Runs a full research query: parse -> search all sources in parallel -> merge -> classify -> verdict -> (AI)."""
from __future__ import annotations

import hashlib
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from . import llm, orgs
from .cache import Cache
from .classify import DESIGNS, classify_paper
from .http import Http
from .lexicon import load_atlas, load_lexicon, load_plants, parse_hypothesis, resolve_subject
from .sources import PAPER_SOURCES, search_trials
from .verdict import VERDICTS, build_verdict

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CACHE = ROOT / ".cache" / "research.sqlite"
MAX_OUTCOME_TERMS = 10
PHARM_DIR = ROOT / "app" / "data" / "pharm"
EVIDENCE_FILE = ROOT / "app" / "data" / "evidence.json"
_evidence_cache: dict = {}


def curated_evidence(subject_id: str, pharm_records: list[str], path: Path = EVIDENCE_FILE) -> list[dict]:
    """Records from the curated Thai evidence index that are ABOUT this subject, strongest first."""
    if not path.exists():
        return []
    key = str(path)
    if key not in _evidence_cache:
        _evidence_cache[key] = json.loads(path.read_text(encoding="utf-8"))
    ev = _evidence_cache[key]
    ids = [x["id"] for x in ev["byCore"].get(subject_id, []) if x["role"] == "subject"]
    for rid in pharm_records:
        ids += [x["id"] for x in ev["byAtlas"].get(f"pharm-{rid}", []) if x["role"] == "subject"]
    order = ["human-rct", "human-controlled", "review", "clinical-guidance", "synthesis", "animal", "in-vitro",
             "analytical", "traditional", "official", "gap", "catalogue", "other"]
    by_id = {r["id"]: r for r in ev["records"]}
    recs = [by_id[i] for i in dict.fromkeys(ids) if i in by_id]
    recs.sort(key=lambda r: order.index(r["tier"]) if r["tier"] in order else 99)
    keep = ("id", "recordType", "typeLabel", "tier", "tierLabel", "human", "title", "studyOrDataType", "populationOrModel",
            "keyFindingOrCoverage", "limitationsOrInterpretation", "evidenceLevel", "sourceTitle", "sourceUrls",
            "doiOrIdentifier", "interactingAgentB", "interactionDirection", "interactionStatus", "clinicalTrialIdStatus")
    return [{k: r[k] for k in keep if k in r} for r in recs]


def pharm_prior(record_ids: list[str], outcome_ids: list[str], shard_dir: Path = PHARM_DIR) -> dict | None:
    """What the Mahidol PHARM database already lists for this plant and these health areas."""
    shards = []
    for rid in record_ids:
        f = shard_dir / f"{rid}.json"
        if f.exists():
            shards.append(json.loads(f.read_text(encoding="utf-8")))
    if not shards:
        return None
    acts_all = [a for s in shards for a in s["activities"] if not a["nonMedical"]]
    acts = [a for a in acts_all if not a["safety"]]  # harm studies are listed separately
    wanted = set(outcome_ids)
    matched = sorted((a for a in acts if wanted & set(a["areas"])), key=lambda a: -a["refs"])
    area_refs: dict[str, int] = {}
    for a in acts:
        for ar in a["areas"]:
            area_refs[ar] = area_refs.get(ar, 0) + a["refs"]
    return {
        "records": [{"recordId": s["recordId"], "heading": s["heading"], "url": s["url"]} for s in shards],
        "healthRefs": sum(a["refs"] for a in acts),
        "areaRefs": dict(sorted(area_refs.items(), key=lambda kv: -kv[1])),
        "outcomeRefs": sum(a["refs"] for a in matched),
        "matched": [{"name": a["name"], "refs": a["refs"], "url": a["url"]} for a in matched[:12]],
        "safety": sorted(({"name": a["name"], "refs": a["refs"], "url": a["url"]} for a in acts_all if a["safety"] == "severe"),
                         key=lambda a: -a["refs"])[:8],
    }


def norm_title(t: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (t or "").lower())[:120]


def merge_papers(lists: list[list[dict]]) -> list[dict]:
    """Merge duplicates found by several sources (same PMID, DOI or title)."""
    merged: list[dict] = []
    index: dict[str, dict] = {}
    for papers in lists:
        for p in papers:
            keys = [k for k in (f"pmid:{p['pmid']}" if p.get("pmid") else None,
                                f"doi:{p['doi']}" if p.get("doi") else None,
                                f"t:{norm_title(p['title'])}" if norm_title(p.get("title")) else None) if k]
            existing = next((index[k] for k in keys if k in index), None)
            if existing is None:
                existing = dict(p)
                merged.append(existing)
            else:
                existing["sources"] = list(dict.fromkeys(existing["sources"] + p["sources"]))
                for f in ("pmid", "pmcid", "doi", "journal", "year", "authors", "citedBy"):
                    if not existing.get(f) and p.get(f):
                        existing[f] = p[f]
                if p.get("sections") and not existing.get("sections"):
                    existing["sections"] = p["sections"]
                    existing["abstract"] = p["abstract"]  # PubMed's structured abstract is the best copy
                elif len(p.get("abstract") or "") > len(existing.get("abstract") or ""):
                    existing["abstract"] = p["abstract"]
                existing["pubTypes"] = list(dict.fromkeys(existing["pubTypes"] + p["pubTypes"]))
                existing["openAccess"] = existing["openAccess"] or p["openAccess"]
                existing["affiliations"] = list(dict.fromkeys(existing.get("affiliations", []) + p.get("affiliations", [])))[:60]
                if p.get("pmid") and "pubmed" in (p.get("url") or ""):
                    existing["url"] = p["url"]
            for k in keys:
                index[k] = existing
    for p in merged:
        p["id"] = (f"PMID:{p['pmid']}" if p.get("pmid") else f"DOI:{p['doi']}" if p.get("doi")
                   else "T:" + hashlib.sha1(norm_title(p["title"]).encode()).hexdigest()[:10])
    return merged


def sort_key(p: dict):
    return (not p["onTopic"], -DESIGNS[p["design"]]["weight"], -p["relevance"], -(p.get("year") or 0))


def run_research(subject: str, hypothesis: str = "", sources: list[str] | None = None,
                 per_source: int = 40, year_from: int | None = None, use_ai: bool = True,
                 http: Http | None = None, plants: dict | None = None, lexicon: dict | None = None,
                 atlas: list[dict] | None = None) -> dict:
    started = time.time()
    lexicon = lexicon if lexicon is not None else load_lexicon()
    plants = plants if plants is not None else load_plants()
    atlas = atlas if atlas is not None else load_atlas()
    http = http or Http(Cache(DEFAULT_CACHE))
    sources = [s for s in (sources or ["europepmc", "pubmed", "openalex", "trials", "orgs"])
               if s in PAPER_SOURCES or s in ("trials", "orgs")]

    subj = resolve_subject(subject, plants, lexicon, atlas)
    hyp = parse_hypothesis(hypothesis, subj, lexicon)
    outcome_terms = hyp.terms[:MAX_OUTCOME_TERMS]

    status: dict[str, dict] = {}

    def run_source(key: str, terms: list[str]):
        name, fn = PAPER_SOURCES[key]
        t0 = time.time()
        try:
            found = fn(http, terms, outcome_terms, limit=per_source, year_from=year_from)
            status[key] = {"name": name, "ok": True, "count": len(found), "seconds": round(time.time() - t0, 1)}
            return found
        except Exception as e:  # one failing source shouldn't sink the query
            status[key] = {"name": name, "ok": False, "count": 0, "error": str(e)[:200]}
            return []

    paper_keys = [s for s in sources if s in PAPER_SOURCES]
    recent_from = datetime.now(timezone.utc).year - orgs.RECENT_YEARS + 1
    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = {k: pool.submit(run_source, k, subj.terms) for k in paper_keys}
        # who is researching the subject: four more lookups, in parallel with the paper searches
        signals_future = pool.submit(orgs.fetch_signals, http, subj.terms, recent_from) if "orgs" in sources else None
        trials_future = pool.submit(search_trials, http, subj.terms, outcome_terms, 20, year_from) if "trials" in sources else None
        results = [futures[k].result() for k in paper_keys]
        trials = []
        if trials_future:
            try:
                trials = trials_future.result()
                status["trials"] = {"name": "ClinicalTrials.gov", "ok": True, "count": len(trials)}
            except Exception as e:
                status["trials"] = {"name": "ClinicalTrials.gov", "ok": False, "count": 0, "error": str(e)[:200]}

        signals = signals_future.result() if signals_future else None

    papers = merge_papers(results)
    used_marker = False
    if not papers and subj.markers:
        # Nothing on the herb itself: fall back to its marker compound, and say so.
        used_marker = True
        with ThreadPoolExecutor(max_workers=3) as pool:
            fallback = [f.result() for f in [pool.submit(run_source, k, subj.markers) for k in paper_keys]]
        papers = merge_papers(fallback)

    match_terms = subj.terms + (subj.markers if used_marker else [])
    for p in papers:
        classify_paper(p, match_terms, outcome_terms, hyp.claim)
    papers.sort(key=sort_key)

    verdict = build_verdict(papers, trials, hyp, subj)
    if used_marker:
        verdict["caveats"].insert(0, f"No papers named {subj.label} directly; these results are about its marker compound ({', '.join(subj.markers)}).")

    ai = {"available": llm.available(), "used": False}
    if use_ai and ai["available"] and papers:
        try:
            top = [p for p in papers if p["onTopic"] and p["abstract"]][:30]
            reviews = llm.review_papers(http, top, subj.label, hypothesis or f"research on {subj.label}")
            for p in papers:
                r = reviews.get(p["id"])
                if not r:
                    continue
                if r.get("design") in DESIGNS:
                    p["design"], p["designLabel"] = r["design"], DESIGNS[r["design"]]["label"]
                    p["human"] = DESIGNS[r["design"]]["human"]
                if r.get("direction") in ("supports", "against", "mixed", "unclear"):
                    p["direction"] = r["direction"]
                if r.get("route"):
                    p["route"] = r["route"]
                p["onTopic"] = bool(r.get("relevant", p["onTopic"]))
                p["aiNote"] = r.get("note", "")
                p["method"] = "ai"
            papers.sort(key=sort_key)
            verdict = build_verdict(papers, trials, hyp, subj)
            verdict["method"] = "rules + AI reading"
            summary = llm.synthesise(http, [p for p in papers if p["onTopic"] and p["abstract"]][:20],
                                     trials, subj.label, hypothesis, verdict)
            if summary.get("verdict") in VERDICTS:
                summary["verdictLabel"] = VERDICTS[summary["verdict"]]
            ai.update({"used": True, **summary})
        except Exception as e:
            ai["error"] = str(e)[:300]

    landscape = None
    if signals is not None:
        try:
            landscape = orgs.build_landscape(http, subj.terms, papers, trials, signals=signals)
            ok = sum(1 for v in landscape["status"].values() if v["ok"])
            status["orgs"] = {"name": "Who is researching", "ok": ok > 0, "count": sum(len(g["orgs"]) for g in landscape["groups"]),
                              **({} if ok else {"error": "; ".join(v.get("error", "") for v in landscape["status"].values())[:200]})}
        except Exception as e:
            status["orgs"] = {"name": "Who is researching", "ok": False, "count": 0, "error": str(e)[:200]}
    for p in papers:
        p.pop("affiliations", None)  # raw strings are only needed to find organisations

    prior = pharm_prior(subj.pharm_records, [o["id"] for o in hyp.outcomes]) if subj.pharm_records else None
    curated = curated_evidence(subj.id, subj.pharm_records)

    return {
        "subject": {"id": subj.id, "label": subj.label, "terms": subj.terms, "markers": subj.markers,
                    "source": subj.source, "usedMarkerFallback": used_marker},
        "pharm": prior,
        "curated": curated,
        "hypothesis": {"text": hypothesis, "claim": hyp.claim, "terms": outcome_terms,
                       "outcomes": [{"id": o["id"], "label": o["label"]} for o in hyp.outcomes]},
        "options": {"sources": sources, "perSource": per_source, "yearFrom": year_from},
        "verdict": verdict,
        "ai": ai,
        "papers": papers,
        "trials": trials,
        "landscape": landscape,
        "sourceStatus": status,
        "fixture": bool(getattr(http, "fixture", False)),
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "seconds": round(time.time() - started, 1),
    }
