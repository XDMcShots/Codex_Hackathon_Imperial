"""Import the demo herb and compound subset from the supplied Thai plant CSV."""

import argparse
import csv
from collections.abc import Sequence
from pathlib import Path

from pydantic import BaseModel

from tamra.models import Compound, Herb

ROOT_DIR = Path(__file__).resolve().parents[1]
# Botanical name -> Tamra ID, English display name, (source name, source class) pairs.
HERB_SUBSET = {
    "Pandanus amaryllifolius Roxb.": (
        "pandan",
        "Pandan",
        (
            ("Flavonoids", "Flavonoids"),
            ("phenolic acids", "phenolic acids"),
            ("alkaloids", "alkaloids"),
        ),
    ),
    "Curcuma longa L.": (
        "turmeric",
        "Turmeric",
        (
            ("curcumin", "Polyphenol"),
            ("alkaloids", "alkaloids"),
            ("flavonoids", "flavonoids"),
            ("terpenoids", "terpenoids"),
        ),
    ),
    "Zingiber officinale Roscoe": (
        "ginger",
        "Ginger",
        (
            ("[6]-gingerol", None),
            ("phellandrene", "monoterpenes"),
            ("camphene", "monoterpenes"),
            ("cineole", "monoterpenes"),
            ("citral", "monoterpenes"),
            ("borneol", "monoterpenes"),
            ("zingiberol", "sesquiterpenes"),
            ("zingiberene", "sesquiterpenes"),
            ("zingiberenol", "sesquiterpenes"),
            ("sesquiphellandrene", "sesquiterpenes"),
            ("β-bisabolene", "sesquiterpenes"),
        ),
    ),
    "Allium sativum L.": (
        "garlic",
        "Garlic",
        (
            ("alliin", "Organosulfur compounds"),
            ("allicin", "Organosulfur compounds"),
            ("γ-glutamylcysteine derivatives", "γ-glutamylcysteine derivatives"),
        ),
    ),
    "Ocimum basilicum L.": (
        "sweet-basil",
        "Sweet Basil",
        (
            ("Linalool", None),
            ("methyl chavicol", None),
            ("eugenol", None),
            ("bergamotene", None),
            ("methyl cinnamate", None),
            ("flavonoids", "flavonoids"),
            ("steroids", "steroids"),
            ("saponins", "saponins"),
            ("tannin", "tannin"),
        ),
    ),
    "Cymbopogon citratus (DC.) Stapf": (
        "lemongrass",
        "Lemongrass",
        (
            ("citral", "Essential oils"),
            ("myrcene", "Essential oils"),
            ("geraniol", "Essential oils"),
            ("citronellol", "Essential oils"),
            ("α-oxobisabolene", None),
            ("cymbopogonol", "terpenoids"),
            ("cymbopogone", "terpenoids"),
            ("flavonoids", "flavonoids"),
        ),
    ),
}


def _write_csv(path: Path, fields: list[str], rows: Sequence[BaseModel]) -> None:
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, lineterminator="\n")
        writer.writeheader()
        writer.writerows(row.model_dump() for row in rows)


def import_herbdb(source: Path, output_dir: Path) -> tuple[int, int]:
    """Import descriptive records while preserving study review decisions."""
    required = {
        "Botanical name",
        "Thai name",
        "Medicinal part",
        "Ethnomedicinal uses",
        "Phytochemicals",
        "Refs (phytochemicals)",
        "Refs (medicinal uses)",
        "Refs (anti-inflammatory)",
    }
    with source.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        missing = required - set(reader.fieldnames or [])
        if missing:
            raise ValueError(f"{source}: missing columns: {', '.join(sorted(missing))}")
        source_rows = {row["Botanical name"]: row for row in reader}

    herbs: list[Herb] = []
    compounds: list[Compound] = []
    for scientific_name, (herb_id, name_en, phytochemicals) in HERB_SUBSET.items():
        if scientific_name not in source_rows:
            raise ValueError(f"{source}: missing botanical name {scientific_name!r}")
        row = source_rows[scientific_name]
        citations = dict.fromkeys(
            citation.strip()
            for field in ("Refs (medicinal uses)", "Refs (anti-inflammatory)")
            for citation in row[field].split(";")
            if citation.strip()
        )
        herbs.append(
            Herb(
                herb_id=herb_id,
                name_en=name_en,
                name_th=row["Thai name"],
                scientific_name=scientific_name,
                part_used=row["Medicinal part"],
                traditional_uses=row["Ethnomedicinal uses"],
                reference_notes="; ".join(citations),
            )
        )
        for compound, compound_class in phytochemicals:
            if compound not in row["Phytochemicals"] or (
                compound_class and compound_class not in row["Phytochemicals"]
            ):
                raise ValueError(
                    f"{source}: phytochemical mapping no longer matches {scientific_name}"
                )
            compounds.append(
                Compound(
                    herb_id=herb_id,
                    compound=compound,
                    compound_class=compound_class,
                    reference=row["Refs (phytochemicals)"],
                )
            )

    output_dir.mkdir(parents=True, exist_ok=True)
    for filename, model, rows in (
        ("herbs.csv", Herb, herbs),
        ("compounds.csv", Compound, compounds),
    ):
        _write_csv(output_dir / filename, list(model.model_fields), rows)
    return len(herbs), len(compounds)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "source", type=Path, nargs="?", default=ROOT_DIR / "thai_food_plants_database.csv"
    )
    parser.add_argument("--output-dir", type=Path, default=ROOT_DIR / "data")
    args = parser.parse_args()
    herbs, compounds = import_herbdb(args.source, args.output_dir)
    print(f"Imported {herbs} herbs and {compounds} phytochemical entries.")


if __name__ == "__main__":
    main()
