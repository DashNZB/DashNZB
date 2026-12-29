"""Select CI check groups from changed repository paths."""

from __future__ import annotations

import os
import re
import subprocess
from collections.abc import Iterable, Mapping

FLAGS = ("full", "rust", "simd", "simd_cross_os", "anneal", "webui")

RELEASE_DOCS = frozenset(
    {
        "README.md",
        "REFERENCE.md",
        "CONTRIBUTING.md",
        "SECURITY.md",
        "CHANGELOG.md",
    }
)

CARGO_SHARED = (
    "Cargo.toml",
    "Cargo.lock",
    ".cargo/**",
)

CORE_CRATES = (
    "crates/dashnzb-core/**",
    "crates/dashnzb-nntp/**",
    "crates/dashnzb-engine/**",
    "crates/dashnzb-testkit/**",
    "crates/dashnzb-test-support/**",
)

META_SELF = (
    ".github/workflows/changes.yml",
    "tools/ci/select_checks.py",
)

RUST_PATTERNS = (
    "crates/**",
    *CARGO_SHARED,
    ".github/workflows/ci.yml",
    *META_SELF,
)

SIMD_PATTERNS = (
    *CORE_CRATES,
    *CARGO_SHARED,
    ".github/workflows/simd.yml",
    "tools/ci/simd_tiers.py",
    *META_SELF,
)

SIMD_CROSS_OS_PATTERNS = (
    "crates/dashnzb-core/src/simd*",
    "crates/dashnzb-core/src/yenc*",
    "crates/dashnzb-core/src/par2*",
    "crates/dashnzb-core/src/archive*",
    "crates/dashnzb-core/src/storage*",
    "crates/dashnzb-core/src/checksum*",
    "crates/dashnzb-core/build.rs",
    "crates/dashnzb-core/Cargo.toml",
    "crates/dashnzb-nntp/**",
    "crates/dashnzb-engine/Cargo.toml",
    "crates/dashnzb-engine/src/postproc/**",
    "crates/dashnzb-engine/src/engine/download/**",
    *CARGO_SHARED,
    ".github/workflows/simd.yml",
    "tools/ci/simd_tiers.py",
    *META_SELF,
)

ANNEAL_PATTERNS = (
    "crates/dashnzb-engine/src/engine/download/tail_hedges/selection.rs",
    "tools/anneal/**",
    ".github/workflows/ci.yml",
    *META_SELF,
)

WEBUI_PATTERNS = (
    "crates/dashnzb-api/ui/**",
    "crates/dashnzb-api/src/ui.rs",
    "tools/webui/**",
    ".github/workflows/ci.yml",
    *META_SELF,
)

SHA_RE = re.compile(r"[0-9a-f]{40}")
ZERO_SHA = "0" * 40


def all_checks() -> dict[str, bool]:
    return {flag: True for flag in FLAGS}


def is_valid_base(base: str) -> bool:
    return bool(SHA_RE.fullmatch(base)) and base != ZERO_SHA


def matches_pattern(path: str, pattern: str) -> bool:
    if pattern.endswith("/**"):
        return path.startswith(pattern[:-2])
    if pattern.endswith("*"):
        return path.startswith(pattern[:-1])
    return path == pattern


def matches_any(paths: Iterable[str], patterns: Iterable[str]) -> bool:
    pattern_tuple = tuple(patterns)
    return any(
        matches_pattern(path, pattern)
        for path in paths
        for pattern in pattern_tuple
    )


def select_checks(
    paths: Iterable[str] | None,
    *,
    event_name: str = "push",
    force_all: bool = False,
) -> dict[str, bool]:
    if force_all or paths is None:
        return all_checks()

    changed = tuple(paths)
    cross_os_match = matches_any(changed, SIMD_CROSS_OS_PATTERNS)
    simd = matches_any(changed, SIMD_PATTERNS) or cross_os_match
    simd_cross_os = simd if event_name == "pull_request" else cross_os_match
    return {
        "full": any(path not in RELEASE_DOCS for path in changed),
        "rust": matches_any(changed, RUST_PATTERNS),
        "simd": simd,
        "simd_cross_os": simd_cross_os,
        "anneal": matches_any(changed, ANNEAL_PATTERNS),
        "webui": matches_any(changed, WEBUI_PATTERNS),
    }


def changed_paths(
    base: str, *, cwd: os.PathLike[str] | str | None = None
) -> list[str] | None:
    if not is_valid_base(base):
        return None
    try:
        have_base = (
            subprocess.run(
                ["git", "cat-file", "-e", f"{base}^{{commit}}"],
                cwd=cwd,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            ).returncode
            == 0
        )
        if not have_base:
            # Multi-commit pushes may start before our shallow checkout.
            fetched = subprocess.run(
                [
                    "git",
                    "fetch",
                    "--depth=1",
                    "--no-tags",
                    "--filter=blob:none",
                    "origin",
                    base,
                ],
                cwd=cwd,
                check=False,
            )
            if fetched.returncode != 0:
                return None

        diff = subprocess.run(
            ["git", "diff", "--name-only", "-z", "--no-renames", base, "HEAD"],
            cwd=cwd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
    except OSError:
        return None

    if diff.returncode != 0:
        return None
    raw = diff.stdout.decode("utf-8", errors="surrogateescape")
    return [path for path in raw.split("\0") if path]


def _is_forced(env: Mapping[str, str]) -> bool:
    force_full = env.get("FORCE_FULL", "").strip().lower()
    if force_full not in ("", "false", "0"):
        return True
    return (
        env.get("EVENT_NAME", "") == "workflow_dispatch"
        or env.get("REF_TYPE", "") == "tag"
    )


def resolve_from_env(
    env: Mapping[str, str], *, cwd: os.PathLike[str] | str | None = None
) -> dict[str, bool]:
    if _is_forced(env):
        return all_checks()
    paths = changed_paths(env.get("BASE", ""), cwd=cwd)
    return select_checks(paths, event_name=env.get("EVENT_NAME", ""))


def format_outputs(checks: Mapping[str, bool]) -> str:
    return "\n".join(f"{flag}={str(bool(checks[flag])).lower()}" for flag in FLAGS)


def main(env: Mapping[str, str] | None = None) -> int:
    environ = os.environ if env is None else env
    checks = resolve_from_env(environ)
    rendered = format_outputs(checks)
    print(rendered)
    if output_path := environ.get("GITHUB_OUTPUT"):
        with open(output_path, "a", encoding="utf-8") as output:
            print(rendered, file=output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
