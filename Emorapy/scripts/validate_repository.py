#!/usr/bin/env python3
"""Run repository-level mechanical validation for EMORAPY."""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

from validate_docs import Finding, IGNORED_PARTS, validate


def validate_repository_shape(root: Path) -> list[Finding]:
    findings: list[Finding] = []
    root_git = (root / ".git").resolve()
    for path in sorted(root.rglob("*")):
        try:
            relative = path.relative_to(root)
        except ValueError:
            continue
        if any(part in IGNORED_PARTS for part in relative.parts[:-1]):
            continue
        relative_text = relative.as_posix()
        if path.is_symlink():
            findings.append(Finding("SYMLINK", relative_text, "symbolic links require explicit review"))
        if path.name == ".git" and path.resolve() != root_git:
            findings.append(Finding("NESTED_GIT", relative_text, "nested Git boundary is not allowed"))
    return findings


def git_diff_check(root: Path) -> list[Finding]:
    if not (root / ".git").exists():
        return []
    result = subprocess.run(
        ["git", "diff", "--check"],
        cwd=root,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        check=False,
    )
    if result.returncode == 0:
        return []
    summary = result.stdout.strip().splitlines()
    detail = summary[0] if summary else f"git diff --check exited {result.returncode}"
    return [Finding("GIT_DIFF_CHECK", ".", detail)]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path.cwd())
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    root = args.root.resolve()
    if not root.is_dir():
        print(f"ERROR: root is not a directory: {root}", file=sys.stderr)
        return 2
    findings = validate(root, "full")
    findings += validate_repository_shape(root)
    findings += git_diff_check(root)
    findings = sorted(findings, key=lambda finding: (finding.path, finding.code, finding.detail))
    if findings:
        for finding in findings:
            print(finding.render())
        print(f"FAIL: {len(findings)} repository finding(s).")
        return 1
    print("PASS: repository validation completed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
