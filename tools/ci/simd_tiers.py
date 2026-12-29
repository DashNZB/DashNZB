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
RECOVERY_PROBE_SUITES = ("process_recovery",)
CAPS = ("scalar", "sse2", "ssse3", "avx2", "avx512,nogfni")


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Build SIMD test binaries once and run native or capped tiers."
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--native-only",
        action="store_true",
        help="Build and run full native library tests only.",
    )
    mode.add_argument(
        "--probes-only",
        action="store_true",
        help="Build and run the process_recovery probe only.",
    )
    parser.add_argument(
        "--full-tiers",
        action="store_true",
        help="Run unfiltered library suites on capped tiers too (automatic for release profile).",
    )
    parser.add_argument(
        "--toolchain",
        default="stable",
        help="Rustup toolchain name without leading '+' (default: stable).",
    )
    return parser.parse_args(argv)


def simd_profile():
    return os.environ.get("SIMD_PROFILE") or "ci"


def build(targets, *args, toolchain="stable"):
    profile = simd_profile()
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


def tier_commands(tier, *, include_probes=False, full_tiers=False):
    filtered = tier != "auto" and not full_tiers
    commands = [
        (
            "report_detected_caps",
            "dashnzb_core",
            ("--ignored", "--nocapture", "report_detected_caps"),
        ),
        ("dashnzb_core", "dashnzb_core", CORE_FILTERS if filtered else ()),
        ("dashnzb_engine", "dashnzb_engine", ENGINE_FILTERS if filtered else ()),
    ]
    if tier == "auto":
        commands.append(("dashnzb_nntp", "dashnzb_nntp", ()))
        if include_probes:
            # Full dashnzb_core above already covers the SQLite state regression suite.
            commands.extend((suite, suite, ()) for suite in PROBE_SUITES)
    else:
        commands.extend((suite, suite, ()) for suite in SUITES)
    return commands


def run_commands(group, commands, bins, env):
    print(f"::group::{group}", flush=True)
    start = time.monotonic()
    failed = []
    for label, target, cmd_args in commands:
        exe, cwd = bins[target]
        suffix = f" {' '.join(cmd_args)}" if cmd_args else ""
        print(f"Running {target}{suffix}", flush=True)
        if subprocess.run([exe, *cmd_args], cwd=cwd, env=env, check=False).returncode:
            failed.append(label)
    print("::endgroup::", flush=True)
    return failed, time.monotonic() - start


def emit_summary(rows):
    summary = "\n".join(rows)
    print(summary)
    if summary_path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary_path, "a", encoding="utf-8") as report:
            print(summary, file=report)


def main(argv=None):
    args = parse_args(argv)
    if args.probes_only:
        started = time.monotonic()
        tests = [arg for name in RECOVERY_PROBE_SUITES for arg in ("--test", name)]
        bins = build(
            RECOVERY_PROBE_SUITES,
            "-p",
            "dashnzb-testkit",
            *tests,
            toolchain=args.toolchain,
        )
        rows = [
            "| Probe | Result | Seconds |",
            "| --- | --- | ---: |",
            f"| Build | OK | {time.monotonic() - started:.1f} |",
        ]
        commands = [(suite, suite, ()) for suite in RECOVERY_PROBE_SUITES]
        failed, elapsed = run_commands(
            "Probe recovery",
            commands,
            bins,
            dict(os.environ, DASHNZB_SIMD="auto"),
        )
        if failed:
            print(f"::error::Probe recovery failed in {', '.join(failed)}")
        rows.append(f"| recovery | {', '.join(failed) or 'OK'} | {elapsed:.1f} |")
        emit_summary(rows)
        return int(bool(failed))

    include_probes = (
        not args.native_only and os.environ.get("SIMD_INCLUDE_PROBES") == "1"
    )
    full_tiers = args.full_tiers or simd_profile() == "release"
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
        failed, elapsed = run_commands(
            f"SIMD {tier}",
            tier_commands(
                tier, include_probes=include_probes, full_tiers=full_tiers
            ),
            bins,
            dict(os.environ, DASHNZB_SIMD=tier),
        )
        if failed:
            failures.append(tier)
            print(f"::error::SIMD {tier} failed in {', '.join(failed)}")
        rows.append(f"| {tier} | {', '.join(failed) or 'OK'} | {elapsed:.1f} |")
    emit_summary(rows)
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
