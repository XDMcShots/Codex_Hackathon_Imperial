#!/usr/bin/env python3
"""Positive, negative, and boundary tests for project validators."""

from __future__ import annotations

import tempfile
import unittest
import sys
from pathlib import Path

sys.dont_write_bytecode = True

from validate_docs import validate


class ValidatorTests(unittest.TestCase):
    def fixture(self, files: dict[str, str]) -> Path:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        for relative, content in files.items():
            path = root / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
        return root

    def codes(self, root: Path, profile: str = "content") -> set[str]:
        return {finding.code for finding in validate(root, profile)}

    def test_positive_relative_link(self):
        root = self.fixture(
            {
                "README.md": "# Root\n\nSee [Guide](docs/guide.md).\n",
                "docs/guide.md": "# Guide\n\nSafe English content.\n",
            }
        )
        self.assertEqual(self.codes(root), set())

    def test_negative_duplicate_h1(self):
        root = self.fixture({"README.md": "# One\n\n# Two\n"})
        self.assertIn("MD_H1", self.codes(root))

    def test_negative_broken_relative_link(self):
        root = self.fixture({"README.md": "# Root\n\n[Missing](missing.md)\n"})
        self.assertIn("MD_LINK", self.codes(root))

    def test_positive_chinese_core_document(self):
        cjk_marker = chr(0x6587)
        root = self.fixture(
            {
                "文件模板/README.md": f"# Guide\n\nChinese marker: {cjk_marker}\n",
            }
        )
        self.assertEqual(self.codes(root), set())

    def test_positive_chinese_core_path_and_content(self):
        cjk_marker = chr(0x6587)
        root = self.fixture(
            {
                "docs/03-系統設計/README.md": (
                    f"# Guide\n\nApproved Chinese marker: {cjk_marker}\n"
                )
            }
        )
        self.assertEqual(self.codes(root), set())

    def test_negative_trailing_whitespace(self):
        root = self.fixture({"README.md": "# Root \n"})
        self.assertIn("TRAILING_WS", self.codes(root))

    def test_negative_local_path(self):
        local_path = "/" + "Users/example/private.txt"
        root = self.fixture({"README.md": f"# Root\n\n{local_path}\n"})
        self.assertIn("LOCAL_MAC_PATH", self.codes(root))

    def test_negative_absolute_unix_home_path(self):
        local_path = "/" + "home/example/private.txt"
        root = self.fixture({"README.md": f"# Root\n\n{local_path}\n"})
        self.assertIn("LOCAL_UNIX_PATH", self.codes(root))

    def test_boundary_repository_home_route_is_not_a_local_unix_path(self):
        root = self.fixture(
            {
                "README.md": "# Root\n\nRepository route: src/app/home/page.tsx\n",
            }
        )
        self.assertNotIn("LOCAL_UNIX_PATH", self.codes(root))

    def test_boundary_ignored_local_tool_state_is_not_repository_content(self):
        local_path = "/" + "Users/example/private.txt"
        root = self.fixture(
            {
                "README.md": "# Root\n",
                ".gstack/browse.json": f'{{"workspace": "{local_path}"}}\n',
                "output/playwright/error-context.md": (
                    "# Instructions\n\n"
                    "# Test info\n\n"
                    f"Artifact workspace: {local_path}\n"
                ),
            }
        )
        self.assertEqual(self.codes(root), set())

    def test_boundary_risk_based_slug_is_not_an_openai_key(self):
        root = self.fixture(
            {
                "README.md": (
                    "# Root\n\n"
                    "[Decision](docs/risk-based-verification-and-ci-cadence.md)\n"
                ),
                "docs/risk-based-verification-and-ci-cadence.md": (
                    "# Decision\n\nSafe verification policy.\n"
                ),
            }
        )
        self.assertNotIn("OPENAI_KEY", self.codes(root))

    def test_boundary_external_url_anchor_image_and_template_placeholder(self):
        root = self.fixture(
            {
                "README.md": (
                    "# Root\n\n"
                    "[Anchor](#section)\n\n"
                    "[External](https://example.com/path)\n\n"
                    "![Image](assets/example.png)\n\n"
                    "## Section\n\n`<placeholder>`\n"
                ),
                "assets/example.png": "synthetic image placeholder",
            }
        )
        self.assertEqual(self.codes(root), set())

    def test_full_profile_requires_current_core_entrypoints(self):
        root = self.fixture({"README.md": "# Root\n"})
        self.assertIn("REQUIRED_PATH", self.codes(root, "full"))

    def test_full_profile_rejects_noncanonical_docs_root(self):
        root = self.fixture(
            {"docs/90-evidence-and-inventory/README.md": "# Historical\n"}
        )
        self.assertIn("UNEXPECTED_DOCS_ROOT", self.codes(root, "full"))

    def test_full_profile_rejects_flat_business_candidate(self):
        root = self.fixture(
            {"docs/02-業務規格/舊業務規格.md": "# Flat candidate\n"}
        )
        self.assertIn("UNEXPECTED_BUSINESS_ROOT", self.codes(root, "full"))

if __name__ == "__main__":
    unittest.main(verbosity=2)
