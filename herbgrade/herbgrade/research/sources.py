"""Clients for four free literature APIs. Each returns papers (or trials) in one common shape.

    Europe PMC        https://europepmc.org/RestfulWebService      abstracts + publication types, no key
    PubMed (NCBI)     https://www.ncbi.nlm.nih.gov/books/NBK25501/ the reference index; NCBI_API_KEY optional
    OpenAlex          https://docs.openalex.org                    broad coverage incl. non-medical journals
    ClinicalTrials.gov https://clinicaltrials.gov/data-api/api     registered human trials (planned or done)

These are official APIs, used instead of scraping web pages: they are structured, free,
allowed by their terms, and don't break when a website changes.
"""
from __future__ import annotations

import html
import os
import re
import xml.etree.ElementTree as ET

EUROPE_PMC = "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
ESEARCH = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi"
EFETCH = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi"
OPENALEX = "https://api.openalex.org/works"
CTGOV = "https://clinicaltrials.gov/api/v2/studies"

TAG_RE = re.compile(r"<[^>]+>")


def strip_tags(text: str | None) -> str:
    if not text:
        return ""
    return re.sub(r"\s+", " ", html.unescape(TAG_RE.sub(" ", text))).strip()


def quote_terms(terms: list[str]) -> str:
    return " OR ".join(f'"{t}"' for t in terms if t)


def paper(**kw) -> dict:
    """Common paper shape. Missing fields default to empty."""
    base = {"pmid": None, "pmcid": None, "doi": None, "title": "", "abstract": "", "sections": [],
            "journal": "", "year": None, "pubTypes": [], "authors": "", "citedBy": None,
            "openAccess": False, "url": None, "sources": [], "affiliations": []}
    base.update(kw)
    base["affiliations"] = list(dict.fromkeys(a.strip() for a in base["affiliations"] if a and a.strip()))[:40]
    if base["doi"]:
        base["doi"] = base["doi"].lower().removeprefix("https://doi.org/")
    if not base["url"]:
        if base["pmid"]:
            base["url"] = f"https://pubmed.ncbi.nlm.nih.gov/{base['pmid']}/"
        elif base["doi"]:
            base["url"] = f"https://doi.org/{base['doi']}"
    return base


# ------------------------------------------------------------------ Europe PMC
def europe_pmc_query(subject_terms, outcome_terms, year_from=None) -> str:
    def fielded(terms):
        return " OR ".join(f'TITLE:"{t}" OR ABSTRACT:"{t}"' for t in terms)
    q = f"({fielded(subject_terms)})"
    if outcome_terms:
        q += f" AND ({fielded(outcome_terms)})"
    if year_from:
        q += f" AND PUB_YEAR:[{int(year_from)} TO 3000]"
    return q


def search_europe_pmc(http, subject_terms, outcome_terms, limit=40, year_from=None) -> list[dict]:
    url = http.build_url(EUROPE_PMC, {
        "query": europe_pmc_query(subject_terms, outcome_terms, year_from),
        "format": "json", "resultType": "core", "pageSize": min(limit, 100), "sort": "RELEVANCE",
    })
    return parse_europe_pmc(http.get_json(url))


def europe_pmc_affiliations(r: dict) -> list[str]:
    """Author affiliations from a Europe PMC 'core' record (two layouts exist)."""
    out = []
    for a in ((r.get("authorList") or {}).get("author") or []):
        if a.get("affiliation"):
            out.append(a["affiliation"])
        for d in ((a.get("authorAffiliationDetailsList") or {}).get("authorAffiliation") or []):
            if d.get("affiliation"):
                out.append(d["affiliation"])
    if r.get("affiliation"):
        out.append(r["affiliation"])
    return out


