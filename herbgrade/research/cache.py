"""A tiny SQLite cache for HTTP responses, so repeat searches are instant and polite to the APIs."""
from __future__ import annotations

import sqlite3
import threading
import time
from contextlib import closing, contextmanager
from pathlib import Path


class Cache:
    def __init__(self, path: Path | str, ttl_seconds: int = 7 * 24 * 3600):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.ttl = ttl_seconds
        self._lock = threading.Lock()
        with self._connect() as db:
            db.execute("CREATE TABLE IF NOT EXISTS http (key TEXT PRIMARY KEY, body TEXT, ts REAL)")

    @contextmanager
    def _connect(self):
        """Open, commit and always close (sqlite3's own context manager doesn't close)."""
        with closing(sqlite3.connect(self.path, timeout=10)) as db:
            with db:
                yield db

    def get(self, key: str) -> str | None:
        with self._lock, self._connect() as db:
            row = db.execute("SELECT body, ts FROM http WHERE key = ?", (key,)).fetchone()
        if not row or time.time() - row[1] > self.ttl:
            return None
        return row[0]

    def set(self, key: str, body: str) -> None:
        with self._lock, self._connect() as db:
            db.execute("INSERT OR REPLACE INTO http (key, body, ts) VALUES (?, ?, ?)", (key, body, time.time()))

    def clear(self) -> None:
        with self._lock, self._connect() as db:
            db.execute("DELETE FROM http")


class NullCache:
    """Used in tests and when caching is switched off."""
    def get(self, key):  # noqa: D401
        return None

    def set(self, key, body):
        pass
