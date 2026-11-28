"""Load validated CSV data for offline and online use."""

import csv
from pathlib import Path
from typing import TypeVar

from pydantic import BaseModel, ValidationError

from tamra.models import ClaimTier, Compound, Database, Herb, Partner, Study

DATA_DIR = Path(__file__).resolve().parents[1] / "data"
Row = TypeVar("Row", bound=BaseModel)


def _read_table(path: Path, model: type[Row]) -> list[Row]:
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        try:
            headers = reader.fieldnames or []
            required = {name for name, field in model.model_fields.items() if field.is_required()}
            missing = required - set(headers)
            unknown = set(headers) - model.model_fields.keys()
            if missing:
                raise ValueError(f"{path}: missing columns: {', '.join(sorted(missing))}")
            if unknown:
                raise ValueError(f"{path}: unknown columns: {', '.join(sorted(unknown))}")
            if len(set(headers)) != len(headers):
                raise ValueError(f"{path}: duplicate column names")

            rows = []
            for row in reader:
                location = f"{path}:{reader.line_num}"
                if None in row or None in row.values():
                    raise ValueError(f"{location}: number of values does not match the header")
                try:
                    rows.append(model.model_validate(row))
                except ValidationError as error:
                    messages = [
                        f"{'.'.join(map(str, issue['loc']))}: {issue['msg']}"
                        for issue in error.errors(include_url=False)
                    ]
                    raise ValueError(f"{location}: {'; '.join(messages)}") from error
        except csv.Error as error:
            raise ValueError(f"{path}:{reader.line_num}: {error}") from error
    return rows


def load_data(data_dir: Path | None = None) -> Database:
    """Load CSV tables and validate their rows and herb references."""
    directory = DATA_DIR if data_dir is None else data_dir
    return Database(
        herbs=_read_table(directory / "herbs.csv", Herb),
        compounds=_read_table(directory / "compounds.csv", Compound),
        studies=_read_table(directory / "studies.csv", Study),
        partners=_read_table(directory / "partners.csv", Partner),
        claim_tiers=_read_table(directory / "claim_tiers.csv", ClaimTier),
    )


if __name__ == "__main__":
    database = load_data()
    for table in Database.model_fields:
        print(f"{table}: {len(getattr(database, table))}")
