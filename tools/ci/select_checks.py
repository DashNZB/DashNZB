"""Select CI check groups from changed repository paths."""

from __future__ import annotations

import os
import re
import subprocess
from collections.abc import Iterable, Mapping

FLAGS = (
    "full",
    "rust",
    "simd",
    "simd_cross_os",
    "recovery_probe",
    "anneal",
    "webui",
    "webui_embed",
    "workflows",
    "docker",
)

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

WEBUI_ASSET_PATTERNS = ("crates/dashnzb-api/ui/**",)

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
    "crates/dashnzb-core/src/config/secret_store*",
    "crates/dashnzb-core/build.rs",
    "crates/dashnzb-core/Cargo.toml",
    "crates/dashnzb-nntp/**",
    "crates/dashnzb-engine/Cargo.toml",
    "crates/dashnzb-engine/src/postproc/**",
    "crates/dashnzb-engine/src/engine/download/**",
    "crates/dashnzb-engine/src/engine/hard_links*",
    "crates/dashnzb-engine/src/notify/**",
    "crates/dashnzb-engine/src/watch*",
    *CARGO_SHARED,
    ".github/workflows/simd.yml",
    "tools/ci/simd_tiers.py",
    *META_SELF,
)

RECOVERY_PROBE_PATTERNS = (
    "crates/dashnzb-api/src/**",
    "crates/dashnzb-api/Cargo.toml",
    "crates/dashnzb-api/build.rs",
)

ANNEAL_PATTERNS = (
    "crates/dashnzb-engine/src/engine/download/tail_hedges/selection.rs",
    "tools/anneal/**",
    ".github/workflows/ci.yml",
    *META_SELF,
)

WEBUI_PATTERNS = (
    *WEBUI_ASSET_PATTERNS,
    "crates/dashnzb-api/src/ui.rs",
    "tools/webui/**",
    ".github/workflows/ci.yml",
    *META_SELF,
)

WEBUI_EMBED_PATTERNS = (
    *WEBUI_ASSET_PATTERNS,
    ".github/workflows/ci.yml",
    *META_SELF,
)

WORKFLOWS_PATTERNS = (
    ".github/workflows/**",
    *META_SELF,
)

DOCKER_PATTERNS = (
    "Dockerfile",
    ".dockerignore",
    "docker/**",
    ".github/workflows/ci.yml",
    *META_SELF,
)

KNOWN_OTHER_PATTERNS = (
    "LICENSE",
    ".gitignore",
    "docs/**",
    "tools/WEBUI_ACTIONS.md",
    "tools/ci/**",
    "tools/bench/**",
    "tools/compatibility/**",
    "tools/archive/**",
)

ALL_KNOWN_PATTERNS = tuple(
    dict.fromkeys(
        (
            *RUST_PATTERNS,
            *SIMD_PATTERNS,
            *SIMD_CROSS_OS_PATTERNS,
            *RECOVERY_PROBE_PATTERNS,
            *ANNEAL_PATTERNS,
            *WEBUI_PATTERNS,
            *WEBUI_EMBED_PATTERNS,
            *WORKFLOWS_PATTERNS,
            *DOCKER_PATTERNS,
            *KNOWN_OTHER_PATTERNS,
        )
    )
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


def matches_path(path: str, patterns: Iterable[str]) -> bool:
    return any(matches_pattern(path, pattern) for pattern in patterns)


def matches_any(paths: Iterable[str], patterns: Iterable[str]) -> bool:
    pattern_tuple = tuple(patterns)
    return any(matches_path(path, pattern_tuple) for path in paths)


def matches_rust_path(path: str) -> bool:
    return matches_path(path, RUST_PATTERNS) and not matches_path(
        path, WEBUI_ASSET_PATTERNS
    )


def is_known_path(path: str) -> bool:
    return path in RELEASE_DOCS or matches_path(path, ALL_KNOWN_PATTERNS)


def select_checks(
    paths: Iterable[str] | None,
    *,
    event_name: str = "push",
    force_all: bool = False,
) -> dict[str, bool]:
    if force_all or paths is None:
        return all_checks()

    changed = tuple(paths)
    if any(not is_known_path(path) for path in changed):
        return all_checks()

    cross_os_match = matches_any(changed, SIMD_CROSS_OS_PATTERNS)
    simd = matches_any(changed, SIMD_PATTERNS) or cross_os_match
    simd_cross_os = simd if event_name == "pull_request" else cross_os_match
    recovery_probe = simd or matches_any(changed, RECOVERY_PROBE_PATTERNS)
    return {
        "full": any(path not in RELEASE_DOCS for path in changed),
        "rust": any(matches_rust_path(path) for path in changed),
        "simd": simd,
        "simd_cross_os": simd_cross_os,
        "recovery_probe": recovery_probe,
        "anneal": matches_any(changed, ANNEAL_PATTERNS),
        "webui": matches_any(changed, WEBUI_PATTERNS),
        "webui_embed": matches_any(changed, WEBUI_EMBED_PATTERNS),
        "workflows": matches_any(changed, WORKFLOWS_PATTERNS),
        "docker": matches_any(changed, DOCKER_PATTERNS),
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
