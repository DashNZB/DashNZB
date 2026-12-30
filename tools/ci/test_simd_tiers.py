import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

_CI_DIR = str(Path(__file__).resolve().parent)
if _CI_DIR not in sys.path:
    sys.path.insert(0, _CI_DIR)

import simd_tiers as simd

ROOT = Path(__file__).resolve().parents[2]
REPORT_CAPS = ["/bin/dashnzb_core", "--ignored", "--nocapture", "report_detected_caps"]
# What report_detected_caps prints on each CPU in the tiers auto, scalar, sse2, ssse3,
# avx2 and avx512,nogfni.
REPORTED = {
    "avx512+gfni": ("avx512+gfni", "scalar", "sse2", "ssse3", "avx2+gfni", "avx512"),
    "avx512": ("avx512", "scalar", "sse2", "ssse3", "avx2", "avx512"),
    "avx2+gfni": ("avx2+gfni", "scalar", "sse2", "ssse3", "avx2+gfni", "avx2"),
    "avx2": ("avx2", "scalar", "sse2", "ssse3", "avx2", "avx2"),
    "neon": ("neon", "scalar", "neon", "neon", "neon", "neon"),
}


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


def finished(command, tier, failed=False, cpu="avx512+gfni", level=None):
    """Return a finished test process, by default on a CPU that supports every tier."""
    stderr = None
    if command == REPORT_CAPS:
        level = level or REPORTED[cpu][("auto", *simd.CAPS).index(tier)]
        stderr = f"simd: detected={cpu} effective={level} vbmi2=true\n"
    return subprocess.CompletedProcess(command, int(failed), stderr=stderr)


