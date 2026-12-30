"""Offline tests for path-based CI check selection."""

import re
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

CI_DIR = Path(__file__).resolve().parent
if str(CI_DIR) not in sys.path:
    sys.path.insert(0, str(CI_DIR))

import select_checks as sc

ROOT = Path(__file__).resolve().parents[2]
VALID_BASE = "a" * 40


def expected(*enabled):
    active = set(enabled)
    unknown = active - set(sc.FLAGS)
    assert not unknown, f"Unknown flags: {unknown}"
    return {flag: flag in active for flag in sc.FLAGS}


def _strip_yaml_scalar(value):
    value = value.strip()
    if match := re.fullmatch(r"'((?:[^']|'')*)'(?:\s+#.*)?", value):
        return match.group(1).replace("''", "'")
    if match := re.fullmatch(r'"((?:[^"\\]|\\.)*)"(?:\s+#.*)?', value):
        return match.group(1)
    return re.sub(r"\s+#.*$", "", value).strip()


def _workflow_job_blocks(path):
    """Extract raw YAML job blocks under top-level `jobs:` without PyYAML."""
    lines = path.read_text(encoding="utf-8").splitlines()
    in_jobs = False
    blocks = {}
    current = None
    for line in lines:
        if not in_jobs:
            if re.match(r"^jobs:\s*(?:#.*)?$", line):
                in_jobs = True
            continue
        if line and not line.startswith(" ") and not line.startswith("#"):
            break
        if match := re.match(r"^  ([A-Za-z0-9_-]+):\s*(?:#.*)?$", line):
            current = match.group(1)
            blocks[current] = []
        elif current is not None:
            blocks[current].append(line)
    return {name: "\n".join(body) for name, body in blocks.items()}


def _job_concurrency_group(body):
    """Extract a job's `concurrency.group` scalar from a workflow job block."""
    in_concurrency = False
    concurrency_indent = 0
    for line in body.splitlines():
        stripped = line.lstrip(" ")
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(stripped)
        if not in_concurrency:
            if match := re.match(r"^concurrency:\s*(.*)$", stripped):
                inline = _strip_yaml_scalar(match.group(1))
                if inline:
                    return inline
                in_concurrency = True
                concurrency_indent = indent
            continue
        if indent <= concurrency_indent:
            break
        if match := re.match(r"^group:\s*(.+)$", stripped):
            return _strip_yaml_scalar(match.group(1))
    return None


def _job_run_commands(body):
    """Extract `run:` script bodies from a workflow job block without PyYAML."""
    lines = body.splitlines()
    commands = []
    idx = 0
    while idx < len(lines):
        line = lines[idx]
        match = re.match(r"^(\s*)(?:-\s+)?run:\s*(.*)$", line)
        if not match:
            idx += 1
            continue
        base_indent = len(match.group(1))
        value = match.group(2).strip()
        if re.fullmatch(r"[|>][-+]?\d*(?:\s+#.*)?", value):
            block_lines = []
            block_indent = None
            idx += 1
            while idx < len(lines):
                next_line = lines[idx]
                if not next_line.strip():
                    block_lines.append("")
                    idx += 1
                    continue
                next_indent = len(next_line) - len(next_line.lstrip(" "))
                if block_indent is None:
                    if next_indent <= base_indent:
                        break
                    block_indent = next_indent
                elif next_indent < block_indent:
                    break
                block_lines.append(next_line[block_indent:])
                idx += 1
            commands.append("\n".join(block_lines).strip())
        else:
            commands.append(_strip_yaml_scalar(value))
            idx += 1
    return commands


