"""Offline checks for rules that all GitHub Actions workflows follow."""

import re
import sys
import unittest
from pathlib import Path

CI_DIR = Path(__file__).resolve().parent
if str(CI_DIR) not in sys.path:
    sys.path.insert(0, str(CI_DIR))

from test_select_checks import _workflow_job_blocks as job_blocks

ROOT = CI_DIR.parents[1]
WORKFLOWS = sorted((ROOT / ".github/workflows").glob("*.y*ml"))


class WorkflowRules(unittest.TestCase):
    def test_every_build_uses_the_pinned_rust_version(self):
        toolchain = (ROOT / "rust-toolchain.toml").read_text(encoding="utf-8")
        # The musl builds read this line with sed to choose their image.
        channel = re.search(r'^channel = "(\d+\.\d+\.\d+)"$', toolchain, re.MULTILINE)
        self.assertIsNotNone(channel)
        dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn(f"\nARG RUST_IMAGE=rust:{channel[1]}-bookworm\n", dockerfile)
        for path in WORKFLOWS:
            with self.subTest(workflow=path.name):
                self.assertNotRegex(
                    path.read_text(encoding="utf-8"),
                    r"rust:alpine|cargo \+|rustup (?:default|update)|toolchain install \S",
                )

    def test_third_party_actions_are_pinned_to_a_commit(self):
        for path in WORKFLOWS:
            for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                action = re.match(r"\s*(?:- )?uses:\s*(\S+)", line)
                if action and not action[1].startswith(("./", "actions/")):
                    with self.subTest(location=f"{path.name}:{number}"):
                        self.assertRegex(line, r"@[0-9a-f]{40} # v\d+\.\d+\.\d+$")

    def test_every_job_has_a_timeout(self):
        for path in WORKFLOWS:
            for name, body in job_blocks(path).items():
                if re.search(r"^    runs-on:", body, re.MULTILINE):
                    with self.subTest(workflow=path.name, job=name):
                        self.assertRegex(body, r"(?m)^    timeout-minutes:")

    def test_release_waits_for_the_simd_tests_and_a_working_image(self):
        jobs = job_blocks(ROOT / ".github/workflows/release.yml")
        self.assertIn("uses: ./.github/workflows/simd.yml", jobs["simd"])
        for name, dependency in (
            ("ghcr-build", "simd"),
            ("ghcr-merge", "ghcr-build"),
            ("github-release", "ghcr-merge"),
        ):
            with self.subTest(job=name):
                self.assertRegex(jobs[name], rf"(?m)^    needs: .*\b{dependency}\b")
                self.assertIn(f"needs.{dependency}.result == 'success'", jobs[name])

    def test_daily_run_repeats_the_push_checks(self):
        jobs = job_blocks(ROOT / ".github/workflows/daily.yml")
        for name in ("ci", "simd"):
            self.assertIn(f"uses: ./.github/workflows/{name}.yml", jobs[name])


if __name__ == "__main__":
    unittest.main()
