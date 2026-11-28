#!/usr/bin/env python3
"""Scan repository text files for high-confidence credential patterns."""

from __future__ import annotations

import argparse
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path


IGNORED_PARTS = {".git", ".next", "node_modules", "output", "__pycache__"}
TEXT_SUFFIXES = {
    ".css",
    ".example",
    ".html",
    ".js",
    ".json",
    ".jsx",
    ".md",
    ".mjs",
    ".py",
    ".sql",
    ".ts",
    ".tsx",
    ".yaml",
    ".yml",
}
PATTERNS = {
    "private_key": re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
    "openai_or_anthropic_key": re.compile(r"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b"),
    "github_token": re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b"),
    "aws_access_key": re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"),
    "slack_token": re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{20,}\b"),
}


@dataclass(frozen=True)
class Finding:
    pattern: str
    path: str
    line: int

    def render(self) -> str:
        return f"SECRET_PATTERN {self.path}:{self.line} {self.pattern}"


def is_text_candidate(path: Path) -> bool:
    return (
        not path.is_symlink()
        and path.is_file()
        and path.stat().st_size <= 1_000_000
        and (path.suffix.lower() in TEXT_SUFFIXES or path.name.startswith(".env"))
    )


def repository_candidates(root: Path) -> list[Path]:
    if (root / ".git").exists():
        result = subprocess.run(
            [
                "git",
                "-C",
                str(root),
                "ls-files",
                "--cached",
                "--others",
                "--exclude-standard",
                "-z",
            ],
            check=True,
            capture_output=True,
        )
        return sorted(
            root / relative
            for relative in result.stdout.decode("utf-8").split("\0")
            if relative
        )

    return sorted(root.rglob("*"))


def scan(root: Path) -> list[Finding]:
    findings: list[Finding] = []

    for path in repository_candidates(root):
        relative = path.relative_to(root)
        if any(part in IGNORED_PARTS for part in relative.parts):
            continue
        if not is_text_candidate(path):
            continue

        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue

        for line_number, line in enumerate(text.splitlines(), start=1):
            for pattern_name, pattern in PATTERNS.items():
                if pattern.search(line):
                    findings.append(
                        Finding(pattern_name, relative.as_posix(), line_number)
                    )

    return findings


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path.cwd())
    return parser.parse_args()


def main() -> int:
    root = parse_args().root.resolve()
    findings = scan(root)

    if findings:
        for finding in findings:
            print(finding.render())
        print(f"FAIL: {len(findings)} sensitive pattern finding(s).")
        return 1

    print("PASS: no high-confidence credential patterns found.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
