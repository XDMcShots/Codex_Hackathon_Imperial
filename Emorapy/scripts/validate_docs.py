#!/usr/bin/env python3
"""Validate project documentation and repository-safe text rules."""

from __future__ import annotations

import argparse
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote


MARKDOWN_LINK_RE = re.compile(r"!?\[[^\]]*\]\(([^)]+)\)")
SCHEME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
TEXT_SUFFIXES = {
    ".css",
    ".env",
    ".example",
    ".html",
    ".js",
    ".jsx",
    ".json",
    ".md",
    ".mjs",
    ".py",
    ".sh",
    ".sql",
    ".toml",
    ".ts",
    ".tsx",
    ".txt",
    ".yaml",
    ".yml",
}
IGNORED_PARTS = {
    ".git",
    ".gstack",
    "node_modules",
    ".next",
    "dist",
    "build",
    "coverage",
    "output",
}
CORE_DOCUMENT_ROOTS = ("README.md", "AGENTS.md", "docs", "文件模板")
REQUIRED_CORE_FILES = (
    "README.md",
    "docs/README.md",
    "docs/01-產品需求/產品骨架.md",
    "docs/02-業務規格/README.md",
    "docs/02-業務規格/業務模組/規格草稿.md",
    "docs/03-系統設計/README.md",
    "docs/03-系統設計/系統設計草稿.md",
    "文件模板/README.md",
)
REQUIRED_CORE_DIRECTORIES = (
    "docs/02-業務規格/業務模組",
    "docs/02-業務規格/業務流程",
)
ALLOWED_DOCS_ROOT_ENTRIES = frozenset(
    {
        "README.md",
        "01-產品需求",
        "02-業務規格",
        "03-系統設計",
    }
)
ALLOWED_BUSINESS_ROOT_ENTRIES = frozenset({"README.md", "業務模組", "業務流程"})


@dataclass(frozen=True)
class Finding:
    code: str
    path: str
    detail: str

    def render(self) -> str:
        return f"{self.code}: {self.path}: {self.detail}"


def is_ignored(path: Path, root: Path) -> bool:
    try:
        relative = path.relative_to(root)
    except ValueError:
        return True
    return any(part in IGNORED_PARTS for part in relative.parts)


def iter_files(root: Path):
    for path in sorted(root.rglob("*")):
        if path.is_file() and not is_ignored(path, root):
            yield path


def iter_core_files(root: Path):
    seen: set[Path] = set()
    for relative in CORE_DOCUMENT_ROOTS:
        candidate = root / relative
        if candidate.is_file():
            candidates = (candidate,)
        elif candidate.is_dir():
            candidates = (
                path
                for path in sorted(candidate.rglob("*"))
                if path.is_file() and not is_ignored(path, root)
            )
        else:
            continue
        for path in candidates:
            if path not in seen:
                seen.add(path)
                yield path


def read_text(path: Path) -> str | None:
    if path.suffix.lower() not in TEXT_SUFFIXES and path.name not in {
        ".gitignore",
        ".editorconfig",
    }:
        return None
    try:
        return path.read_text(encoding="utf-8")
    except (UnicodeDecodeError, OSError):
        return None


def sensitive_patterns() -> tuple[tuple[str, re.Pattern[str]], ...]:
    private_host = "git." + "muyan.ltd"
    mac_home = "/" + "Users/"
    unix_home = "/" + "home/"
    return (
        ("PRIVATE_KEY", re.compile(r"BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY")),
        ("AWS_ACCESS_KEY", re.compile(r"AKIA[0-9A-Z]{16}")),
        ("GITHUB_TOKEN", re.compile(r"gh[pousr]_[A-Za-z0-9_]{20,}")),
        ("OPENAI_KEY", re.compile(r"\bsk-[A-Za-z0-9_-]{20,}")),
        ("PRIVATE_HOST", re.compile(re.escape(private_host), re.IGNORECASE)),
        ("LOCAL_MAC_PATH", re.compile(re.escape(mac_home) + r"[^\s)`>]+")),
        (
            "LOCAL_UNIX_PATH",
            re.compile(r"(?<![A-Za-z0-9._/-])" + re.escape(unix_home) + r"[^\s)`>]+"),
        ),
        ("LOCAL_WINDOWS_PATH", re.compile(r"[A-Za-z]:\\Users\\[^\s)`>]+")),
    )


