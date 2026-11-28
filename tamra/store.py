"""Local JSON records with atomic writes and a shared approval lock."""

import json
import os
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import TypeVar

from filelock import FileLock, Timeout
from pydantic import BaseModel, TypeAdapter

from tamra.data import DATA_DIR

Row = TypeVar("Row", bound=BaseModel)


class RecordNotFound(ValueError):
    """An approval target no longer exists."""


class ApprovalConflict(ValueError):
    """The reviewed evidence has changed since the target was displayed."""


def state_dir() -> Path:
    configured = os.environ.get("TAMRA_STATE_DIR")
    return Path(configured) if configured else DATA_DIR


@contextmanager
def locked_state(directory: Path) -> Iterator[None]:
    directory.mkdir(parents=True, exist_ok=True)
    try:
        with FileLock(str(directory / "approvals.lock"), timeout=10):
            yield
    except Timeout as error:
        raise OSError("The local evidence workspace is busy. Please retry.") from error


def read_records(path: Path, model: type[Row]) -> dict[str, Row]:
    try:
        data = path.read_bytes()
    except FileNotFoundError:
        return {}
    return TypeAdapter(dict[str, model]).validate_json(data)


def write_records(path: Path, rows: Mapping[str, BaseModel]) -> None:
    """Replace the table atomically. The caller holds the workspace lock."""
    payload = {key: row.model_dump(mode="json") for key, row in rows.items()}
    temporary_path = None
    try:
        with NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, suffix=".tmp", delete=False
        ) as stream:
            temporary_path = Path(stream.name)
            json.dump(payload, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        temporary_path.replace(path)
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)
