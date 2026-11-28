"""Who is researching a subject: big tech, research companies, leading universities and research institutes.

Three signals, all from free official APIs:
  1. OpenAlex grouped counts: how many works on the subject list an author at each institution,
     for all years, for the last three years ("active now"), and for companies only.
  2. ClinicalTrials.gov: trials of the subject that are still running, with sponsors and collaborators.
  3. The papers already retrieved for the hypothesis: their author affiliations.

Institutions are put into groups by config/research_orgs.json (name patterns). An organisation is
listed because its people published on, or sponsor a trial of, the subject. That is not an endorsement
and says nothing about what the research found.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

from .sources import CTGOV, OPENALEX, parse_trials, quote_terms

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "config" / "research_orgs.json"

ONGOING = ("RECRUITING", "NOT_YET_RECRUITING", "ACTIVE_NOT_RECRUITING", "ENROLLING_BY_INVITATION")
RECENT_YEARS = 3  # this year and the two before it count as "active now"
SPONSOR_CLASS = {"INDUSTRY": "Industry", "NIH": "US NIH", "FED": "US federal", "OTHER_GOV": "Government",
                 "NETWORK": "Research network", "INDIV": "Individual", "OTHER": "University or other", "AMBIG": "Unclear"}


class OrgMatcher:
    """Matches institution, affiliation and sponsor names to the organisations in research_orgs.json."""

    def __init__(self, cfg: dict):
        self.groups = [{"id": g["id"], "label": g["label"], "thai": g.get("thai", "")} for g in cfg["groups"]]
        self.orgs = [(g["id"], o["name"], bool(o.get("thai")), re.compile(o["match"], re.I))
                     for g in cfg["groups"] for o in g["orgs"]]

    def match(self, text: str) -> list[tuple[str, str, bool]]:
        """Every listed organisation named in the text (an affiliation can name several)."""
        if not text:
            return []
        seen, out = set(), []
        for gid, name, thai, rx in self.orgs:
            if name not in seen and rx.search(text):
                seen.add(name)
                out.append((gid, name, thai))
        return out

    def first(self, text: str):
        found = self.match(text)
        return found[0] if found else None


def load_orgs(path: Path = CONFIG) -> OrgMatcher:
    return OrgMatcher(json.loads(path.read_text(encoding="utf-8")))


# ------------------------------------------------------------------ API calls
def openalex_institutions(http, terms: list[str], extra_filters: list[str] | None = None) -> dict:
    """Works on the subject grouped by author institution. Returns the total and the top groups by count."""
    filters = ["type:article|review", *(extra_filters or [])]
    url = http.build_url(OPENALEX, {
        "search": f"({quote_terms(terms)})", "filter": ",".join(filters),
        "group_by": "authorships.institutions.id", "mailto": http.email,
    })
    return parse_institution_groups(http.get_json(url))


def parse_institution_groups(data: dict) -> dict:
    groups = []
    for g in data.get("group_by") or []:
        key = g.get("key")
        if not key or str(key).lower() == "unknown" or not g.get("key_display_name"):
            continue
        groups.append({"id": key, "name": g["key_display_name"], "count": int(g.get("count") or 0)})
    groups.sort(key=lambda g: -g["count"])
    return {"total": int((data.get("meta") or {}).get("count") or 0), "groups": groups}


def ongoing_trials(http, terms: list[str], limit: int = 50) -> list[dict]:
    """Registered trials of the subject that are recruiting, about to start, or running."""
    url = http.build_url(CTGOV, {
        "query.intr": " OR ".join(terms), "filter.overallStatus": "|".join(ONGOING),
        "pageSize": min(limit, 100), "format": "json",
    })
    return parse_trials(http.get_json(url))


# ------------------------------------------------------------------ assembly
def _entry(book: dict, gid: str, name: str, thai: bool) -> dict:
    if name not in book:
        book[name] = {"name": name, "group": gid, "thai": thai, "works": 0, "recentWorks": 0, "openalexNames": [],
                      "papers": [], "paperCount": 0, "trials": [], "latestYear": None}
    return book[name]


def fetch_signals(http, terms: list[str], recent_from: int) -> dict:
    """The four API lookups, run in parallel. Each can fail on its own without hiding the others."""
    from concurrent.futures import ThreadPoolExecutor

    empty = {"total": 0, "groups": []}
    jobs = {
        "all": ("OpenAlex institutions, all years", lambda: openalex_institutions(http, terms), empty),
        "recent": (f"OpenAlex institutions since {recent_from}",
                   lambda: openalex_institutions(http, terms, [f"from_publication_date:{recent_from}-01-01"]), empty),
        "companies": ("OpenAlex companies", lambda: openalex_institutions(http, terms, ["authorships.institutions.type:company"]), empty),
        "ongoing": ("ClinicalTrials.gov ongoing trials", lambda: ongoing_trials(http, terms), []),
    }
    out, status = {}, {}

    def run(key):
        label, fn, default = jobs[key]
        try:
            res = fn()
            status[key] = {"name": label, "ok": True}
            return res
        except Exception as e:
            status[key] = {"name": label, "ok": False, "error": str(e)[:200]}
            return default

    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = {k: pool.submit(run, k) for k in jobs}
        for k, f in futures.items():
            out[k] = f.result()
    out["status"] = status
    return out


def build_landscape(http, terms: list[str], papers: list[dict], trials: list[dict],
                    matcher: OrgMatcher | None = None, now_year: int | None = None,
                    signals: dict | None = None) -> dict:
    """Assemble the landscape. Pass `signals` from fetch_signals() to reuse lookups made in parallel."""
    matcher = matcher or load_orgs()
    year = now_year or datetime.now(timezone.utc).year
    recent_from = year - RECENT_YEARS + 1
    if signals is None:
        signals = fetch_signals(http, terms, recent_from) if http is not None else \
            {"all": {"total": 0, "groups": []}, "recent": {"total": 0, "groups": []},
             "companies": {"total": 0, "groups": []}, "ongoing": [], "status": {}}
    all_years, recent, companies, running = signals["all"], signals["recent"], signals["companies"], signals["ongoing"]
    status = signals.get("status", {})
    book: dict[str, dict] = {}

    # 1. publication counts per organisation (several OpenAlex institutions can roll up to one organisation)
    recent_by_id = {g["id"]: g["count"] for g in recent["groups"]}
    recent_by_name = {}
    for g in recent["groups"]:
        m = matcher.first(g["name"])
        if m:
            recent_by_name[m[1]] = recent_by_name.get(m[1], 0) + g["count"]
    for g in all_years["groups"] + [x for x in companies["groups"] if x["id"] not in {a["id"] for a in all_years["groups"]}]:
        m = matcher.first(g["name"])
        if not m:
            continue
        e = _entry(book, *m)
        if g["name"] not in e["openalexNames"]:
            e["openalexNames"].append(g["name"])
            e["works"] += g["count"]
    for name, n in recent_by_name.items():
        e = book.get(name)
        if e is None:
            gid, _, thai = next(x for x in matcher.orgs if x[1] == name)[:3]
            e = _entry(book, gid, name, thai)
        e["recentWorks"] = n

    # 2. ongoing trials: the dedicated lookup plus any running trial from the hypothesis search
    by_nct = {}
    for t in running + [t for t in trials if t.get("status") in ONGOING]:
        if t.get("nct") and t["nct"] not in by_nct:
            by_nct[t["nct"]] = t
    ongoing = []
    for t in by_nct.values():
        parties = [("Lead sponsor", t.get("sponsor") or {})] + [("Collaborator", c) for c in t.get("collaborators") or []]
        matched = []
        for role, party in parties:
            for gid, name, thai in matcher.match(party.get("name", "")):
                e = _entry(book, gid, name, thai)
                if t["nct"] not in {x["nct"] for x in e["trials"]}:
                    e["trials"].append({"nct": t["nct"], "title": t["title"], "status": t["status"], "role": role, "url": t.get("url")})
                matched.append(name)
        sponsor = t.get("sponsor") or {}
        ongoing.append({"nct": t["nct"], "title": t["title"], "status": t["status"], "start": t.get("start", ""),
                        "phases": t.get("phases", []), "enrollment": t.get("enrollment"), "url": t.get("url"),
                        "sponsor": sponsor.get("name", ""), "sponsorClass": SPONSOR_CLASS.get(sponsor.get("class", ""), sponsor.get("class", "")),
                        "collaborators": [c.get("name", "") for c in t.get("collaborators") or []],
                        "orgs": list(dict.fromkeys(matched))})
    ongoing.sort(key=lambda t: t["start"] or "", reverse=True)  # newest first...
    ongoing.sort(key=lambda t: t["status"] != "RECRUITING")       # ...with recruiting trials on top

    # 3. the papers in this result, by affiliation
    for p in papers:
        names = []
        for aff in p.get("affiliations") or []:
            for gid, name, thai in matcher.match(aff):
                if name not in names:
                    names.append(name)
                    e = _entry(book, gid, name, thai)
                    e["paperCount"] += 1
                    if len(e["papers"]) < 6:
                        e["papers"].append({"id": p["id"], "title": p["title"], "year": p.get("year"), "url": p.get("url")})
                    if p.get("year") and (e["latestYear"] is None or p["year"] > e["latestYear"]):
                        e["latestYear"] = p["year"]
        p["orgs"] = names

    for e in book.values():
        e["active"] = bool(e["recentWorks"] or e["trials"] or (e["latestYear"] or 0) >= recent_from)

    def rank(e):
        return (-len(e["trials"]), -e["recentWorks"], -e["works"], -e["paperCount"], e["name"])

    groups = [{**g, "orgs": sorted((e for e in book.values() if e["group"] == g["id"]), key=rank)} for g in matcher.groups]
    listed_names = {n for e in book.values() for n in e["openalexNames"]}
    other_companies = [{"name": g["name"], "works": g["count"], "recentWorks": recent_by_id.get(g["id"], 0)}
                       for g in companies["groups"] if g["name"] not in listed_names][:12]
    most_active = []
    for g in all_years["groups"][:12]:
        m = matcher.first(g["name"])
        most_active.append({"name": g["name"], "works": g["count"], "recentWorks": recent_by_id.get(g["id"], 0),
                            "group": m[0] if m else None, "org": m[1] if m else None, "thai": bool(m and m[2])})

    return {
        "recentFrom": recent_from,
        "totals": {"works": all_years["total"], "recentWorks": recent["total"], "companyWorks": companies["total"],
                   "ongoingTrials": len(ongoing)},
        "groups": groups,
        "otherCompanies": other_companies,
        "mostActive": most_active,
        "ongoingTrials": ongoing[:30],
        "status": status,
    }