class PathSelectionTests(unittest.TestCase):
    def test_release_docs_and_empty_diff_skip_everything(self):
        for event in ("push", "pull_request"):
            with self.subTest(event=event, paths=[]):
                self.assertEqual(sc.select_checks([], event_name=event), expected())
            for doc in sorted(sc.RELEASE_DOCS):
                with self.subTest(event=event, paths=[doc]):
                    self.assertEqual(
                        sc.select_checks([doc], event_name=event), expected()
                    )
            with self.subTest(event=event, paths="all-docs"):
                self.assertEqual(
                    sc.select_checks(sorted(sc.RELEASE_DOCS), event_name=event),
                    expected(),
                )

    def test_nested_doc_names_and_known_other_files(self):
        for path in (
            "LICENSE",
            ".gitignore",
            "docs/README.md",
            "docs/BENCHMARKS.md",
            "tools/ci/test_docs.py",
            "tools/ci/release_ci.py",
            "tools/bench/run.py",
            "tools/compatibility/check.py",
            "tools/archive/legacy.py",
        ):
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    self.assertEqual(
                        sc.select_checks([path], event_name=event), expected("full")
                    )

        self.assertEqual(
            sc.select_checks(["crates/dashnzb-core/README.md"], event_name="push"),
            expected("full", "rust", "simd", "recovery_probe"),
        )
        self.assertEqual(
            sc.select_checks(
                ["crates/dashnzb-core/README.md"], event_name="pull_request"
            ),
            expected("full", "rust", "simd", "simd_cross_os", "recovery_probe"),
        )

    def test_rust_only_crates_do_not_trigger_simd(self):
        for path in (
            "crates/dashnzb-cli/src/main.rs",
            "crates/dashnzb-host/src/lib.rs",
            "crates/dashnzb-ffi/Cargo.toml",
            "crates/dashnzb-api/README.md",
        ):
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    self.assertEqual(
                        sc.select_checks([path], event_name=event),
                        expected("full", "rust"),
                    )

    def test_api_paths_trigger_recovery_probe_without_simd(self):
        for path in (
            "crates/dashnzb-api/src/auth.rs",
            "crates/dashnzb-api/src/handlers/queue.rs",
            "crates/dashnzb-api/Cargo.toml",
            "crates/dashnzb-api/build.rs",
        ):
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    got = sc.select_checks([path], event_name=event)
                    self.assertEqual(
                        got, expected("full", "rust", "recovery_probe")
                    )
                    self.assertFalse(got["simd"])
                    self.assertFalse(got["simd_cross_os"])

    def test_core_crates_non_sensitive_push_vs_pull_request(self):
        for path in (
            "crates/dashnzb-core/src/config/mod.rs",
            "crates/dashnzb-core/src/state/segments.rs",
            "crates/dashnzb-core/src/lib.rs",
            "crates/dashnzb-engine/src/engine/admin/rpc.rs",
            "crates/dashnzb-testkit/tests/network_bench.rs",
            "crates/dashnzb-test-support/src/lib.rs",
        ):
            with self.subTest(path=path):
                self.assertEqual(
                    sc.select_checks([path], event_name="push"),
                    expected("full", "rust", "simd", "recovery_probe"),
                )
                self.assertEqual(
                    sc.select_checks([path], event_name="pull_request"),
                    expected(
                        "full", "rust", "simd", "simd_cross_os", "recovery_probe"
                    ),
                )

    def test_simd_cross_os_sensitive_paths_on_push(self):
        crate_sensitive = (
            "crates/dashnzb-core/src/simd.rs",
            "crates/dashnzb-core/src/simd/avx2.rs",
            "crates/dashnzb-core/src/yenc.rs",
            "crates/dashnzb-core/src/yenc/mod.rs",
            "crates/dashnzb-core/src/par2/gf16.rs",
            "crates/dashnzb-core/src/archive/rar/codec.rs",
            "crates/dashnzb-core/src/storage/mod.rs",
            "crates/dashnzb-core/src/checksum.rs",
            "crates/dashnzb-core/src/config/secret_store.rs",
            "crates/dashnzb-core/src/config/secret_store/windows.rs",
            "crates/dashnzb-core/build.rs",
            "crates/dashnzb-core/Cargo.toml",
            "crates/dashnzb-nntp/src/lib.rs",
            "crates/dashnzb-engine/Cargo.toml",
            "crates/dashnzb-engine/src/postproc/mod.rs",
            "crates/dashnzb-engine/src/engine/download/mod.rs",
            "crates/dashnzb-engine/src/engine/hard_links.rs",
            "crates/dashnzb-engine/src/engine/hard_links/windows.rs",
            "crates/dashnzb-engine/src/notify/mod.rs",
            "crates/dashnzb-engine/src/watch.rs",
            "crates/dashnzb-engine/src/watch_tests.rs",
            "Cargo.toml",
            "Cargo.lock",
            ".cargo/config.toml",
            "rust-toolchain.toml",
        )
        for path in crate_sensitive:
            with self.subTest(path=path):
                self.assertEqual(
                    sc.select_checks([path], event_name="push"),
                    expected(
                        "full", "rust", "simd", "simd_cross_os", "recovery_probe"
                    ),
                )

        self.assertEqual(
            sc.select_checks([".github/workflows/simd.yml"], event_name="push"),
            expected(
                "full", "simd", "simd_cross_os", "recovery_probe", "workflows"
            ),
        )
        self.assertEqual(
            sc.select_checks(["tools/ci/simd_tiers.py"], event_name="push"),
            expected("full", "simd", "simd_cross_os", "recovery_probe"),
        )

    def test_pull_request_keeps_simd_cross_os_false_when_simd_is_false(self):
        cases = (
            (["README.md"], expected()),
            (["tools/webui/test_webui_i18n.cjs"], expected("full", "webui")),
            (
                ["crates/dashnzb-api/ui/app.js"],
                expected("full", "webui", "webui_embed"),
            ),
            (
                ["crates/dashnzb-api/src/ui.rs"],
                expected("full", "rust", "recovery_probe", "webui"),
            ),
            (
                ["crates/dashnzb-api/src/auth.rs"],
                expected("full", "rust", "recovery_probe"),
            ),
            (["crates/dashnzb-cli/src/main.rs"], expected("full", "rust")),
            (["tools/anneal/verify.sh"], expected("full", "anneal")),
            (
                [".github/workflows/network-bench.yml"],
                expected("full", "workflows"),
            ),
            (["Dockerfile"], expected("full", "docker")),
            (
                [".github/workflows/ci.yml"],
                expected(
                    "full",
                    "rust",
                    "anneal",
                    "webui",
                    "webui_embed",
                    "workflows",
                    "docker",
                ),
            ),
        )
        for paths, want in cases:
            with self.subTest(paths=paths):
                got = sc.select_checks(paths, event_name="pull_request")
                self.assertEqual(got, want)
                self.assertFalse(got["simd"])
                self.assertFalse(got["simd_cross_os"])

    def test_anneal_selection_and_boundaries(self):
        self.assertEqual(
            sc.select_checks(
                ["crates/dashnzb-engine/src/engine/download/tail_hedges/selection.rs"],
                event_name="push",
            ),
            expected(
                "full",
                "rust",
                "simd",
                "simd_cross_os",
                "recovery_probe",
                "anneal",
            ),
        )
        self.assertEqual(
            sc.select_checks(
                ["crates/dashnzb-engine/src/engine/download/tail_hedges.rs"],
                event_name="push",
            ),
            expected("full", "rust", "simd", "simd_cross_os", "recovery_probe"),
        )
        self.assertEqual(
            sc.select_checks(["tools/anneal/verify.sh"], event_name="push"),
            expected("full", "anneal"),
        )

    def test_webui_selection_and_boundaries(self):
        for path in (
            "crates/dashnzb-api/ui/index.html",
            "crates/dashnzb-api/ui/core.js",
            "crates/dashnzb-api/ui/nested/styles.css",
        ):
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    got = sc.select_checks([path], event_name=event)
                    self.assertEqual(
                        got, expected("full", "webui", "webui_embed")
                    )
                    self.assertFalse(got["rust"])
                    self.assertFalse(got["recovery_probe"])

        self.assertEqual(
            sc.select_checks(["crates/dashnzb-api/src/ui.rs"], event_name="push"),
            expected("full", "rust", "recovery_probe", "webui"),
        )
        self.assertEqual(
            sc.select_checks(
                ["crates/dashnzb-api/src/ui_helpers.rs"], event_name="push"
            ),
            expected("full", "rust", "recovery_probe"),
        )
        for path in (
            "tools/webui/test_webui_i18n.cjs",
            "tools/webui/test_webui_responsive.cjs",
        ):
            with self.subTest(path=path):
                got = sc.select_checks([path], event_name="push")
                self.assertEqual(got, expected("full", "webui"))
                self.assertFalse(got["webui_embed"])
                self.assertFalse(got["rust"])

    def test_docker_selection(self):
        for path in (
            "Dockerfile",
            ".dockerignore",
            "docker/entrypoint.sh",
            "docker/smoke-test.sh",
        ):
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    self.assertEqual(
                        sc.select_checks([path], event_name=event),
                        expected("full", "docker"),
                    )

    def test_workflow_and_meta_self_files(self):
        # Changing the selection itself runs ci.yml, but none of the SIMD platforms.
        for path in (
            ".github/workflows/ci.yml",
            ".github/workflows/changes.yml",
            "tools/ci/select_checks.py",
        ):
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    self.assertEqual(
                        sc.select_checks([path], event_name=event),
                        expected(
                            "full",
                            "rust",
                            "anneal",
                            "webui",
                            "webui_embed",
                            "workflows",
                            "docker",
                        ),
                    )
        for path in (
            ".github/workflows/release.yml",
            ".github/workflows/daily.yml",
            ".github/workflows/network-bench.yml",
            ".github/workflows/example.yaml",
        ):
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    self.assertEqual(
                        sc.select_checks([path], event_name=event),
                        expected("full", "workflows"),
                    )

    def test_unknown_paths_conservatively_run_all_checks(self):
        unknown_paths = (
            "rustfmt.toml",
            "clippy.toml",
            "new-dir/foo.rs",
            "misc/unknown.bin",
            "crates-extra/lib.rs",
            ".cargo-extra/config.toml",
            "tools/new_tool/x.py",
            "tools/anneal_extra/run.sh",
            "tools/webui_extra/app.js",
            "docker-extra/entrypoint.sh",
            ".github/dependabot.yml",
        )
        for path in unknown_paths:
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    self.assertEqual(
                        sc.select_checks([path], event_name=event),
                        sc.all_checks(),
                    )

        for paths in (
            ["README.md", "clippy.toml"],
            ["crates/dashnzb-api/ui/core.js", "new-dir/foo.rs"],
        ):
            with self.subTest(paths=paths):
                self.assertEqual(
                    sc.select_checks(paths, event_name="push"), sc.all_checks()
                )

    def test_prefix_and_glob_boundaries(self):
        cases = (
            ("crates/dashnzb-core-extra/src/lib.rs", expected("full", "rust")),
            ("crates/dashnzb-api/ui_extra/app.js", expected("full", "rust")),
            ("docs/Cargo.toml", expected("full")),
            ("docs/Cargo.lock", expected("full")),
            ("docs/Dockerfile", expected("full")),
            (
                "crates/dashnzb-core/src/other/simd.rs",
                expected("full", "rust", "simd", "recovery_probe"),
            ),
            (
                "crates/dashnzb-core/src/config/other_secret_store.rs",
                expected("full", "rust", "simd", "recovery_probe"),
            ),
            (
                "crates/dashnzb-engine/src/postproc_extra.rs",
                expected("full", "rust", "simd", "recovery_probe"),
            ),
            (
                "crates/dashnzb-engine/src/engine/download_extra.rs",
                expected("full", "rust", "simd", "recovery_probe"),
            ),
            (
                "crates/dashnzb-engine/src/engine/other_hard_links.rs",
                expected("full", "rust", "simd", "recovery_probe"),
            ),
        )
        for path, want in cases:
            with self.subTest(path=path):
                self.assertEqual(sc.select_checks([path], event_name="push"), want)

    def test_union_of_multiple_paths_and_invariants(self):
        got = sc.select_checks(
            [
                "README.md",
                "tools/webui/test_webui_i18n.cjs",
                "tools/anneal/verify.sh",
            ],
            event_name="push",
        )
        self.assertEqual(got, expected("full", "webui", "anneal"))

        self.assertEqual(
            sc.select_checks(
                [
                    "crates/dashnzb-api/ui/core.js",
                    "crates/dashnzb-cli/src/main.rs",
                ],
                event_name="push",
            ),
            expected("full", "rust", "webui", "webui_embed"),
        )

        for event in ("push", "pull_request"):
            for path in (
                "README.md",
                "docs/BENCHMARKS.md",
                "Dockerfile",
                ".github/workflows/release.yml",
                "crates/dashnzb-cli/src/main.rs",
                "crates/dashnzb-api/src/handlers/queue.rs",
                "crates/dashnzb-api/ui/core.js",
                "crates/dashnzb-core/src/config/mod.rs",
                "crates/dashnzb-core/src/config/secret_store.rs",
                "crates/dashnzb-core/src/simd.rs",
                "tools/webui/a.cjs",
                "tools/ci/simd_tiers.py",
                ".github/workflows/changes.yml",
                "rust-toolchain.toml",
                "clippy.toml",
            ):
                result = sc.select_checks([path], event_name=event)
                if result["simd_cross_os"]:
                    self.assertTrue(result["simd"], (event, path))
                if result["simd"]:
                    self.assertTrue(result["recovery_probe"], (event, path))
                if any(result[flag] for flag in sc.FLAGS if flag != "full"):
                    self.assertTrue(result["full"], (event, path))