def parse_europe_pmc(data: dict) -> list[dict]:
    out = []
    for r in data.get("resultList", {}).get("result", []):
        journal = r.get("journalTitle") or (r.get("journalInfo", {}).get("journal", {}) or {}).get("title", "")
        year = r.get("pubYear")
        out.append(paper(
            pmid=r.get("pmid"), pmcid=r.get("pmcid"), doi=r.get("doi"),
            title=strip_tags(r.get("title")), abstract=strip_tags(r.get("abstractText")),
            journal=journal or "", year=int(year) if year and str(year).isdigit() else None,
            pubTypes=list((r.get("pubTypeList") or {}).get("pubType", []) or []),
            authors=r.get("authorString", ""), citedBy=r.get("citedByCount"),
            openAccess=r.get("isOpenAccess") == "Y", sources=["Europe PMC"],
            affiliations=europe_pmc_affiliations(r),
        ))
    return out


# ------------------------------------------------------------------ PubMed
def pubmed_query(subject_terms, outcome_terms, year_from=None) -> str:
    def tiab(terms):
        return " OR ".join(f'"{t}"[tiab]' for t in terms)
    q = f"({tiab(subject_terms)})"
    if outcome_terms:
        q += f" AND ({tiab(outcome_terms)})"
    if year_from:
        q += f" AND {int(year_from)}:3000[dp]"
    return q


def search_pubmed(http, subject_terms, outcome_terms, limit=40, year_from=None) -> list[dict]:
    common = {"db": "pubmed", "tool": "herbgrade", "email": http.email, "api_key": os.environ.get("NCBI_API_KEY")}
    ids = http.get_json(http.build_url(ESEARCH, {
        **common, "term": pubmed_query(subject_terms, outcome_terms, year_from),
        "retmode": "json", "retmax": min(limit, 100), "sort": "relevance",
    })).get("esearchresult", {}).get("idlist", [])
    if not ids:
        return []
    xml_text = http.get_text(http.build_url(EFETCH, {**common, "id": ",".join(ids), "retmode": "xml"}))
    return parse_pubmed_xml(xml_text)


def _text(el) -> str:
    return re.sub(r"\s+", " ", "".join(el.itertext())).strip() if el is not None else ""


def parse_pubmed_xml(xml_text: str) -> list[dict]:
    root = ET.fromstring(xml_text)
    out = []
    for art in root.iter("PubmedArticle"):
        cit = art.find("MedlineCitation")
        a = cit.find("Article")
        sections = [{"label": (s.get("Label") or s.get("NlmCategory") or "").title(), "text": _text(s)}
                    for s in a.findall("Abstract/AbstractText")]
        abstract = " ".join(f"{s['label']}: {s['text']}" if s["label"] else s["text"] for s in sections)
        year = (a.findtext("Journal/JournalIssue/PubDate/Year")
                or (a.findtext("Journal/JournalIssue/PubDate/MedlineDate") or "")[:4])
        doi = None
        pmcid = None
        for aid in art.findall("PubmedData/ArticleIdList/ArticleId"):
            if aid.get("IdType") == "doi":
                doi = aid.text
            if aid.get("IdType") == "pmc":
                pmcid = aid.text
        authors = [f"{x.findtext('LastName', '')} {x.findtext('Initials', '')}".strip()
                   for x in a.findall("AuthorList/Author") if x.findtext("LastName")]
        out.append(paper(
            pmid=cit.findtext("PMID"), pmcid=pmcid, doi=doi,
            title=_text(a.find("ArticleTitle")), abstract=abstract, sections=sections,
            journal=a.findtext("Journal/Title", ""), year=int(year) if year.isdigit() else None,
            pubTypes=[_text(p) for p in a.findall("PublicationTypeList/PublicationType")],
            authors=", ".join(authors[:3]) + (" et al." if len(authors) > 3 else ""),
            sources=["PubMed"],
            affiliations=[_text(x) for x in a.findall("AuthorList/Author/AffiliationInfo/Affiliation")],
        ))
    return out


# ------------------------------------------------------------------ OpenAlex
def openalex_search(subject_terms, outcome_terms) -> str:
    q = f"({quote_terms(subject_terms)})"
    if outcome_terms:
        q += f" AND ({quote_terms(outcome_terms)})"
    return q


