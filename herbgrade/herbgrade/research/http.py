"""HTTP client for the literature APIs: caching, retries with backoff, and a polite User-Agent."""
from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

USER_AGENT = "HerbGrade-prototype/0.2 (research tool; contact: {email})"


class FetchError(Exception):
    pass


class Http:
    def __init__(self, cache, timeout: int = 20, retries: int = 2, email: str | None = None):
        self.cache = cache
        self.timeout = timeout
        self.retries = retries
        self.email = email or os.environ.get("HERBGRADE_CONTACT_EMAIL", "unknown@example.com")

    def build_url(self, base: str, params: dict) -> str:
        clean = {k: v for k, v in params.items() if v is not None and v != ""}
        return f"{base}?{urllib.parse.urlencode(clean, doseq=True)}"

    def get_text(self, url: str, use_cache: bool = True) -> str:
        if use_cache:
            hit = self.cache.get(url)
            if hit is not None:
                return hit
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT.format(email=self.email)})
        last = None
        for attempt in range(self.retries + 1):
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as res:
                    body = res.read().decode("utf-8", errors="replace")
                if use_cache:
                    self.cache.set(url, body)
                return body
            except urllib.error.HTTPError as e:
                last = e
                if e.code not in (429, 500, 502, 503, 504):
                    break  # client errors won't fix themselves
            except (urllib.error.URLError, TimeoutError, OSError) as e:
                last = e
            time.sleep(0.8 * (2 ** attempt))
        raise FetchError(f"{type(last).__name__}: {last}")

    def get_json(self, url: str, use_cache: bool = True):
        return json.loads(self.get_text(url, use_cache))

    def post_json(self, url: str, payload: dict, headers: dict, timeout: int = 120) -> dict:
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(url, data=data, method="POST",
                                     headers={"content-type": "application/json", **headers})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                return json.loads(res.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", errors="replace")[:400]
            raise FetchError(f"HTTP {e.code}: {detail}") from e
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise FetchError(f"{type(e).__name__}: {e}") from e