class GitAndEnvTests(unittest.TestCase):
    def test_force_all_env_conditions_skip_git(self):
        forced_envs = (
            {"FORCE_FULL": "true", "EVENT_NAME": "push", "REF_TYPE": "branch", "BASE": VALID_BASE},
            {"FORCE_FULL": "false", "EVENT_NAME": "workflow_dispatch", "REF_TYPE": "branch", "BASE": VALID_BASE},
            {"FORCE_FULL": "false", "EVENT_NAME": "push", "REF_TYPE": "tag", "BASE": VALID_BASE},
            {"FORCE_FULL": "false", "EVENT_NAME": "push", "REF_TYPE": "branch", "BASE": ""},
            {"FORCE_FULL": "false", "EVENT_NAME": "push", "REF_TYPE": "branch", "BASE": sc.ZERO_SHA},
            {"FORCE_FULL": "false", "EVENT_NAME": "push", "REF_TYPE": "branch", "BASE": "deadbeef"},
            {"FORCE_FULL": "false", "EVENT_NAME": "push", "REF_TYPE": "branch", "BASE": "A" * 40},
            {"FORCE_FULL": "false", "EVENT_NAME": "push", "REF_TYPE": "branch", "BASE": VALID_BASE + "\n"},
            {"FORCE_FULL": "false", "EVENT_NAME": "push", "REF_TYPE": "branch", "BASE": " " + VALID_BASE},
        )
        for env in forced_envs:
            with self.subTest(env=env), patch("select_checks.subprocess.run") as run:
                self.assertEqual(sc.resolve_from_env(env), sc.all_checks())
                run.assert_not_called()

    def test_local_base_uses_no_renames_nul_diff_without_fetching(self):
        calls = []

        def fake_run(command, **kwargs):
            calls.append(command)
            if command[:2] == ["git", "cat-file"]:
                return subprocess.CompletedProcess(command, 0)
            if command[:2] == ["git", "diff"]:
                return subprocess.CompletedProcess(
                    command,
                    0,
                    stdout=b"README.md\x00tools/webui/a b.cjs\x00docs/weird\nname.txt\x00",
                    stderr=b"",
                )
            raise AssertionError(f"Unexpected command: {command}")

        env = {
            "FORCE_FULL": "false",
            "EVENT_NAME": "push",
            "REF_TYPE": "branch",
            "BASE": VALID_BASE,
        }
        with patch("select_checks.subprocess.run", fake_run):
            self.assertEqual(sc.resolve_from_env(env), expected("full", "webui"))

        self.assertEqual(
            calls,
            [
                ["git", "cat-file", "-e", f"{VALID_BASE}^{{commit}}"],
                ["git", "diff", "--name-only", "-z", "--no-renames", VALID_BASE, "HEAD"],
            ],
        )

    def test_missing_local_base_triggers_shallow_blobless_fetch(self):
        calls = []

        def fake_run(command, **kwargs):
            calls.append(command)
            if command[:2] == ["git", "cat-file"]:
                return subprocess.CompletedProcess(command, 1)
            if command[:2] == ["git", "fetch"]:
                return subprocess.CompletedProcess(command, 0)
            if command[:2] == ["git", "diff"]:
                return subprocess.CompletedProcess(
                    command, 0, stdout=b"README.md\x00", stderr=b""
                )
            raise AssertionError(f"Unexpected command: {command}")

        env = {
            "FORCE_FULL": "false",
            "EVENT_NAME": "push",
            "REF_TYPE": "branch",
            "BASE": VALID_BASE,
        }
        with patch("select_checks.subprocess.run", fake_run):
            self.assertEqual(sc.resolve_from_env(env), expected())

        self.assertEqual(
            calls,
            [
                ["git", "cat-file", "-e", f"{VALID_BASE}^{{commit}}"],
                [
                    "git",
                    "fetch",
                    "--depth=1",
                    "--no-tags",
                    "--filter=blob:none",
                    "origin",
                    VALID_BASE,
                ],
                ["git", "diff", "--name-only", "-z", "--no-renames", VALID_BASE, "HEAD"],
            ],
        )

    def test_git_failures_fall_back_to_all_checks(self):
        env = {
            "FORCE_FULL": "false",
            "EVENT_NAME": "push",
            "REF_TYPE": "branch",
            "BASE": VALID_BASE,
        }

        def fetch_fails(command, **kwargs):
            return subprocess.CompletedProcess(command, 1)

        with patch("select_checks.subprocess.run", fetch_fails):
            self.assertEqual(sc.resolve_from_env(env), sc.all_checks())

        def diff_fails(command, **kwargs):
            rc = 0 if command[:2] == ["git", "cat-file"] else 128
            return subprocess.CompletedProcess(command, rc, stdout=b"", stderr=b"bad")

        with patch("select_checks.subprocess.run", diff_fails):
            self.assertEqual(sc.resolve_from_env(env), sc.all_checks())

        with patch("select_checks.subprocess.run", side_effect=OSError("no git")):
            self.assertEqual(sc.resolve_from_env(env), sc.all_checks())

    def test_non_utf8_filename_does_not_crash(self):
        def fake_run(payload):
            def _run(command, **kwargs):
                if command[:2] == ["git", "cat-file"]:
                    return subprocess.CompletedProcess(command, 0)
                return subprocess.CompletedProcess(
                    command, 0, stdout=payload, stderr=b""
                )

            return _run

        with patch("select_checks.subprocess.run", fake_run(b"misc/\xff.bin\x00")):
            paths = sc.changed_paths(VALID_BASE)
            self.assertEqual(len(paths), 1)
            self.assertEqual(sc.select_checks(paths), sc.all_checks())

        with patch("select_checks.subprocess.run", fake_run(b"docs/\xff.bin\x00")):
            paths = sc.changed_paths(VALID_BASE)
            self.assertEqual(len(paths), 1)
            self.assertEqual(sc.select_checks(paths), expected("full"))

    def test_main_writes_lowercase_github_output(self):
        with tempfile.TemporaryDirectory() as folder:
            output_file = Path(folder) / "github_output"
            env = {
                "FORCE_FULL": "false",
                "EVENT_NAME": "pull_request",
                "REF_TYPE": "branch",
                "BASE": VALID_BASE,
                "GITHUB_OUTPUT": str(output_file),
            }
            stdout = StringIO()
            with (
                redirect_stdout(stdout),
                patch.object(
                    sc,
                    "changed_paths",
                    return_value=["crates/dashnzb-core/src/config/mod.rs"],
                ),
            ):
                self.assertEqual(sc.main(env), 0)

            expected_lines = [
                "full=true",
                "rust=true",
                "simd=true",
                "simd_cross_os=true",
                "recovery_probe=true",
                "anneal=false",
                "webui=false",
                "webui_embed=false",
                "workflows=false",
                "docker=false",
            ]
            self.assertEqual(output_file.read_text(encoding="utf-8").splitlines(), expected_lines)
            self.assertEqual(stdout.getvalue().splitlines(), expected_lines)

    def test_real_git_repo_renames_and_quoted_filenames(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder)

            def git(*args):
                return subprocess.run(
                    ["git", *args],
                    cwd=repo,
                    check=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                ).stdout.strip()

            git("init", "-q")
            git("config", "user.name", "Test")
            git("config", "user.email", "test@example.com")

            simd_file = repo / "crates/dashnzb-core/src/simd.rs"
            simd_file.parent.mkdir(parents=True)
            simd_file.write_text("pub fn probe() {}\n", encoding="utf-8")
            git("add", ".")
            git("commit", "-q", "-m", "initial")
            base = git("rev-parse", "HEAD")

            # Rename a SIMD file into README.md; --no-renames must still see the old path.
            git("mv", "crates/dashnzb-core/src/simd.rs", "README.md")
            git("commit", "-q", "-m", "rename simd to readme")
            env = {
                "FORCE_FULL": "false",
                "EVENT_NAME": "push",
                "REF_TYPE": "branch",
                "BASE": base,
            }
            self.assertEqual(
                sc.resolve_from_env(env, cwd=repo),
                expected("full", "rust", "simd", "simd_cross_os", "recovery_probe"),
            )

            # File with spaces and quotes under tools/webui must parse cleanly via -z.
            base2 = git("rev-parse", "HEAD")
            tricky = repo / 'tools/webui/space "quote".js'
            tricky.parent.mkdir(parents=True)
            tricky.write_text("export {};\n", encoding="utf-8")
            git("add", ".")
            git("commit", "-q", "-m", "tricky webui file")
            self.assertEqual(
                sc.resolve_from_env(env | {"BASE": base2}, cwd=repo),
                expected("full", "webui"),
            )

    def test_changes_workflow_declares_all_outputs(self):
        text = (ROOT / ".github/workflows/changes.yml").read_text(encoding="utf-8")
        expected_group = (
            "group: ${{ github.workflow }}-${{ github.event_name }}-"
            "${{ !inputs.force_full && (github.event_name == 'pull_request' || "
            "(github.event_name == 'push' && github.ref_type == 'branch')) "
            "&& github.ref || github.run_id }}"
        )
        self.assertIn(expected_group, text)
        self.assertIn("value: ${{ jobs.changes.outputs.group }}", text)
        for flag in sc.FLAGS:
            with self.subTest(flag=flag):
                self.assertIn(f"value: ${{{{ jobs.changes.outputs.{flag} }}}}", text)
                self.assertIn(f"{flag}: ${{{{ steps.scope.outputs.{flag} }}}}", text)

    def test_ci_workflow_isolates_concurrency_groups_and_checks(self):
        jobs = _workflow_job_blocks(ROOT / ".github/workflows/ci.yml")

        self.assertNotIn("static-checks", jobs)
        groups = {
            name: group
            for name, body in jobs.items()
            if (group := _job_concurrency_group(body)) is not None
        }
        for name, group in groups.items():
            self.assertNotIn(
                "-static-checks",
                group,
                f"job {name!r} must not use legacy -static-checks concurrency group",
            )

        isolated_jobs = (
            "webui",
            "webui-embed",
            "workflow-lint",
            "docker-check",
            "windows-check",
        )
        missing = [job for job in isolated_jobs if job not in jobs]
        self.assertEqual(missing, [], f"missing isolated CI jobs: {missing}")

        isolated_groups = {}
        for job_name in isolated_jobs:
            with self.subTest(job=job_name):
                group = groups.get(job_name)
                self.assertIsNotNone(group, f"{job_name} missing concurrency group")
                self.assertRegex(
                    group,
                    rf"^\$\{{\{{\s*needs\.changes\.outputs\.group\s*\}}\}}-{re.escape(job_name)}$",
                )
                isolated_groups[job_name] = group
        self.assertEqual(len(set(isolated_groups.values())), len(isolated_jobs))

        webui_runs = _job_run_commands(jobs["webui"])
        self.assertFalse(
            any("cargo test" in cmd for cmd in webui_runs),
            "webui job should stay isolated from webui-embed cargo tests",
        )

        embed_runs = [
            " ".join(re.sub(r"\\\n", " ", cmd).split())
            for cmd in _job_run_commands(jobs["webui-embed"])
        ]
        self.assertTrue(
            any(
                re.search(
                    r"(?:^|\s)cargo test --locked -p dashnzb-api --lib -- ui:: ui_ _ui(?:\s|$)",
                    cmd,
                )
                for cmd in embed_runs
            ),
            f"webui-embed must run ui::, ui_, and _ui tests; got {embed_runs!r}",
        )

        lint_lines = [
            re.sub(r"\s+#.*$", "", line).strip()
            for cmd in _job_run_commands(jobs["workflow-lint"])
            for line in cmd.splitlines()
        ]
        lint_lines = [line for line in lint_lines if line and not line.startswith("#")]
        self.assertTrue(
            any(
                line == "actionlint"
                or re.fullmatch(
                    r"go run github\.com/rhysd/actionlint/cmd/actionlint@v\d+\.\d+\.\d+",
                    line,
                )
                for line in lint_lines
            ),
            f"workflow-lint must let actionlint discover all workflows; got {lint_lines!r}",
        )
        self.assertFalse(
            any(re.search(r"\bactionlint\b.*\.ya?ml\b", line) for line in lint_lines),
            f"workflow-lint must not restrict workflow extensions; got {lint_lines!r}",
        )


if __name__ == "__main__":
    unittest.main()
