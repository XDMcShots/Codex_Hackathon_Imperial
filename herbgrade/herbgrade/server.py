#!/usr/bin/env python3
"""HerbGrade server: serves the app and the research API. Standard library only.

    python3 server.py                 # http://localhost:8000
    python3 server.py --port 8080

API
    GET  /api/health                  {"ok": true, "ai": bool, "sources": [...]}
    POST /api/research                body: {"subject", "hypothesis", "sources"?, "perSource"?, "yearFrom"?, "useAI"?}
    GET  /api/research?subject=..&hypothesis=..   same, for quick tests in a browser

Environment
    ANTHROPIC_API_KEY        optional: enables AI reading and summaries
    HERBGRADE_LLM_MODEL      optional: model id (default claude-sonnet-5-5)
    NCBI_API_KEY             optional: raises PubMed's rate limit
    HERBGRADE_CONTACT_EMAIL  optional: sent to PubMed/OpenAlex as polite-pool contact
"""
from __future__ import annotations

import argparse
import json
import sys
import traceback
import urllib.parse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from research import llm  # noqa: E402
from research.pipeline import run_research  # noqa: E402
from research.sources import PAPER_SOURCES  # noqa: E402

MAX_BODY = 20_000
RUN_EXTRA: dict = {}  # set by --fixtures


def parse_request(params: dict) -> dict:
    """Validate and coerce request parameters."""
    subject = str(params.get("subject", "")).strip()[:120]
    if not subject:
        raise ValueError("'subject' is required")
    hypothesis = str(params.get("hypothesis", "")).strip()[:300]
    sources = params.get("sources") or ["europepmc", "pubmed", "openalex", "trials"]
    if isinstance(sources, str):
        sources = [s for s in sources.split(",") if s]
    allowed = set(PAPER_SOURCES) | {"trials"}
    sources = [s for s in sources if s in allowed]
    if not sources:
        raise ValueError(f"'sources' must include one of {sorted(allowed)}")
    per_source = max(5, min(int(params.get("perSource", 40)), 100))
    year_from = params.get("yearFrom")
    year_from = int(year_from) if year_from not in (None, "", "null") else None
    use_ai = str(params.get("useAI", "true")).lower() not in ("false", "0", "no")
    return {"subject": subject, "hypothesis": hypothesis, "sources": sources,
            "per_source": per_source, "year_from": year_from, "use_ai": use_ai}


class Handler(SimpleHTTPRequestHandler):
    server_version = "HerbGrade/0.2"

    def _json(self, status: int, payload) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _research(self, params: dict) -> None:
        try:
            req = parse_request(params)
        except (ValueError, TypeError) as e:
            return self._json(400, {"error": str(e)})
        try:
            self._json(200, run_research(**req, **RUN_EXTRA))
        except ValueError as e:
            self._json(400, {"error": str(e)})
        except Exception as e:
            traceback.print_exc()
            self._json(500, {"error": f"Research failed: {e}"})

    def do_GET(self):  # noqa: N802
        url = urllib.parse.urlparse(self.path)
        if url.path == "/api/health":
            return self._json(200, {"ok": True, "ai": llm.available(), "model": llm._model() if llm.available() else None,
                                    "sources": [*PAPER_SOURCES, "trials"]})
        if url.path == "/api/research":
            params = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
            return self._research(params)
        if url.path.startswith("/api/"):
            return self._json(404, {"error": "Unknown endpoint"})
        return super().do_GET()

    def do_POST(self):  # noqa: N802
        if urllib.parse.urlparse(self.path).path != "/api/research":
            return self._json(404, {"error": "Unknown endpoint"})
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            return self._json(413, {"error": "Request too large"})
        try:
            params = json.loads(self.rfile.read(length) or b"{}")
        except json.JSONDecodeError:
            return self._json(400, {"error": "Body must be JSON"})
        return self._research(params)

    def log_message(self, fmt, *args):
        if "/api/" in (args[0] if args else ""):
            super().log_message(fmt, *args)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--fixtures", action="store_true",
                    help="offline demo: answer research queries from tests/fixtures (INVENTED papers)")
    args = ap.parse_args()
    if args.fixtures:
        from research.fixture_http import FixtureHttp
        RUN_EXTRA["http"] = FixtureHttp()
        print("FIXTURE MODE: research results are invented test data, not real papers.")
    if not (ROOT / "app" / "data" / "plants.json").exists():
        print("app/data is missing: run  python3 scripts/build_data.py  first.", file=sys.stderr)
        sys.exit(1)
    handler = partial(Handler, directory=str(ROOT / "app"))
    httpd = ThreadingHTTPServer((args.host, args.port), handler)
    print(f"HerbGrade on http://{args.host}:{args.port}  (AI reading: {'on' if llm.available() else 'off, set ANTHROPIC_API_KEY to enable'})")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