class TierTests(unittest.TestCase):
    @patch("simd_tiers.subprocess.run")
    def test_incomplete_build_rejected(self, run):
        run.return_value.stdout = artifacts(simd.LIBS[:-1])
        with self.assertRaises(RuntimeError):
            simd.build(simd.LIBS, "--lib")

    def test_release_profile_runs_full_unfiltered_tiers_and_preserves_remaining_tiers(self):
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
            return finished(command, tier, failed)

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
            self.assertEqual(command[:2], ["cargo", "test"])
            self.assertIn("--no-run", command)
            self.assertEqual(command[command.index("--profile") + 1], "release")
        self.assertEqual(built_targets(builds[1]), simd.SUITES)
        self.assertEqual(
            list(runs), ["auto", "scalar", "sse2", "ssse3", "avx2", "avx512,nogfni"]
        )
        for tier, commands in runs.items():
            expected = [
                ["/bin/dashnzb_core", "--ignored", "--nocapture", "report_detected_caps"],
                ["/bin/dashnzb_core"],
                ["/bin/dashnzb_engine"],
            ]
            if tier == "auto":
                expected.append(["/bin/dashnzb_nntp"])
            else:
                expected.extend([f"/bin/{suite}"] for suite in simd.SUITES)
            self.assertEqual(commands, expected, tier)

    def test_ci_profile_with_probes_filters_only_capped_tiers(self):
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
            return finished(command, tier)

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
                ["/bin/dashnzb_core"],
                ["/bin/dashnzb_engine"],
                ["/bin/dashnzb_nntp"],
                ["/bin/network_bench"],
                ["/bin/process_recovery"],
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

    def test_full_tiers_flag_unfilters_capped_tiers_under_ci_profile(self):
        builds = []
        runs = {}

        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                builds.append(command)
                return subprocess.CompletedProcess(
                    command, 0, artifacts(built_targets(command))
                )
            tier = kwargs["env"]["DASHNZB_SIMD"]
            runs.setdefault(tier, []).append(command)
            return finished(command, tier)

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            env = {
                "SIMD_PROFILE": "ci",
                "GITHUB_STEP_SUMMARY": str(summary),
            }
            with (
                redirect_stdout(StringIO()),
                patch.dict(os.environ, env, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                self.assertEqual(simd.main(["--full-tiers"]), 0)

        self.assertEqual(len(builds), 2)
        for command in builds:
            self.assertEqual(command[command.index("--profile") + 1], "ci")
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
                    ["/bin/dashnzb_core"],
                    ["/bin/dashnzb_engine"],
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
            failed = Path(command[0]).name == "process_recovery"
            return finished(command, tier, failed)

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
            self.assertIn("| auto | process_recovery |", report)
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
            return finished(command, tier)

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
                ["/bin/dashnzb_core"],
                ["/bin/dashnzb_engine"],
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
            return finished(command, kwargs["env"]["DASHNZB_SIMD"], failed)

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

    def test_tier_that_the_cpu_does_not_reach_is_reported_and_skipped(self):
        runs = {}

        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                return subprocess.CompletedProcess(
                    command, 0, artifacts(built_targets(command))
                )
            tier = kwargs["env"]["DASHNZB_SIMD"]
            runs.setdefault(tier, []).append(command)
            return finished(command, tier, cpu="avx2")

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            stdout = StringIO()
            with (
                redirect_stdout(stdout),
                patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": str(summary)}, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                self.assertEqual(simd.main([]), 0)
            report = summary.read_text(encoding="utf-8")
        self.assertIn("| avx2 | OK |", report)
        self.assertIn("| avx512,nogfni | not covered, CPU only reaches avx2 |", report)
        self.assertIn("::warning::SIMD avx512,nogfni not covered", stdout.getvalue())
        self.assertGreater(len(runs["avx2"]), 1)
        self.assertEqual(runs["avx512,nogfni"], [REPORT_CAPS])

    def test_expected_level_matches_the_reports_of_real_cpus(self):
        for cpu, levels in REPORTED.items():
            for tier, level in zip(("auto", *simd.CAPS), levels, strict=True):
                with self.subTest(cpu=cpu, tier=tier):
                    self.assertEqual(simd.expected_level(tier, cpu), level)

    def test_cap_without_effect_fails_instead_of_looking_unsupported(self):
        def failed_tiers(broken):
            def fake_run(command, **kwargs):
                if command[0] == "cargo":
                    return subprocess.CompletedProcess(
                        command, 0, artifacts(built_targets(command))
                    )
                tier = kwargs["env"]["DASHNZB_SIMD"]
                level = "avx512+gfni" if tier in broken else None
                return finished(command, tier, level=level)

            stdout = StringIO()
            with (
                redirect_stdout(stdout),
                patch.dict(os.environ, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                self.assertEqual(simd.main([]), 1)
            return re.findall(
                r"^\| (\S+) \| report_detected_caps \(expected \S+, got avx512\+gfni\) \|",
                stdout.getvalue(),
                re.MULTILINE,
            )

        self.assertEqual(failed_tiers(simd.CAPS), list(simd.CAPS))
        self.assertEqual(failed_tiers(["avx512,nogfni"]), ["avx512,nogfni"])

    def test_unknown_simd_level_fails(self):
        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                return subprocess.CompletedProcess(
                    command, 0, artifacts(built_targets(command))
                )
            return subprocess.CompletedProcess(command, 0, stderr="")

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            with (
                redirect_stdout(StringIO()),
                patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": str(summary)}, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                self.assertEqual(simd.main(["--native-only"]), 1)
            self.assertIn("| auto | report_detected_caps |", summary.read_text(encoding="utf-8"))

    def test_capped_tier_filters_match_modules_with_tests(self):
        for crate, filters in (
            ("dashnzb-core", simd.CORE_FILTERS),
            ("dashnzb-engine", simd.ENGINE_FILTERS),
        ):
            for name in filters:
                with self.subTest(crate=crate, filter=name):
                    module = ROOT.joinpath("crates", crate, "src", *name.split("::")[:-1])
                    sources = [module.with_suffix(".rs"), *module.rglob("*.rs")]
                    self.assertTrue(
                        any(
                            re.search(r"#\[(?:tokio::)?test\b", path.read_text(encoding="utf-8"))
                            for path in sources
                            if path.is_file()
                        )
                    )

    def test_probes_only_mode_builds_and_runs_only_process_recovery(self):
        builds = []
        runs = []

        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                builds.append(command)
                return subprocess.CompletedProcess(
                    command, 0, artifacts(built_targets(command))
                )
            self.assertEqual(kwargs["env"]["DASHNZB_SIMD"], "auto")
            self.assertEqual(kwargs["cwd"], Path("/process_recovery"))
            runs.append(command)
            return subprocess.CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            stdout = StringIO()
            env = {
                "SIMD_PROFILE": "ci",
                "GITHUB_STEP_SUMMARY": str(summary),
            }
            with (
                redirect_stdout(stdout),
                patch.dict(os.environ, env, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                rc = simd.main(
                    [
                        "--probes-only",
                        "--toolchain",
                        "stable-x86_64-unknown-linux-gnu",
                    ]
                )
                self.assertEqual(rc, 0)
            report = summary.read_text(encoding="utf-8")
            self.assertIn("| Build | OK |", report)
            self.assertIn("| recovery | OK |", report)
            self.assertIn(report.strip(), stdout.getvalue())

        self.assertEqual(len(builds), 1)
        self.assertEqual(builds[0][1], "+stable-x86_64-unknown-linux-gnu")
        self.assertEqual(builds[0][builds[0].index("--profile") + 1], "ci")
        self.assertIn("-p", builds[0])
        self.assertIn("dashnzb-testkit", builds[0])
        self.assertNotIn("--lib", builds[0])
        self.assertEqual(built_targets(builds[0]), ("process_recovery",))
        self.assertEqual(runs, [["/bin/process_recovery"]])

    def test_probes_only_mode_failure_returns_nonzero(self):
        builds = []

        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                builds.append(command)
                return subprocess.CompletedProcess(
                    command, 0, artifacts(built_targets(command))
                )
            return subprocess.CompletedProcess(command, 1)

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            env = {
                "SIMD_PROFILE": "release",
                "GITHUB_STEP_SUMMARY": str(summary),
            }
            with (
                redirect_stdout(StringIO()),
                patch.dict(os.environ, env, clear=True),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                self.assertEqual(simd.main(["--probes-only"]), 1)
            report = summary.read_text(encoding="utf-8")
            self.assertIn("| Build | OK |", report)
            self.assertIn("| recovery | process_recovery |", report)

        self.assertEqual(len(builds), 1)
        self.assertEqual(builds[0][builds[0].index("--profile") + 1], "release")

    def test_native_only_and_probes_only_are_mutually_exclusive(self):
        stderr = StringIO()
        with redirect_stderr(stderr), self.assertRaises(SystemExit) as cm:
            simd.parse_args(["--native-only", "--probes-only"])
        self.assertEqual(cm.exception.code, 2)
        self.assertIn("not allowed with argument", stderr.getvalue())