def validate_markdown(root: Path) -> list[Finding]:
    findings: list[Finding] = []
    for path in iter_core_files(root):
        if path.suffix.lower() != ".md":
            continue
        relative = path.relative_to(root).as_posix()
        text = read_text(path)
        if text is None:
            findings.append(Finding("MD_UTF8", relative, "cannot be read as UTF-8"))
            continue
        h1_count = sum(1 for line in text.splitlines() if line.startswith("# "))
        if h1_count != 1:
            findings.append(Finding("MD_H1", relative, f"expected one H1, found {h1_count}"))
        for line_number, line in enumerate(text.splitlines(), start=1):
            if line.endswith((" ", "\t")):
                findings.append(
                    Finding("TRAILING_WS", relative, f"line {line_number} has trailing whitespace")
                )
        for raw_target in MARKDOWN_LINK_RE.findall(text):
            target = raw_target.strip()
            if target.startswith("<") and target.endswith(">"):
                target = target[1:-1]
            if not target or target.startswith("#") or SCHEME_RE.match(target):
                continue
            path_part = unquote(target.split("#", 1)[0])
            if not path_part:
                continue
            resolved = (path.parent / path_part).resolve()
            if not resolved.exists():
                findings.append(
                    Finding("MD_LINK", relative, f"missing relative target {raw_target!r}")
                )
    return findings


def validate_text_safety(root: Path) -> list[Finding]:
    findings: list[Finding] = []
    patterns = sensitive_patterns()
    for path in iter_core_files(root):
        relative = path.relative_to(root).as_posix()
        text = read_text(path)
        if text is None:
            continue
        for code, pattern in patterns:
            match = pattern.search(text)
            if match:
                line = text.count("\n", 0, match.start()) + 1
                findings.append(Finding(code, relative, f"sensitive pattern at line {line}"))
    return findings


def validate_topology(root: Path) -> list[Finding]:
    findings: list[Finding] = []
    for required in REQUIRED_CORE_FILES:
        if not (root / required).is_file():
            findings.append(Finding("REQUIRED_PATH", required, "required file is missing"))
    for required in REQUIRED_CORE_DIRECTORIES:
        if not (root / required).is_dir():
            findings.append(Finding("REQUIRED_DIRECTORY", required, "required directory is missing"))

    docs = root / "docs"
    if docs.is_dir():
        for entry in sorted(docs.iterdir()):
            if entry.name not in ALLOWED_DOCS_ROOT_ENTRIES:
                findings.append(
                    Finding(
                        "UNEXPECTED_DOCS_ROOT",
                        entry.relative_to(root).as_posix(),
                        "core documentation root only allows README.md and 01–03 layers",
                    )
                )

    business = root / "docs/02-業務規格"
    if business.is_dir():
        for entry in sorted(business.iterdir()):
            if entry.name not in ALLOWED_BUSINESS_ROOT_ENTRIES:
                findings.append(
                    Finding(
                        "UNEXPECTED_BUSINESS_ROOT",
                        entry.relative_to(root).as_posix(),
                        "business root only allows README.md, 業務模組, and 業務流程",
                    )
                )
    return findings


def validate(root: Path, profile: str) -> list[Finding]:
    findings = validate_markdown(root) + validate_text_safety(root)
    if profile == "full":
        findings += validate_topology(root)
    return sorted(findings, key=lambda finding: (finding.path, finding.code, finding.detail))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument(
        "--profile", choices=("content", "full"), default="full"
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    root = args.root.resolve()
    if not root.is_dir():
        print(f"ERROR: root is not a directory: {root}", file=sys.stderr)
        return 2
    findings = validate(root, args.profile)
    if findings:
        for finding in findings:
            print(finding.render())
        print(f"FAIL: {len(findings)} documentation finding(s).")
        return 1
    markdown_count = sum(1 for path in iter_core_files(root) if path.suffix.lower() == ".md")
    print(f"PASS: core documentation validation completed for {markdown_count} Markdown files.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
