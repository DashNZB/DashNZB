import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

_CI_DIR = str(Path(__file__).resolve().parent)
if _CI_DIR not in sys.path:
    sys.path.insert(0, _CI_DIR)

import simd_tiers as simd


def artifacts(names):
    return "\n".join(
        json.dumps(
            {
                "reason": "compiler-artifact",
                "profile": {"test": True},
                "target": {"name": name},
                "executable": f"/bin/{name}",
                "manifest_path": f"/{name}/Cargo.toml",
            }
        )
        for name in names
    )


def built_targets(command):
    if "--lib" in command:
        return simd.LIBS
    targets = []
    for idx, token in enumerate(command):
        if token == "--test":
            targets.append(command[idx + 1])
    return tuple(targets)


class TierTests(unittest.TestCase):
    @patch("simd_tiers.subprocess.run")
    def test_incomplete_build_rejected(self, run):
        run.return_value.stdout = artifacts(simd.LIBS[:-1])
        with self.assertRaises(RuntimeError):
            simd.build(simd.LIBS, "--lib")

    def test_full_tiered_mode_without_probes_preserves_remaining_tiers(self):
        builds = []
        runs = {}

        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                builds.append(command)
                return subprocess.CompletedProcess(
                    command, 0, artifacts(built_targets(command))
                )
            tier = kwargs["env"]["DASHNZB_SIMD"]
            name = Path(command[0]).name
            self.assertEqual(kwargs["cwd"], Path("/") / name)
            runs.setdefault(tier, []).append(command)
            failed = tier == "scalar" and name == "fault_tolerance"
            return subprocess.CompletedProcess(command, int(failed))

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            stdout = StringIO()
            env = {"SIMD_PROFILE": "release", "GITHUB_STEP_SUMMARY": str(summary)}
            with (
                redirect_stdout(stdout),
                patch.dict(os.environ, env, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                self.assertEqual(simd.main([]), 1)
            report = summary.read_text(encoding="utf-8")
            self.assertIn("| auto | OK |", report)
            self.assertIn("| scalar | fault_tolerance |", report)
            self.assertIn("| avx512,nogfni | OK |", report)
            self.assertIn(report.strip(), stdout.getvalue())

        self.assertEqual(len(builds), 2)
        for command in builds:
            self.assertEqual(command[1], "+stable")
            self.assertIn("--no-run", command)
            self.assertEqual(command[command.index("--profile") + 1], "release")
        self.assertEqual(built_targets(builds[1]), simd.SUITES)
        self.assertEqual(
            list(runs), ["auto", "scalar", "sse2", "ssse3", "avx2", "avx512,nogfni"]
        )
        for tier, commands in runs.items():
            expected = [
                ["/bin/dashnzb_core", "--ignored", "--nocapture", "report_detected_caps"],
                ["/bin/dashnzb_core", *simd.CORE_FILTERS],
                ["/bin/dashnzb_engine", *simd.ENGINE_FILTERS],
            ]
            if tier == "auto":
                expected.append(["/bin/dashnzb_nntp"])
            else:
                expected.extend([f"/bin/{suite}"] for suite in simd.SUITES)
            self.assertEqual(commands, expected, tier)

    def test_full_tiered_mode_with_probes(self):
        builds = []
        runs = {}

        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                builds.append(command)
                return subprocess.CompletedProcess(
                    command, 0, artifacts(built_targets(command))
                )
            tier = kwargs["env"]["DASHNZB_SIMD"]
            name = Path(command[0]).name
            self.assertEqual(kwargs["cwd"], Path("/") / name)
            runs.setdefault(tier, []).append(command)
            return subprocess.CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            env = {
                "SIMD_PROFILE": "ci",
                "SIMD_INCLUDE_PROBES": "1",
                "GITHUB_STEP_SUMMARY": str(summary),
            }
            with (
                redirect_stdout(StringIO()),
                patch.dict(os.environ, env, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                self.assertEqual(simd.main([]), 0)
            report = summary.read_text(encoding="utf-8")
            for tier in ("auto", *simd.CAPS):
                self.assertIn(f"| {tier} | OK |", report)

        self.assertEqual(len(builds), 2)
        self.assertEqual(built_targets(builds[1]), (*simd.SUITES, *simd.PROBE_SUITES))
        self.assertEqual(
            runs["auto"],
            [
                ["/bin/dashnzb_core", "--ignored", "--nocapture", "report_detected_caps"],
                ["/bin/dashnzb_core", *simd.CORE_FILTERS],
                ["/bin/dashnzb_engine", *simd.ENGINE_FILTERS],
                ["/bin/dashnzb_nntp"],
                ["/bin/network_bench"],
                ["/bin/process_recovery"],
                ["/bin/dashnzb_core", *simd.SQLITE_PROBE_FILTERS],
            ],
        )
        for tier in simd.CAPS:
            self.assertEqual(
                runs[tier],
                [
                    [
                        "/bin/dashnzb_core",
                        "--ignored",
                        "--nocapture",
                        "report_detected_caps",
                    ],
                    ["/bin/dashnzb_core", *simd.CORE_FILTERS],
                    ["/bin/dashnzb_engine", *simd.ENGINE_FILTERS],
                    *([f"/bin/{suite}"] for suite in simd.SUITES),
                ],
                tier,
            )

    def test_probe_failure_reported_and_preserves_remaining_tiers(self):
        runs = {}

        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                return subprocess.CompletedProcess(
                    command, 0, artifacts(built_targets(command))
                )
            tier = kwargs["env"]["DASHNZB_SIMD"]
            runs.setdefault(tier, []).append(command)
            failed = command[1:] == list(simd.SQLITE_PROBE_FILTERS)
            return subprocess.CompletedProcess(command, int(failed))

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            env = {
                "SIMD_INCLUDE_PROBES": "1",
                "GITHUB_STEP_SUMMARY": str(summary),
            }
            with (
                redirect_stdout(StringIO()),
                patch.dict(os.environ, env, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                self.assertEqual(simd.main([]), 1)
            report = summary.read_text(encoding="utf-8")
            self.assertIn("| auto | dashnzb_core:sqlite |", report)
            self.assertIn("| avx512,nogfni | OK |", report)
        self.assertEqual(list(runs), ["auto", *simd.CAPS])

    def test_native_only_mode_with_toolchain(self):
        builds = []
        runs = {}

        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                builds.append(command)
                return subprocess.CompletedProcess(
                    command, 0, artifacts(built_targets(command))
                )
            tier = kwargs["env"]["DASHNZB_SIMD"]
            name = Path(command[0]).name
            self.assertEqual(kwargs["cwd"], Path("/") / name)
            runs.setdefault(tier, []).append(command)
            return subprocess.CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            stdout = StringIO()
            env = {
                "SIMD_PROFILE": "ci",
                "SIMD_INCLUDE_PROBES": "1",
                "GITHUB_STEP_SUMMARY": str(summary),
            }
            with (
                redirect_stdout(stdout),
                patch.dict(os.environ, env, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                rc = simd.main(
                    ["--native-only", "--toolchain", "stable-aarch64-apple-darwin"]
                )
                self.assertEqual(rc, 0)
            report = summary.read_text(encoding="utf-8")
            self.assertIn("| Build | OK |", report)
            self.assertIn("| auto | OK |", report)
            self.assertIn(report.strip(), stdout.getvalue())

        self.assertEqual(len(builds), 1)
        self.assertEqual(builds[0][1], "+stable-aarch64-apple-darwin")
        self.assertIn("--lib", builds[0])
        self.assertIn("--no-run", builds[0])
        self.assertEqual(list(runs), ["auto"])
        self.assertEqual(
            runs["auto"],
            [
                ["/bin/dashnzb_core", "--ignored", "--nocapture", "report_detected_caps"],
                ["/bin/dashnzb_core", *simd.CORE_FILTERS],
                ["/bin/dashnzb_engine", *simd.ENGINE_FILTERS],
                ["/bin/dashnzb_nntp"],
            ],
        )

    def test_native_only_mode_failure_returns_nonzero(self):
        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                return subprocess.CompletedProcess(
                    command, 0, artifacts(built_targets(command))
                )
            failed = Path(command[0]).name == "dashnzb_engine"
            return subprocess.CompletedProcess(command, int(failed))

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            env = {"GITHUB_STEP_SUMMARY": str(summary)}
            with (
                redirect_stdout(StringIO()),
                patch.dict(os.environ, env, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                self.assertEqual(simd.main(["--native-only"]), 1)
            self.assertIn("| auto | dashnzb_engine |", summary.read_text(encoding="utf-8"))
