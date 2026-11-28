#!/usr/bin/env python3
"""Test the fail-closed GitHub Actions change classifier."""

from __future__ import annotations

import json
import os
import shlex
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


CLASSIFIER = Path(__file__).resolve().with_name("classify_ci_scope.sh")
ZERO_SHA = "0" * 40
BROWSER_SUITES = {
    "shard-1": "1/6",
    "shard-2": "2/6",
    "shard-3": "3/6",
    "shard-4": "4/6",
    "shard-5": "5/6",
    "shard-6": "6/6",
    "scenarios": "scenarios",
    "repair-plan": "repair-plan",
}


class ClassifierTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_directory = tempfile.TemporaryDirectory()
        self.repo = Path(self.temp_directory.name)
        self.git("init", "--quiet")
        self.git("config", "user.name", "CI Scope Test")
        self.git("config", "user.email", "ci-scope@example.invalid")
        self.write("src/base.ts", "export const base = true;\n")
        self.commit("initial product source")
        self.initial_sha = self.head()

    def tearDown(self) -> None:
        self.temp_directory.cleanup()

    def git(self, *arguments: str) -> str:
        result = subprocess.run(
            ["git", *arguments],
            cwd=self.repo,
            check=True,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        return result.stdout.strip()

    def write(self, relative_path: str, content: str) -> None:
        path = self.repo / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    def commit(self, message: str) -> None:
        self.git("add", "--all")
        self.git("commit", "--quiet", "-m", message)

    def head(self) -> str:
        return self.git("rev-parse", "HEAD")

    def classify(
        self,
        *,
        event: str = "push",
        push_base: str = "",
        push_forced: bool = False,
        pr_base: str = "",
        pr_head: str = "",
        current: str | None = None,
        dispatch_profile: str = "",
        expect_success: bool = True,
        path_prefix: str | None = None,
    ) -> dict[str, str]:
        environment = os.environ.copy()
        if path_prefix is not None:
            environment["PATH"] = f"{path_prefix}{os.pathsep}{environment.get('PATH', '')}"
        environment.update(
            {
                "CI_EVENT_NAME": event,
                "CI_PUSH_BASE_SHA": push_base,
                "CI_PUSH_FORCED": str(push_forced).lower(),
                "CI_PR_BASE_SHA": pr_base,
                "CI_PR_HEAD_SHA": pr_head,
                "CI_CURRENT_SHA": current or self.head(),
                "CI_DISPATCH_PROFILE": dispatch_profile,
            }
        )
        result = subprocess.run(
            ["bash", str(CLASSIFIER)],
            cwd=self.repo,
            check=False,
            text=True,
            env=environment,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        if expect_success and result.returncode != 0:
            self.fail(f"classifier failed: {result.stderr.strip()}")
        if not expect_success:
            self.assertNotEqual(result.returncode, 0)
        return dict(line.split("=", 1) for line in result.stdout.splitlines())

    def test_documentation_only_push_uses_repository_profile(self) -> None:
        self.write("docs/guide.md", "# Guide\n")
        self.commit("docs only")
        result = self.classify(push_base=self.initial_sha)
        self.assertEqual(result["product_changed"], "false")
        self.assertEqual(result["comparison_mode"], "two-dot")
        self.assertEqual(result["verification_profile"], "repository-only")
        self.assertEqual(result["browser_matrix"], "")

    def test_allowlisted_root_document_uses_repository_profile(self) -> None:
        self.write("README.md", "# Repository\n")
        self.commit("root documentation")
        result = self.classify(push_base=self.initial_sha)
        self.assertEqual(result["product_changed"], "false")

    def test_root_license_uses_repository_profile(self) -> None:
        self.write("LICENSE.md", "Fictional test license\n")
        self.commit("root license")
        result = self.classify(push_base=self.initial_sha)
        self.assertEqual(result["product_changed"], "false")

    def test_license_prefixed_directory_uses_product_profile(self) -> None:
        self.write("LICENSE-assets/runtime.ts", "export const runtime = true;\n")
        self.commit("license prefixed source path")
        result = self.classify(push_base=self.initial_sha)
        self.assertEqual(result["product_changed"], "true")

    def test_mixed_documentation_and_source_uses_repository_checks_profile(self) -> None:
        self.write("docs/guide.md", "# Guide\n")
        self.write("src/change.ts", "export const changed = true;\n")
        self.commit("mixed change")
        result = self.classify(push_base=self.initial_sha)
        self.assertEqual(result["product_changed"], "true")
        self.assertEqual(result["verification_profile"], "repository-checks")
        self.assertEqual(result["browser_matrix"], "")

    def test_ci_workflow_and_configuration_use_repository_checks_profile(self) -> None:
        self.write(".github/workflows/check.yml", "name: Check\n")
        self.write("package.json", "{}\n")
        self.commit("verification configuration")
        result = self.classify(push_base=self.initial_sha)
        self.assertEqual(result["product_changed"], "true")
        self.assertEqual(result["verification_profile"], "repository-checks")
        self.assertEqual(result["browser_matrix"], "")

    def test_product_to_docs_rename_uses_repository_checks_profile(self) -> None:
        self.write("src/runtime.md", "runtime input\n")
        self.commit("runtime markdown")
        rename_base = self.head()
        (self.repo / "docs").mkdir(exist_ok=True)
        self.git("mv", "src/runtime.md", "docs/runtime.md")
        self.commit("move runtime input")
        result = self.classify(push_base=rename_base)
        self.assertEqual(result["product_changed"], "true")
        self.assertEqual(result["verification_profile"], "repository-checks")

    def test_empty_range_fails_closed(self) -> None:
        result = self.classify(push_base=self.initial_sha, current=self.initial_sha)
        self.assertEqual(result["product_changed"], "true")
        self.assertEqual(result["comparison_mode"], "empty-diff")
        self.assertEqual(result["verification_profile"], "product-quality")
        self.assertEqual(result["browser_matrix"], "")

    def test_missing_and_zero_base_fail_closed(self) -> None:
        missing = self.classify(push_base="f" * 40)
        initial = self.classify(push_base=ZERO_SHA)
        self.assertEqual(missing["product_changed"], "true")
        self.assertEqual(missing["comparison_mode"], "unresolvable-range")
        self.assertEqual(missing["verification_profile"], "product-quality")
        self.assertEqual(initial["product_changed"], "true")
        self.assertEqual(initial["comparison_mode"], "new-or-forced-push")
        self.assertEqual(initial["verification_profile"], "product-quality")

    def test_diff_failure_uses_product_quality(self) -> None:
        self.write("docs/guide.md", "# Guide\n")
        self.commit("docs before diff fault")
        bin_directory = self.repo / "fake-bin"
        bin_directory.mkdir()
        git_path = shutil.which("git")
        self.assertIsNotNone(git_path)
        git_shim = bin_directory / "git"
        git_shim.write_text(
            "#!/bin/sh\n"
            'if [ "$1" = "diff" ]; then exit 1; fi\n'
            f"exec {shlex.quote(git_path or 'git')} \"$@\"\n",
            encoding="utf-8",
        )
        git_shim.chmod(0o755)

        result = self.classify(
            push_base=self.initial_sha,
            path_prefix=str(bin_directory),
        )
        self.assertEqual(result["product_changed"], "true")
        self.assertEqual(result["comparison_mode"], "diff-failed")
        self.assertEqual(result["verification_profile"], "product-quality")
        self.assertEqual(result["browser_matrix"], "")

    def test_unrecognized_event_uses_product_quality(self) -> None:
        result = self.classify(event="schedule")
        self.assertEqual(result["product_changed"], "true")
        self.assertEqual(result["comparison_mode"], "unrecognized-event")
        self.assertEqual(result["verification_profile"], "product-quality")
        self.assertEqual(result["browser_matrix"], "")

    def test_forced_push_fails_closed_even_for_docs(self) -> None:
        self.write("docs/guide.md", "# Guide\n")
        self.commit("docs on forced push")
        result = self.classify(push_base=self.initial_sha, push_forced=True)
        self.assertEqual(result["product_changed"], "true")
        self.assertEqual(result["comparison_mode"], "new-or-forced-push")
        self.assertEqual(result["verification_profile"], "product-quality")
        self.assertEqual(result["browser_matrix"], "")

    def test_pull_request_uses_three_dot_range(self) -> None:
        self.write("docs/guide.md", "# Guide\n")
        self.commit("docs pull request")
        result = self.classify(
            event="pull_request",
            pr_base=self.initial_sha,
            pr_head=self.head(),
        )
        self.assertEqual(result["product_changed"], "false")
        self.assertEqual(result["comparison_mode"], "three-dot")
        self.assertEqual(result["verification_profile"], "repository-only")
        self.assertEqual(result["browser_matrix"], "")

    def test_product_pull_request_uses_repository_checks_profile(self) -> None:
        self.write("tests/unit/example.test.ts", "export const changed = true;\n")
        self.commit("product test pull request")
        result = self.classify(
            event="pull_request",
            pr_base=self.initial_sha,
            pr_head=self.head(),
        )
        self.assertEqual(result["product_changed"], "true")
        self.assertEqual(result["comparison_mode"], "three-dot")
        self.assertEqual(result["verification_profile"], "repository-checks")
        self.assertEqual(result["browser_matrix"], "")

    def test_manual_product_profile_forces_product_verification(self) -> None:
        result = self.classify(
            event="workflow_dispatch", dispatch_profile="product"
        )
        self.assertEqual(result["product_changed"], "true")
        self.assertEqual(result["comparison_mode"], "manual-product")
        self.assert_full_product_profile(result)

    def assert_full_product_profile(self, result: dict[str, str]) -> None:
        self.assertEqual(result["verification_profile"], "product")
        include = [{"lane": lane, "suite": suite} for lane, suite in BROWSER_SUITES.items()]
        self.assertEqual(
            json.loads(result["browser_matrix"]),
            {"include": include},
        )

    def test_empty_manual_profile_defaults_to_repository_checks(self) -> None:
        result = self.classify(event="workflow_dispatch")
        self.assertEqual(result["verification_profile"], "repository-checks")
        self.assertEqual(result["comparison_mode"], "manual-repository-checks")
        self.assertEqual(result["browser_matrix"], "")

    def test_manual_product_quality_has_no_browser_matrix(self) -> None:
        result = self.classify(
            event="workflow_dispatch", dispatch_profile="product-quality"
        )
        self.assertEqual(result["verification_profile"], "product-quality")
        self.assertEqual(result["comparison_mode"], "manual-product-quality")
        self.assertEqual(result["browser_matrix"], "")

    def test_manual_browser_profile_selects_only_its_group(self) -> None:
        for lane, suite in BROWSER_SUITES.items():
            with self.subTest(lane=lane):
                profile = f"browser-{lane}"
                result = self.classify(event="workflow_dispatch", dispatch_profile=profile)
                self.assertEqual(result["verification_profile"], profile)
                self.assertEqual(result["comparison_mode"], f"manual-{profile}")
                self.assertEqual(
                    json.loads(result["browser_matrix"]),
                    {"include": [{"lane": lane, "suite": suite}]},
                )

    def test_automatic_event_ignores_manual_profile(self) -> None:
        self.write("src/change.ts", "export const changed = true;\n")
        self.commit("product push")
        result = self.classify(
            push_base=self.initial_sha, dispatch_profile="browser-shard-1"
        )
        self.assertEqual(result["verification_profile"], "repository-checks")
        self.assertEqual(result["browser_matrix"], "")

    def test_manual_repository_profile_admits_current_docs_commit(self) -> None:
        self.write("docs/guide.md", "# Guide\n")
        self.commit("manual repository documentation")
        result = self.classify(
            event="workflow_dispatch", dispatch_profile="repository-only"
        )
        self.assertEqual(result["product_changed"], "false")
        self.assertEqual(result["comparison_base"], self.initial_sha)
        self.assertEqual(result["comparison_mode"], "manual-repository-only")
        self.assertEqual(result["verification_profile"], "repository-only")
        self.assertEqual(result["browser_matrix"], "")

    def test_manual_repository_profile_denies_product_or_mixed_commit(self) -> None:
        self.write("docs/guide.md", "# Guide\n")
        self.write("src/change.ts", "export const changed = true;\n")
        self.commit("manual mixed change")
        result = self.classify(
            event="workflow_dispatch",
            dispatch_profile="repository-only",
            expect_success=False,
        )
        self.assertEqual(result, {})

    def test_manual_repository_profile_denies_root_commit(self) -> None:
        result = self.classify(
            event="workflow_dispatch",
            current=self.initial_sha,
            dispatch_profile="repository-only",
            expect_success=False,
        )
        self.assertEqual(result, {})

    def test_unknown_manual_profile_is_rejected(self) -> None:
        for profile in ("unexpected", "browser-shard-0", "browser-shard-7", "browser-all"):
            with self.subTest(profile=profile):
                result = self.classify(
                    event="workflow_dispatch",
                    dispatch_profile=profile,
                    expect_success=False,
                )
                self.assertEqual(result, {})


if __name__ == "__main__":
    unittest.main(verbosity=2)
