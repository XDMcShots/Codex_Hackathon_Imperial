"""Collect publicly viewable botanical profiles from Mahidol's PHARM Database.

This intentionally collects profile metadata and activity/reference links only.
It does not download the linked journal articles.
"""

from __future__ import annotations

import csv
import html
import json
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

BASE = "https://medplant.mahidol.ac.th/pharm/botanic.asp?bc={:04d}"
OUT = Path("data/pharm_mahidol")
MAX_RECORD = 1168
WORKERS = 4
TIMEOUT = 45
USER_AGENT = "ThaiFoodMedicinalDatasetResearch/1.0 (public-profile collector)"


def text(fragment: str) -> str:
    fragment = re.sub(r"<[^>]+>", " ", fragment)
    return re.sub(r"\s+", " ", html.unescape(fragment).replace("\xa0", " ")).strip()


def section(page: str, heading: str) -> str:
    match = re.search(
        rf"<h3>\s*{re.escape(heading)}\s*</h3>.*?(?=<div class='headline'|</div>\s*</div>\s*<div class=\"footer|$)",
        page,
        re.IGNORECASE | re.DOTALL,
    )
    return match.group(0) if match else ""


def fetch(record_id: int) -> tuple[int, str | None, str | None]:
    url = BASE.format(record_id)
    for attempt in range(3):
        try:
            request = Request(url, headers={"User-Agent": USER_AGENT})
            with urlopen(request, timeout=TIMEOUT) as response:
                data = response.read()
            # The page header declares TIS-620, but the current server response
            # contains UTF-8. Fall back to TIS-620 for any legacy response.
            try:
                page = data.decode("utf-8")
            except UnicodeDecodeError:
                page = data.decode("tis-620", errors="replace")
            return record_id, page, None
        except (HTTPError, URLError, TimeoutError, OSError) as exc:
            if attempt == 2:
                return record_id, None, str(exc)
            time.sleep(2 ** attempt)
    return record_id, None, "unreachable"


def parse(record_id: int, page: str) -> dict | None:
    title = re.search(r"<h1>(.*?)</h1>", page, re.IGNORECASE | re.DOTALL)
    if not title:
        return None
    heading = text(title.group(1))
    if not heading:
        return None

    aliases = [text(x) for x in re.findall(r"<li[^>]*>(.*?)</li>", section(page, "COMMON NAME/THAI NAME"), re.I | re.S)]
    aliases = [x for x in aliases if x]
    activity_section = section(page, "BIOLOGICAL ACTIVITY")
    activities = []
    for link, name, count in re.findall(
        r"<a\s+href=['\"]([^'\"]*articles\.asp\?[^'\"]*)['\"]\s*>(.*?)</a>\s*<font[^>]*>\((\d+)\)",
        activity_section,
        re.I | re.S,
    ):
        activities.append({
            "activity": text(name),
            "reference_count": int(count),
            "references_url": "https://medplant.mahidol.ac.th/pharm/" + html.unescape(link.lstrip("/")),
        })

    article_categories = {}
    for category in ("CHEMICAL ARTICLE(S)", "ETHNOMEDICAL ARTICLE(S)", "MISCELLANEOUS ARTICLE(S)"):
        found = re.search(
            rf"<h3>\s*{re.escape(category)}\s*</h3>.*?<a\s+href=['\"]([^'\"]+)['\"]\s*>.*?</a>\s*<font[^>]*>\((\d+)\)",
            page,
            re.I | re.S,
        )
        if found:
            article_categories[category] = {
                "reference_count": int(found.group(2)),
                "references_url": "https://medplant.mahidol.ac.th/pharm/" + html.unescape(found.group(1).lstrip("/")),
            }

    return {
        "record_id": f"{record_id:04d}",
        "profile_heading": heading,
        "common_names": aliases,
        "biological_activities": activities,
        "article_categories": article_categories,
        "profile_url": BASE.format(record_id),
        "source_database": "Mahidol University PHARM Database",
        "retrieved_at": datetime.now(timezone.utc).isoformat(),
    }


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    profiles_path = OUT / "pharm_profiles.jsonl"
    activities_path = OUT / "pharm_biological_activities.csv"
    errors_path = OUT / "errors.jsonl"
    done = set()
    if profiles_path.exists():
        for line in profiles_path.read_text(encoding="utf-8").splitlines():
            try:
                done.add(int(json.loads(line)["record_id"]))
            except (ValueError, KeyError, json.JSONDecodeError):
                pass

    ids = [i for i in range(1, MAX_RECORD + 1) if i not in done]
    print(f"Collecting {len(ids)} profiles; output: {OUT}", flush=True)
    with profiles_path.open("a", encoding="utf-8") as profiles, \
         errors_path.open("a", encoding="utf-8") as errors, \
         activities_path.open("a", newline="", encoding="utf-8") as activities_file:
        writer = csv.DictWriter(activities_file, fieldnames=["record_id", "profile_heading", "activity", "reference_count", "references_url", "profile_url"])
        if activities_path.stat().st_size == 0:
            writer.writeheader()
        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            futures = [pool.submit(fetch, i) for i in ids]
            completed = 0
            for future in as_completed(futures):
                record_id, page, error = future.result()
                completed += 1
                if error:
                    errors.write(json.dumps({"record_id": record_id, "error": error}) + "\n")
                elif (record := parse(record_id, page)):
                    profiles.write(json.dumps(record, ensure_ascii=False) + "\n")
                    for activity in record["biological_activities"]:
                        writer.writerow({"record_id": record["record_id"], "profile_heading": record["profile_heading"], "profile_url": record["profile_url"], **activity})
                profiles.flush(); errors.flush(); activities_file.flush()
                if completed % 25 == 0 or completed == len(ids):
                    print(f"{completed}/{len(ids)} requests complete", flush=True)


if __name__ == "__main__":
    main()
