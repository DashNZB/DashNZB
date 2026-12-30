"""Build SIMD test binaries once, then run native or capped x86-64 tiers."""

import argparse
import json
import os
import re
import subprocess
import time
from pathlib import Path

LIBS = ("dashnzb_core", "dashnzb_engine", "dashnzb_nntp")
CORE_FILTERS = ("simd::", "yenc::", "par2::", "archive::", "storage::")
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
X86_LEVELS = ("scalar", "sse2", "ssse3", "avx2", "avx512")
REPORTED_LEVELS = re.compile(r"^simd: detected=(\S+) effective=(\S+)", re.MULTILINE)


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
        help="Rustup toolchain name without leading '+' (default: rust-toolchain.toml).",
    )
    return parser.parse_args(argv)


def simd_profile():
    return os.environ.get("SIMD_PROFILE") or "ci"


def build(targets, *args, toolchain=None):
    profile = simd_profile()
    command = [
        "cargo",
        *([f"+{toolchain.lstrip('+')}"] if toolchain else []),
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


def expected_level(tier, detected):
    """Return the level that DASHNZB_SIMD=tier must give on a CPU with the detected level.

    The variable can only lower the level: AVX2 CPUs stay at AVX2 in the avx512 tier,
    and ARM CPUs stay at NEON in every x86 tier.
    """
    level, _, option = tier.partition(",")
    cpu, _, gfni = detected.partition("+")
    if tier == "auto" or (cpu not in X86_LEVELS and level != "scalar"):
        return detected
    if cpu in X86_LEVELS:
        level = min(level, cpu, key=X86_LEVELS.index)
    keeps_gfni = gfni and option != "nogfni" and level in ("avx2", "avx512")
    return f"{level}+gfni" if keeps_gfni else level


def reported_levels(bins, env):
    """Return the CPU's SIMD level and the one the tests will use, or None if unknown."""
    exe, cwd = bins["dashnzb_core"]
    result = subprocess.run(
        [exe, "--ignored", "--nocapture", "report_detected_caps"],
        cwd=cwd,
        env=env,
        check=False,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    print(result.stderr, end="", flush=True)
    match = REPORTED_LEVELS.search(result.stderr)
    return match.groups() if match and not result.returncode else None


def tier_commands(tier, *, include_probes=False, full_tiers=False):
    filtered = tier != "auto" and not full_tiers
    commands = [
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
        env = dict(os.environ, DASHNZB_SIMD=tier)
        detected, level = reported_levels(bins, env) or (None, None)
        problem = None
        if level is None:
            problem = "report_detected_caps"
        elif level != (expected := expected_level(tier, detected)):
            problem = f"report_detected_caps (expected {expected}, got {level})"
        elif tier != "auto" and level.partition("+")[0] != tier.partition(",")[0]:
            print(f"::warning::SIMD {tier} not covered, this CPU only reaches {level}")
            rows.append(f"| {tier} | not covered, CPU only reaches {level} | 0.0 |")
            continue
        failed, elapsed = run_commands(
            f"SIMD {tier}",
            tier_commands(
                tier, include_probes=include_probes, full_tiers=full_tiers
            ),
            bins,
            env,
        )
        if problem:
            failed.insert(0, problem)
        if failed:
            failures.append(tier)
            print(f"::error::SIMD {tier} failed in {', '.join(failed)}")
        rows.append(f"| {tier} | {', '.join(failed) or 'OK'} | {elapsed:.1f} |")
    emit_summary(rows)
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
