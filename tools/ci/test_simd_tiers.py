import json
import os
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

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


class TierTests(unittest.TestCase):
    @patch("simd_tiers.subprocess.run")
    def test_incomplete_build_rejected(self, run):
        run.return_value.stdout = artifacts(simd.LIBS[:-1])
        with self.assertRaises(RuntimeError):
            simd.build(simd.LIBS, "--lib")

    def test_failure_preserves_remaining_tiers(self):
        builds = []
        runs = {}

        def fake_run(command, **kwargs):
            if command[0] == "cargo":
                builds.append(command)
                targets = simd.LIBS if "--lib" in command else simd.SUITES
                return subprocess.CompletedProcess(command, 0, artifacts(targets))
            tier = kwargs["env"]["DASHNZB_SIMD"]
            name = Path(command[0]).name
            self.assertEqual(kwargs["cwd"], Path("/") / name)
            runs.setdefault(tier, []).append(command)
            failed = tier == "scalar" and name == "fault_tolerance"
            return subprocess.CompletedProcess(command, int(failed))

        with tempfile.TemporaryDirectory() as folder:
            summary = Path(folder) / "summary"
            env = {"SIMD_PROFILE": "release", "GITHUB_STEP_SUMMARY": str(summary)}
            with (
                redirect_stdout(StringIO()),
                patch.dict(os.environ, env),
                patch("simd_tiers.subprocess.run", fake_run),
            ):
                self.assertTrue(simd.main())
            self.assertIn("| scalar | fault_tolerance |", summary.read_text())
        self.assertEqual(len(builds), 2)
        for command in builds:
            self.assertIn("--no-run", command)
            self.assertEqual(command[command.index("--profile") + 1], "release")
        self.assertEqual(builds[1].count("--test"), 5)
        self.assertEqual(
            list(runs), ["auto", "scalar", "sse2", "ssse3", "avx2", "avx512,nogfni"]
        )
        for tier, commands in runs.items():
            self.assertEqual(commands[0][-1], "report_detected_caps")
            expected = simd.LIBS if tier == "auto" else (*simd.LIBS[:2], *simd.SUITES)
            self.assertEqual(commands[1:], [[f"/bin/{name}"] for name in expected])
