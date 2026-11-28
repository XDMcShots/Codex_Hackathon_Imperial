"""Tests for scripts/build_evidence.py (the curated Thai evidence file) and its use in the research pipeline."""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT))

import build_evidence as be  # noqa: E402
from research import pipeline  # noqa: E402

PLANTS = json.loads((ROOT / "app" / "data" / "plants.json").read_text(encoding="utf-8"))
ATLAS = json.loads((ROOT / "app" / "data" / "atlas.json").read_text(encoding="utf-8"))["plants"]


class TierTests(unittest.TestCase):
    def test_human_rct(self):
        key, _, human = be.tier_for({"record_type": "clinical_trial", "evidence_level": "Human randomized controlled trial", "study_or_data_type": ""})
        self.assertEqual(key, "human-rct")
        self.assertTrue(human)

    def test_catalogue_and_gap(self):
        self.assertEqual(be.tier_for({"record_type": "source_catalog"})[0], "catalogue")
        self.assertEqual(be.tier_for({"record_type": "research_gap"})[0], "gap")

    def test_lab_is_not_human(self):
        key, _, human = be.tier_for({"record_type": "bioactivity_evidence", "evidence_level": "In vitro", "study_or_data_type": "cell assay"})
        self.assertFalse(human)
        self.assertNotIn(key, ("human-rct", "human-controlled"))


class LinkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.idx = be.build_indexes(PLANTS, ATLAS)

    def test_synonym_maps_to_core_plai(self):
        self.assertIn("zingiber cassumunar", be.species_in("Zingiber montanum rhizome"))

    def test_sentence_starts_are_not_linked_species(self):
        out = be.link({"key_finding_or_coverage": "The extract was tested against Curcuma longa"}, self.idx)
        self.assertEqual(out["species"], ["curcuma longa"])

    def test_formula_ingredients_are_mentions_not_subjects(self):
        rec = {"scientific_name": "", "herb_name_en": "Prasaplai", "formula_species_and_parts": "Curcuma longa rhizome; Zingiber officinale rhizome"}
        out = be.link(rec, self.idx)
        self.assertEqual(out["core"], [])
        self.assertIn("curcuma-longa", out["coreMentions"])

    def test_subject_by_latin_name(self):
        out = be.link({"scientific_name": "Curcuma longa", "herb_name_en": "Turmeric"}, self.idx)
        self.assertIn("curcuma-longa", out["core"])


class BuildTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ev = be.build_evidence(PLANTS, ATLAS, write=False)

    def test_every_record_has_tier_and_limits_field(self):
        for r in self.ev["records"]:
            self.assertIn("tier", r)
            self.assertIn("limitationsOrInterpretation", r)

    def test_interactions_have_two_agents(self):
        inter = [r for r in self.ev["records"] if r["recordType"] == "interaction_evidence"]
        self.assertGreater(len(inter), 10)
        self.assertTrue(all(r.get("interactingAgentA") for r in inter))

    def test_markers_only_from_chemistry_or_formula(self):
        by_id = {r["id"]: r for r in self.ev["records"]}
        for herb, items in self.ev["markers"].items():
            for m in items:
                self.assertIn(by_id[m["record"]]["recordType"], ("analytical_chemistry", "product_formula"), herb)

    def test_plai_marker_from_chemistry(self):
        self.assertIn("zingiber-cassumunar", self.ev["markers"])


class PipelineTests(unittest.TestCase):
    def test_curated_evidence_is_about_the_subject_and_ordered(self):
        recs = pipeline.curated_evidence("curcuma-longa", [])
        self.assertTrue(recs)
        order = ["human-rct", "human-controlled", "review", "clinical-guidance", "synthesis", "animal", "in-vitro",
                 "analytical", "traditional", "official", "gap", "catalogue", "other"]
        ranks = [order.index(r["tier"]) if r["tier"] in order else 99 for r in recs]
        self.assertEqual(ranks, sorted(ranks))

    def test_unknown_subject_returns_empty(self):
        self.assertEqual(pipeline.curated_evidence("no-such-herb", []), [])


if __name__ == "__main__":
    unittest.main()