def search_openalex(http, subject_terms, outcome_terms, limit=40, year_from=None) -> list[dict]:
    filters = ["type:article|review"]
    if year_from:
        filters.append(f"publication_year:>{int(year_from) - 1}")
    url = http.build_url(OPENALEX, {
        "search": openalex_search(subject_terms, outcome_terms), "filter": ",".join(filters),
        "per-page": min(limit, 100), "mailto": http.email,
    })
    return parse_openalex(http.get_json(url))


def rebuild_abstract(inverted: dict | None) -> str:
    if not inverted:
        return ""
    positions = [(pos, word) for word, poss in inverted.items() for pos in poss]
    return " ".join(w for _, w in sorted(positions))


def parse_openalex(data: dict) -> list[dict]:
    out = []
    for w in data.get("results", []):
        ids = w.get("ids", {}) or {}
        pmid = (ids.get("pmid") or "").rsplit("/", 1)[-1] or None
        src = ((w.get("primary_location") or {}).get("source") or {})
        out.append(paper(
            pmid=pmid, doi=w.get("doi"), title=strip_tags(w.get("display_name") or w.get("title")),
            abstract=rebuild_abstract(w.get("abstract_inverted_index")),
            journal=src.get("display_name") or "", year=w.get("publication_year"),
            pubTypes=[w.get("type")] if w.get("type") else [],
            authors=", ".join(a.get("author", {}).get("display_name", "") for a in (w.get("authorships") or [])[:3]),
            citedBy=w.get("cited_by_count"), openAccess=bool((w.get("open_access") or {}).get("is_oa")),
            sources=["OpenAlex"],
            affiliations=[i.get("display_name", "") for a in (w.get("authorships") or []) for i in (a.get("institutions") or [])],
        ))
    return out


# ------------------------------------------------------------------ ClinicalTrials.gov
def search_trials(http, subject_terms, outcome_terms, limit=20, year_from=None) -> list[dict]:
    url = http.build_url(CTGOV, {
        "query.intr": " OR ".join(subject_terms),
        "query.cond": " OR ".join(outcome_terms) if outcome_terms else None,
        "pageSize": min(limit, 50), "format": "json",
    })
    return parse_trials(http.get_json(url))


def parse_trials(data: dict) -> list[dict]:
    out = []
    for s in data.get("studies", []):
        p = s.get("protocolSection", {})
        ident = p.get("identificationModule", {})
        status = p.get("statusModule", {})
        design = p.get("designModule", {})
        nct = ident.get("nctId")
        out.append({
            "nct": nct,
            "title": ident.get("briefTitle", ""),
            "status": status.get("overallStatus", ""),
            "start": (status.get("startDateStruct") or {}).get("date", ""),
            "studyType": design.get("studyType", ""),
            "phases": design.get("phases", []) or [],
            "enrollment": (design.get("enrollmentInfo") or {}).get("count"),
            "conditions": p.get("conditionsModule", {}).get("conditions", []) or [],
            "interventions": [i.get("name", "") for i in p.get("armsInterventionsModule", {}).get("interventions", []) or []],
            "summary": strip_tags(p.get("descriptionModule", {}).get("briefSummary", ""))[:600],
            "hasResults": bool(s.get("hasResults")),
            "sponsor": {"name": (p.get("sponsorCollaboratorsModule", {}).get("leadSponsor") or {}).get("name", ""),
                        "class": (p.get("sponsorCollaboratorsModule", {}).get("leadSponsor") or {}).get("class", "")},
            "collaborators": [{"name": c.get("name", ""), "class": c.get("class", "")}
                              for c in p.get("sponsorCollaboratorsModule", {}).get("collaborators", []) or []],
            "url": f"https://clinicaltrials.gov/study/{nct}" if nct else None,
        })
    return out


PAPER_SOURCES = {
    "europepmc": ("Europe PMC", search_europe_pmc),
    "pubmed": ("PubMed", search_pubmed),
    "openalex": ("OpenAlex", search_openalex),
}
