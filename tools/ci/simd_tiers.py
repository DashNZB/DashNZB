"""Build native x86-64 tests once, then rerun with process-wide SIMD caps."""

import json
import os
import subprocess
import time
from pathlib import Path

LIBS = ("dashnzb_core", "dashnzb_engine", "dashnzb_nntp")
SUITES = (
    "fault_tolerance",
    "prop_fuzz_tests",
    "par2_naming_and_nntp_limits",
    "orphan_recovery_naming",
    "provider_scheduling_matrix",
)
CAPS = ("scalar", "sse2", "ssse3", "avx2", "avx512,nogfni")


def build(targets, *args):
    profile = os.environ.get("SIMD_PROFILE", "ci")
    command = [
        "cargo",
        "+stable",
        "test",
        "--locked",
        "--profile",
        profile,
        "--no-run",
        "--message-format=json-render-diagnostics",
        *args,
    ]
    result = subprocess.run(command, check=True, stdout=subprocess.PIPE, text=True)
    binaries = {}
    for line in result.stdout.splitlines():
        item = json.loads(line)
        if (
            item["reason"] == "compiler-artifact"
            and item["profile"]["test"]
            and item["executable"]
        ):
            binaries[item["target"]["name"]] = (
                item["executable"],
                Path(item["manifest_path"]).parent,
            )
    if set(binaries) != set(targets):
        raise RuntimeError(f"Expected {targets}, got {list(binaries)}")
    return binaries


def main():
    # Keep testkit's test-support features separate from the library tests.
    started = time.monotonic()
    packages = [arg for name in LIBS for arg in ("-p", name.replace("_", "-"))]
    bins = build(LIBS, "--lib", *packages)
    tests = [arg for name in SUITES for arg in ("--test", name)]
    bins.update(build(SUITES, "-p", "dashnzb-testkit", *tests))
    rows = [
        "| SIMD | Result | Seconds |",
        "| --- | --- | ---: |",
        f"| Build | OK | {time.monotonic() - started:.1f} |",
    ]
    failures = []
    for tier in ("auto", *CAPS):
        print(f"::group::SIMD {tier}", flush=True)
        start = time.monotonic()
        env = dict(os.environ, DASHNZB_SIMD=tier)
        targets = (
            LIBS if tier == "auto" else ("dashnzb_core", "dashnzb_engine", *SUITES)
        )
        failed = []
        commands = [
            ("dashnzb_core", "--ignored", "--nocapture", "report_detected_caps")
        ]
        commands.extend((target,) for target in targets)
        for target, *args in commands:
            exe, cwd = bins[target]
            print(f"Running {target} {' '.join(args)}", flush=True)
            if subprocess.run([exe, *args], cwd=cwd, env=env, check=False).returncode:
                failed.append(target)
        print("::endgroup::", flush=True)
        if failed:
            failures.append(tier)
            print(f"::error::SIMD {tier} failed in {', '.join(failed)}")
        rows.append(
            f"| {tier} | {', '.join(failed) or 'OK'} | {time.monotonic() - start:.1f} |"
        )
    summary = "\n".join(rows)
    print(summary)
    if "GITHUB_STEP_SUMMARY" in os.environ:
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as report:
            print(summary, file=report)
    return bool(failures)


if __name__ == "__main__":
    raise SystemExit(main())
