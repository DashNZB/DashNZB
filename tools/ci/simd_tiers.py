"""Build SIMD test binaries once, then run native or capped x86-64 tiers."""

import argparse
import json
import os
import subprocess
import time
from pathlib import Path

LIBS = ("dashnzb_core", "dashnzb_engine", "dashnzb_nntp")
CORE_FILTERS = ("simd::", "yenc::", "par2::", "archive::", "storage::", "checksum::")
ENGINE_FILTERS = (
    "postproc::",
    "engine::download::",
    "engine::pipeline::",
    "engine::tests_resume::",
)
SUITES = (
    "fault_tolerance",
    "prop_fuzz_tests",
    "par2_naming_and_nntp_limits",
    "orphan_recovery_naming",
    "provider_scheduling_matrix",
)
PROBE_SUITES = ("network_bench", "process_recovery")
SQLITE_PROBE_FILTERS = (
    "state::segment_cleanup",
    "state::segments",
    "state::payload",
    "state::secret_lifecycle",
)
CAPS = ("scalar", "sse2", "ssse3", "avx2", "avx512,nogfni")


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Build SIMD test binaries once and run native or capped tiers."
    )
    parser.add_argument(
        "--native-only",
        action="store_true",
        help="Build and run native library tests only.",
    )
    parser.add_argument(
        "--toolchain",
        default="stable",
        help="Rustup toolchain name without leading '+' (default: stable).",
    )
    return parser.parse_args(argv)


def build(targets, *args, toolchain="stable"):
    profile = os.environ.get("SIMD_PROFILE") or "ci"
    command = [
        "cargo",
        f"+{toolchain.lstrip('+')}",
        "test",
        "--locked",
        "--profile",
        profile,
        "--no-run",
        "--message-format=json-render-diagnostics",
        *args,
    ]
    result = subprocess.run(
        command, check=True, stdout=subprocess.PIPE, text=True, encoding="utf-8"
    )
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


def tier_commands(tier, *, include_probes=False):
    commands = [
        (
            "report_detected_caps",
            "dashnzb_core",
            ("--ignored", "--nocapture", "report_detected_caps"),
        ),
        ("dashnzb_core", "dashnzb_core", CORE_FILTERS),
        ("dashnzb_engine", "dashnzb_engine", ENGINE_FILTERS),
    ]
    if tier == "auto":
        commands.append(("dashnzb_nntp", "dashnzb_nntp", ()))
        if include_probes:
            commands.extend((suite, suite, ()) for suite in PROBE_SUITES)
            commands.append(
                ("dashnzb_core:sqlite", "dashnzb_core", SQLITE_PROBE_FILTERS)
            )
    else:
        commands.extend((suite, suite, ()) for suite in SUITES)
    return commands


def main(argv=None):
    args = parse_args(argv)
    include_probes = (
        not args.native_only and os.environ.get("SIMD_INCLUDE_PROBES") == "1"
    )
    # Keep testkit's test-support features separate from the library tests.
    started = time.monotonic()
    packages = [arg for name in LIBS for arg in ("-p", name.replace("_", "-"))]
    bins = build(LIBS, "--lib", *packages, toolchain=args.toolchain)
    if not args.native_only:
        suites = (*SUITES, *PROBE_SUITES) if include_probes else SUITES
        tests = [arg for name in suites for arg in ("--test", name)]
        bins.update(
            build(suites, "-p", "dashnzb-testkit", *tests, toolchain=args.toolchain)
        )
    rows = [
        "| SIMD | Result | Seconds |",
        "| --- | --- | ---: |",
        f"| Build | OK | {time.monotonic() - started:.1f} |",
    ]
    tiers = ("auto",) if args.native_only else ("auto", *CAPS)
    failures = []
    for tier in tiers:
        print(f"::group::SIMD {tier}", flush=True)
        start = time.monotonic()
        env = dict(os.environ, DASHNZB_SIMD=tier)
        failed = []
        for label, target, cmd_args in tier_commands(
            tier, include_probes=include_probes
        ):
            exe, cwd = bins[target]
            suffix = f" {' '.join(cmd_args)}" if cmd_args else ""
            print(f"Running {target}{suffix}", flush=True)
            if subprocess.run([exe, *cmd_args], cwd=cwd, env=env, check=False).returncode:
                failed.append(label)
        print("::endgroup::", flush=True)
        if failed:
            failures.append(tier)
            print(f"::error::SIMD {tier} failed in {', '.join(failed)}")
        rows.append(
            f"| {tier} | {', '.join(failed) or 'OK'} | {time.monotonic() - start:.1f} |"
        )
    summary = "\n".join(rows)
    print(summary)
    if summary_path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary_path, "a", encoding="utf-8") as report:
            print(summary, file=report)
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
