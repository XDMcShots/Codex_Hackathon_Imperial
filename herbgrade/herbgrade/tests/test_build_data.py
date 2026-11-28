"""Tests for scripts/build_data.py. Run:  python3 -m unittest discover -s tests"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import build_data as bd  # noqa: E402


class HelperTests(unittest.TestCase):
    def test_plant_id_drops_authority_and_hybrid_sign(self):
        self.assertEqual(bd.plant_id("Zingiber officinale Roscoe"), "zingiber-officinale")
        self.assertEqual(bd.plant_id("Mentha × cordifolia Opiz ex Fresen."), "mentha-cordifolia")

    def test_plant_id_keeps_variety(self):
        self.assertEqual(bd.plant_id("Allium cepa var. aggregatum G. Don"), "allium-cepa-aggregatum")

    def test_clean_treats_dashes_as_empty(self):
        self.assertIsNone(bd.clean("–"))
        self.assertIsNone(bd.clean("  "))
        self.assertEqual(bd.clean(" Leaves "), "Leaves")


class BuildTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = bd.build()
        cls.plants = {p["id"]: p for p in cls.data["plants"]}
        cls.dishes = {d["id"]: d for d in cls.data["dishes"]}

    def test_row_counts(self):
        self.assertEqual(len(self.data["plants"]), 70)
        self.assertEqual(len(self.data["dishes"]), 324)

    def test_every_plant_has_extra_config(self):
        for p in self.data["plants"]:
            self.assertIsNotNone(p["english"], p["id"])

    def test_ids_unique(self):
        self.assertEqual(len(self.plants), 70)
        self.assertEqual(len(self.dishes), 324)

    def test_evidence_score_matches_file(self):
        ginger = self.plants["zingiber-officinale"]["evidence"]
        self.assertEqual(ginger["antibacterialPositive"], 4)
        self.assertTrue(ginger["hasAntiviral"])
        self.assertEqual(ginger["score"], 7)
        lemongrass = self.plants["cymbopogon-citratus"]["evidence"]
        self.assertFalse(lemongrass["hasAntiInflammatoryAssay"])
        self.assertEqual(lemongrass["score"], 6)

    def test_regions_are_normalised(self):
        regions = {d["region"] for d in self.data["dishes"]}
        self.assertNotIn("Northern", regions)
        self.assertNotIn("Southern", regions)

    def test_filled_rows_flagged_from_draft(self):
        self.assertIn("ingredients", self.dishes["kao-dok-rai"]["provenance"]["filledFields"])
        self.assertEqual(self.dishes["koi"]["provenance"]["filledFields"], [])

    def test_duplicate_dish_names_get_distinct_ids(self):
        self.assertIn("khao-mao", self.dishes)
        self.assertIn("khao-mao-2", self.dishes)

    def test_direct_links(self):
        tumi = {l["plant"] for l in self.dishes["kaeng-tumi"]["plants"] if l["source"] == "ingredient"}
        self.assertTrue({"curcuma-longa", "tamarindus-indica", "cymbopogon-citratus"} <= tumi)

    def test_kaffir_lime_is_not_lime(self):
        plants = {l["plant"] for l in self.dishes["tom-pret"]["plants"] if l["source"] == "ingredient"}
        self.assertIn("citrus-hystrix", plants)
        self.assertNotIn("citrus-aurantifolia", plants)

    def test_holy_basil_is_not_thai_basil(self):
        plants = {l["plant"] for l in self.dishes["phat-kaphrao"]["plants"]}
        self.assertIn("ocimum-sanctum", plants)
        self.assertNotIn("ocimum-basilicum", plants)

    def test_paste_links_are_inferred(self):
        massaman = {l["plant"]: l["source"] for l in self.dishes["kaeng-matsaman"]["plants"]}
        self.assertEqual(massaman["cinnamomum-verum"], "paste")
        # The plants file itself mentions Mussaman for nutmeg and clove; that is the stronger source.
        self.assertEqual(massaman["myristica-fragrans"], "plant_db")

    def test_links_are_symmetric(self):
        for d in self.data["dishes"]:
            for l in d["plants"]:
                back = [x for x in self.plants[l["plant"]]["dishes"] if x["dish"] == d["id"]]
                self.assertEqual(len(back), 1)

    def test_no_unknown_plant_ids_in_rules(self):
        self.assertEqual(self.data["quality"]["links"]["unknownPlantIdsInRules"], [])

    def test_analysis_copy_detected_as_duplicate(self):
        self.assertTrue(self.data["quality"]["files"]["analysisCopy"]["identicalToDishTable"])


if __name__ == "__main__":
    unittest.main()
