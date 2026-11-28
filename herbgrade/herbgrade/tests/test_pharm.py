"""Tests for the PHARM ingest (scripts/build_pharm.py) and its use in the research engine."""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT))

import build_pharm as bp  # noqa: E402
from research import lexicon  # noqa: E402
from research.pipeline import pharm_prior  # noqa: E402

CFG = json.loads((ROOT / "config" / "pharm_areas.json").read_text(encoding="utf-8"))


class HeadingTests(unittest.TestCase):
    def test_simple(self):
        h = bp.parse_heading("ZINGIBERACEAE Boesenbergia rotunda (L.) Mansf.")
        self.assertEqual((h["family"], h["binomial"]), ("Zingiberaceae", "Boesenbergia rotunda"))

    def test_family_with_modern_name_and_subfamily(self):
        h = bp.parse_heading("LEGUMINOSAE (FABACEAE) - MIMOSOIDEAE Leucaena leucocephala (Lam.) de Wit")
        self.assertEqual((h["family"], h["familyTraditional"], h["subfamily"], h["binomial"]),
                         ("Fabaceae", "Leguminosae", "Mimosoideae", "Leucaena leucocephala"))

    def test_variety(self):
        h = bp.parse_heading("FLACOURTIACEAE Casearia grewiifolia Vent. var. grewiifolia")
        self.assertEqual((h["binomial"], h["infraspecific"]), ("Casearia grewiifolia", "var. grewiifolia"))

    def test_names_split_and_preferred_thai_first(self):
        thai, eng = bp.split_names(["MACAO TREE", "กรดน้ำ", "ขัดมอน*", "Sweet broom"])
        self.assertEqual(thai[0], "ขัดมอน")
        self.assertEqual(eng, ["Macao Tree", "Sweet broom"])


class ClassifierTests(unittest.TestCase):
    clf = bp.ActivityClassifier(CFG)

    def areas(self, name):
        return self.clf.classify(name)["areas"]

    def test_core_areas(self):
        self.assertIn("respiratory", self.areas("ANTIASTHMATIC ACTIVITY"))
        self.assertIn("liver", self.areas("ANTIHEPATOTOXIC ACTIVITY"))
        self.assertIn("metabolic", self.areas("ANTIHYPERGLYCEMIC ACTIVITY"))
        self.assertIn("cancer", self.areas("CYTOTOXIC ACTIVITY"))

    def test_exclusions(self):
        self.assertNotIn("respiratory", self.areas("MITOCHONDRIAL RESPIRATION INHIBITION"))
        self.assertNotIn("metabolic", self.areas("LIPID PEROXIDE FORMATION INHIBITION"))
        self.assertIn("antioxidant", self.areas("LIPID PEROXIDE FORMATION INHIBITION"))

    def test_safety_never_flags_protective(self):
        self.assertEqual(self.clf.classify("HEPATOTOXIC ACTIVITY")["safety"], "severe")
        self.assertIsNone(self.clf.classify("ANTIHEPATOTOXIC ACTIVITY")["safety"])
        self.assertEqual(self.clf.classify("TERATOGENIC ACTIVITY")["safety"], "severe")
        self.assertIsNone(self.clf.classify("ANTITERATOGENIC ACTIVITY")["safety"])
        self.assertIsNone(self.clf.classify("GENOTOXICITY INHIBITION")["safety"])

    def test_non_medical_has_no_health_area(self):
        c = self.clf.classify("ANTIBACTERIAL ACTIVITY(PLANT PATHOGEN)")
        self.assertTrue(c["nonMedical"])
        self.assertEqual(c["areas"], [])

    def test_food(self):
        self.assertTrue(self.clf.classify("HEALTH FOOD")["food"])
        self.assertFalse(self.clf.classify("FOOD-DRUG INTERACTION")["food"])
        self.assertFalse(self.clf.classify("ANTINUTRITIONAL VALUE")["food"])


class BuildTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        core = json.loads((ROOT / "app" / "data" / "plants.json").read_text(encoding="utf-8"))
        cls.res = bp.build_atlas(core, write=False)
        cls.by_id = {r["recordId"]: r for r in cls.res["atlas"]}

    def test_counts_and_cross_checks(self):
        q = self.res["quality"]
        self.assertEqual(q["profiles"], 1149)
        self.assertEqual(q["activityRows"], 109301)
        self.assertTrue(q["csvMatchesJsonl"])
        self.assertEqual(q["collectionErrors"], 0)
        self.assertGreater(q["referencesMapped"], 0.8)

    def test_core_links_include_synonyms(self):
        cs = self.res["coreSummary"]
        self.assertEqual(cs["boesenbergia-rotunda"]["match"], "latin name")
        self.assertIn("ocimum-sanctum", cs)          # PHARM: Ocimum tenuiflorum
        self.assertIn("zingiber-cassumunar", cs)     # PHARM: Zingiber montanum
        self.assertGreaterEqual(len(cs), 60)

    def test_wrong_thai_name_match_avoided(self):
        # มะอึก is shared with a Merremia; only the Solanum record may link
        linked = [r for r in self.res["atlas"] if r["core"] == "solanum-stramoniifolium"]
        self.assertTrue(all(r["binomial"].startswith("Solanum") for r in linked))

    def test_duplicate_binomials_merged_for_core(self):
        self.assertEqual(len(self.res["coreSummary"]["capsicum-annuum"]["records"]), 2)

    def test_area_refs_and_depth(self):
        k = self.by_id["0007"]
        self.assertGreater(k["areaRefs"]["infection"], 0)
        self.assertTrue(0 < k["depth"] <= 1)
        self.assertTrue(all(0 <= r["depth"] <= 1 for r in self.res["atlas"]))


class ResearchIntegrationTests(unittest.TestCase):
    P, L, A = lexicon.load_plants(), lexicon.load_lexicon(), lexicon.load_atlas()

    def test_thai_name_resolves_to_core_herb(self):
        s = lexicon.resolve_subject("กระชาย", self.P, self.L, self.A)
        self.assertEqual((s.id, s.pharm_records), ("boesenbergia-rotunda", ["0007"]))

    def test_atlas_only_plant(self):
        s = lexicon.resolve_subject("Kaempferia parviflora", self.P, self.L, self.A)
        self.assertEqual(s.source, "PHARM atlas")
        self.assertEqual(s.terms[0], "Kaempferia parviflora")

    def test_prior_for_outcome(self):
        p = pharm_prior(["0001"], ["metabolic"])
        self.assertGreater(p["outcomeRefs"], 0)
        self.assertTrue(all("metabolic" in a.get("areas", ["metabolic"]) or a["refs"] for a in p["matched"]))
        self.assertIsNone(pharm_prior(["nope"], ["metabolic"]))


if __name__ == "__main__":
    unittest.main()
