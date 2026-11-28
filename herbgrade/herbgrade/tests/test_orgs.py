"""Tests for research/orgs.py: who is researching a subject (big tech, companies, universities, institutes)."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from research import orgs  # noqa: E402
from research.fixture_http import FixtureHttp  # noqa: E402
from research.pipeline import run_research  # noqa: E402

M = orgs.load_orgs()


def names(text):
    return [n for _, n, _ in M.match(text)]


class MatcherTests(unittest.TestCase):
    def test_big_tech(self):
        self.assertEqual(names("Google DeepMind, London, UK"), ["Google and DeepMind"])
        self.assertEqual(names("Microsoft Research Asia"), ["Microsoft"])
        self.assertEqual(M.first("Google (United States)")[0], "tech")

    def test_lookalikes_are_not_matched(self):
        self.assertEqual(names("A systematic review and meta-analysis of honey"), [])
        self.assertEqual(names("Federal University of the Amazon basin, Manaus"), [])
        self.assertEqual(names("Samsung Medical Center, Seoul"), [])
        self.assertNotIn("Department of Medical Sciences (Thailand)", names("Department of Medical Sciences, Uppsala University, Sweden"))

    def test_thai_organisations_are_flagged(self):
        gid, name, thai = M.first("Faculty of Pharmacy, Mahidol University, Bangkok")
        self.assertEqual((gid, name, thai), ("universities", "Mahidol University", True))
        self.assertTrue(M.first("Department of Medical Sciences, Ministry of Public Health, Nonthaburi, Thailand")[2])

    def test_one_affiliation_can_name_several(self):
        self.assertEqual(set(names("Harvard Medical School and Pfizer Inc, Cambridge MA")), {"Harvard University", "Pfizer"})

    def test_every_pattern_compiles_and_names_are_unique(self):
        all_names = [n for _, n, _, _ in M.orgs]
        self.assertEqual(len(all_names), len(set(all_names)))
        self.assertGreater(len(all_names), 100)


class ParseTests(unittest.TestCase):
    def test_groups_skip_unknown_and_sort(self):
        out = orgs.parse_institution_groups({"meta": {"count": 10}, "group_by": [
            {"key": "unknown", "key_display_name": "unknown", "count": 99},
            {"key": "I2", "key_display_name": "B", "count": 2}, {"key": "I1", "key_display_name": "A", "count": 5}]})
        self.assertEqual(out["total"], 10)
        self.assertEqual([g["name"] for g in out["groups"]], ["A", "B"])

    def test_ongoing_query_filters_by_status(self):
        http = FixtureHttp()
        orgs.ongoing_trials(http, ["manuka honey"])
        self.assertIn("filter.overallStatus=RECRUITING", http.urls[-1])


class LandscapeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.result = run_research("manuka-honey", "Manuka honey is good for the lungs", http=FixtureHttp(), use_ai=False)
        cls.land = cls.result["landscape"]
        cls.by_name = {o["name"]: o for g in cls.land["groups"] for o in g["orgs"]}

    def test_result_is_flagged_as_fixture(self):
        self.assertTrue(self.result["fixture"])

    def test_four_groups_in_order(self):
        self.assertEqual([g["id"] for g in self.land["groups"]], ["tech", "companies", "universities", "institutes"])

    def test_counts_and_recent_activity(self):
        waikato = self.by_name["University of Waikato"]
        self.assertEqual((waikato["works"], waikato["recentWorks"]), (142, 31))
        self.assertTrue(waikato["active"])

    def test_ongoing_trials_link_sponsors_and_collaborators(self):
        comvita = self.by_name["Comvita (manuka honey)"]
        self.assertEqual({t["nct"] for t in comvita["trials"]}, {"NCT90000001", "NCT90000002"})
        self.assertEqual(self.land["ongoingTrials"][0]["status"], "RECRUITING")
        self.assertEqual(self.land["totals"]["ongoingTrials"], 3)

    def test_papers_are_attributed_by_affiliation(self):
        self.assertGreaterEqual(self.by_name["Mahidol University"]["paperCount"], 1)
        self.assertTrue(any("Google and DeepMind" in p["orgs"] for p in self.result["papers"]))
        self.assertFalse(any("affiliations" in p for p in self.result["papers"]))

    def test_unlisted_companies_are_kept_separately(self):
        self.assertEqual([c["name"] for c in self.land["otherCompanies"]], ["FIXTURE Honey Labs Ltd"])

    def test_a_failed_lookup_does_not_hide_the_rest(self):
        r = run_research("manuka-honey", "", http=FixtureHttp(fail={"group_by", "authorships.institutions.type", "from_publication_date"}), use_ai=False)
        land = r["landscape"]
        self.assertFalse(land["status"]["all"]["ok"])
        self.assertTrue(land["status"]["ongoing"]["ok"])
        self.assertTrue(land["ongoingTrials"])

    def test_orgs_can_be_switched_off(self):
        r = run_research("manuka-honey", "", sources=["pubmed"], http=FixtureHttp(), use_ai=False)
        self.assertIsNone(r["landscape"])


if __name__ == "__main__":
    unittest.main()
