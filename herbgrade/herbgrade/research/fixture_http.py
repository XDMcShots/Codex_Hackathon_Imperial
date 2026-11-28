"""Offline stand-in for the literature APIs, serving tests/fixtures/. Used by the tests and by
`python3 server.py --fixtures` for a no-internet demo. Every paper it returns is INVENTED and
titled "FIXTURE: ..." so it can't be mistaken for real research."""
from __future__ import annotations

from pathlib import Path

from .cache import NullCache
from .http import FetchError, Http

FIX = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
ROUTES = (("authorships.institutions.type", "openalex_companies.json"),
          ("from_publication_date", "openalex_institutions_recent.json"), ("group_by", "openalex_institutions.json"),
          ("overallStatus", "trials_ongoing.json"), ("europepmc", "europepmc.json"), ("esearch", "pubmed_esearch.json"), ("efetch", "pubmed_efetch.xml"),
          ("openalex", "openalex.json"), ("clinicaltrials", "trials.json"))


class FixtureHttp(Http):
    fixture = True  # results built from these responses are flagged as test data

    def __init__(self, fail=None):
        super().__init__(NullCache())
        self.fail = set(fail or ())
        self.urls: list[str] = []

    def get_text(self, url, use_cache=True):
        self.urls.append(url)
        for key, name in ROUTES:
            if key in url:
                if key in self.fail:
                    raise FetchError("simulated outage")
                return (FIX / name).read_text(encoding="utf-8")
        raise FetchError(f"no fixture for {url}")
