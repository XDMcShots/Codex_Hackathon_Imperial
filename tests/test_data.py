import csv
from itertools import product
from pathlib import Path
from shutil import copytree
from typing import get_args

import pytest

from scripts.import_herbdb import ROOT_DIR, import_herbdb
from tamra.data import DATA_DIR, load_data
from tamra.models import CLAIM_DISCLAIMER, Relevance, Strength


def test_load_seed_data() -> None:
    database = load_data()
    by_id = {herb.herb_id: herb for herb in database.herbs}
    assert by_id["pandan"].name_th == "ใบเตย"
    assert by_id["turmeric"].scientific_name == "Curcuma longa L."

    pandan_compounds = [row for row in database.compounds if row.herb_id == "pandan"]
    assert {row.compound for row in pandan_compounds} == {"Flavonoids", "phenolic acids", "alkaloids"}
    assert all(row.concentration is None and row.source_url is None for row in pandan_compounds)

    assert database.studies
    assert all(not study.approved for study in database.studies)
    assert all(partner.name.startswith("Mock ") for partner in database.partners)
    assert "in_vitro_bioassay" in database.partners[0].capabilities
    assert len(database.claim_tiers) == 20
    assert {(row.strength, row.relevance) for row in database.claim_tiers} == set(
        product(get_args(Strength), get_args(Relevance))
    )
    assert all(tier.disclaimer == CLAIM_DISCLAIMER for tier in database.claim_tiers)


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("design", "unknown_design", "studies.csv:2: design: Input should be"),
        ("url", "", "studies.csv:2: url: String should have at least 1 character"),
        ("herb_id", "missing", "unknown herb_id 'missing'"),
    ],
)
def test_invalid_studies(tmp_path: Path, field: str, value: str, message: str) -> None:
    directory = tmp_path / "data"
    copytree(DATA_DIR, directory)
    path = directory / "studies.csv"
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        fieldnames = reader.fieldnames or []
        rows = list(reader)

    rows[0][field] = value
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    with pytest.raises(ValueError, match=message):
        load_data(directory)


def test_importer_reproduces_plant_tables(tmp_path: Path) -> None:
    study_table = tmp_path / "studies.csv"
    study_table.write_bytes((DATA_DIR / "studies.csv").read_bytes())

    import_herbdb(ROOT_DIR / "thai_food_plants_database.csv", tmp_path)

    for filename in ("herbs.csv", "compounds.csv", "studies.csv"):
        assert (tmp_path / filename).read_bytes() == (DATA_DIR / filename).read_bytes()


def test_duplicate_study_ids_cannot_share_a_review(tmp_path: Path) -> None:
    directory = tmp_path / "data"
    copytree(DATA_DIR, directory)
    path = directory / "studies.csv"
    rows = path.read_text(encoding="utf-8").splitlines(keepends=True)
    path.write_text("".join([*rows, rows[1]]), encoding="utf-8")
    with pytest.raises(ValueError, match="studies.csv: duplicate record key"):
        load_data(directory)
