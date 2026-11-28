#!/usr/bin/env python3
"""Test the high-confidence credential-pattern scanner."""

from __future__ import annotations

import tempfile
import unittest
import subprocess
from pathlib import Path

from scan_sensitive_patterns import scan


class SensitivePatternScannerTests(unittest.TestCase):
    def initialize_repository(self, root: Path) -> None:
        subprocess.run(["git", "init", "-q", str(root)], check=True)

    def test_clean_repository_text_passes(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "safe.ts").write_text(
                'const variableName = "OPENAI_API_KEY";\n', encoding="utf-8"
            )

            self.assertEqual(scan(root), [])

    def test_key_is_reported_without_secret_value(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            secret_value = "sk-proj-" + "abcdefghijklmnopqrstuvwxyz123456"
            (root / ".env").write_text(secret_value, encoding="utf-8")

            findings = scan(root)

            self.assertEqual(len(findings), 1)
            self.assertEqual(findings[0].pattern, "openai_or_anthropic_key")
            self.assertNotIn(secret_value, findings[0].render())

    def test_gitignored_local_environment_is_not_scanned(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.initialize_repository(root)
            secret_value = "sk-proj-" + "abcdefghijklmnopqrstuvwxyz123456"
            (root / ".gitignore").write_text(".env.local\n", encoding="utf-8")
            (root / ".env.local").write_text(secret_value, encoding="utf-8")

            self.assertEqual(scan(root), [])

    def test_forced_tracked_environment_is_still_scanned(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.initialize_repository(root)
            secret_value = "sk-proj-" + "abcdefghijklmnopqrstuvwxyz123456"
            (root / ".gitignore").write_text(".env.local\n", encoding="utf-8")
            (root / ".env.local").write_text(secret_value, encoding="utf-8")
            subprocess.run(
                ["git", "-C", str(root), "add", "-f", ".env.local"],
                check=True,
            )

            findings = scan(root)

            self.assertEqual(len(findings), 1)
            self.assertEqual(findings[0].path, ".env.local")
            self.assertNotIn(secret_value, findings[0].render())

    def test_symlink_target_is_not_read(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with tempfile.TemporaryDirectory() as external_directory:
                root = Path(directory)
                external_file = Path(external_directory) / "external.env"
                external_file.write_text(
                    "sk-proj-" + "abcdefghijklmnopqrstuvwxyz123456",
                    encoding="utf-8",
                )
                (root / ".env").symlink_to(external_file)

                self.assertEqual(scan(root), [])


if __name__ == "__main__":
    unittest.main()
