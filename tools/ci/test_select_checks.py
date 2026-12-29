"""Offline tests for path-based CI check selection."""

import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

import select_checks as sc

ROOT = Path(__file__).resolve().parents[2]
VALID_BASE = "a" * 40


def expected(*enabled):
    active = set(enabled)
    unknown = active - set(sc.FLAGS)
    assert not unknown, f"Unknown flags: {unknown}"
    return {flag: flag in active for flag in sc.FLAGS}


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

    def test_nested_doc_names_and_misc_files(self):
        for path in (
            "docs/README.md",
            "docs/BENCHMARKS.md",
            "Dockerfile",
            ".gitignore",
            "tools/ci/test_docs.py",
            "tools/ci/release_ci.py",
        ):
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    self.assertEqual(
                        sc.select_checks([path], event_name=event), expected("full")
                    )

        self.assertEqual(
            sc.select_checks(["crates/dashnzb-core/README.md"], event_name="push"),
            expected("full", "rust", "simd"),
        )
        self.assertEqual(
            sc.select_checks(
                ["crates/dashnzb-core/README.md"], event_name="pull_request"
            ),
            expected("full", "rust", "simd", "simd_cross_os"),
        )

    def test_rust_only_crates_do_not_trigger_simd(self):
        for path in (
            "crates/dashnzb-cli/src/main.rs",
            "crates/dashnzb-host/src/lib.rs",
            "crates/dashnzb-api/src/auth.rs",
            "crates/dashnzb-ffi/Cargo.toml",
        ):
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    self.assertEqual(
                        sc.select_checks([path], event_name=event),
                        expected("full", "rust"),
                    )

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
                    expected("full", "rust", "simd"),
                )
                self.assertEqual(
                    sc.select_checks([path], event_name="pull_request"),
                    expected("full", "rust", "simd", "simd_cross_os"),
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
            "crates/dashnzb-core/build.rs",
            "crates/dashnzb-core/Cargo.toml",
            "crates/dashnzb-nntp/src/lib.rs",
            "crates/dashnzb-engine/Cargo.toml",
            "crates/dashnzb-engine/src/postproc/mod.rs",
            "crates/dashnzb-engine/src/engine/download/mod.rs",
            "Cargo.toml",
            "Cargo.lock",
            ".cargo/config.toml",
        )
        for path in crate_sensitive:
            with self.subTest(path=path):
                self.assertEqual(
                    sc.select_checks([path], event_name="push"),
                    expected("full", "rust", "simd", "simd_cross_os"),
                )

        for path in (".github/workflows/simd.yml", "tools/ci/simd_tiers.py"):
            with self.subTest(path=path):
                self.assertEqual(
                    sc.select_checks([path], event_name="push"),
                    expected("full", "simd", "simd_cross_os"),
                )

    def test_pull_request_keeps_simd_cross_os_false_when_simd_is_false(self):
        cases = (
            (["README.md"], expected()),
            (["tools/webui/test_webui_i18n.cjs"], expected("full", "webui")),
            (["crates/dashnzb-api/ui/app.js"], expected("full", "rust", "webui")),
            (["crates/dashnzb-api/src/ui.rs"], expected("full", "rust", "webui")),
            (["crates/dashnzb-cli/src/main.rs"], expected("full", "rust")),
            (["tools/anneal/verify.sh"], expected("full", "anneal")),
            ([".github/workflows/network-bench.yml"], expected("full")),
            (
                [".github/workflows/ci.yml"],
                expected("full", "rust", "anneal", "webui"),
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
            expected("full", "rust", "simd", "simd_cross_os", "anneal"),
        )
        self.assertEqual(
            sc.select_checks(
                ["crates/dashnzb-engine/src/engine/download/tail_hedges.rs"],
                event_name="push",
            ),
            expected("full", "rust", "simd", "simd_cross_os"),
        )
        self.assertEqual(
            sc.select_checks(["tools/anneal/verify.sh"], event_name="push"),
            expected("full", "anneal"),
        )

    def test_webui_selection_and_boundaries(self):
        self.assertEqual(
            sc.select_checks(["crates/dashnzb-api/ui/index.html"], event_name="push"),
            expected("full", "rust", "webui"),
        )
        self.assertEqual(
            sc.select_checks(["crates/dashnzb-api/src/ui.rs"], event_name="push"),
            expected("full", "rust", "webui"),
        )
        self.assertEqual(
            sc.select_checks(
                ["crates/dashnzb-api/src/ui_helpers.rs"], event_name="push"
            ),
            expected("full", "rust"),
        )
        self.assertEqual(
            sc.select_checks(
                ["tools/webui/test_webui_responsive.cjs"], event_name="push"
            ),
            expected("full", "webui"),
        )

    def test_workflow_and_meta_self_files(self):
        self.assertEqual(
            sc.select_checks([".github/workflows/ci.yml"], event_name="push"),
            expected("full", "rust", "anneal", "webui"),
        )
        self.assertEqual(
            sc.select_checks(
                [".github/workflows/network-bench.yml"], event_name="push"
            ),
            expected("full"),
        )
        for path in (".github/workflows/changes.yml", "tools/ci/select_checks.py"):
            for event in ("push", "pull_request"):
                with self.subTest(path=path, event=event):
                    self.assertEqual(
                        sc.select_checks([path], event_name=event), sc.all_checks()
                    )

    def test_prefix_and_glob_boundaries(self):
        cases = (
            ("crates-extra/lib.rs", expected("full")),
            ("crates/dashnzb-core-extra/src/lib.rs", expected("full", "rust")),
            (".cargo-extra/config.toml", expected("full")),
            ("docs/Cargo.toml", expected("full")),
            ("docs/Cargo.lock", expected("full")),
            ("tools/anneal_extra/run.sh", expected("full")),
            ("tools/webui_extra/app.js", expected("full")),
            (
                "crates/dashnzb-core/src/other/simd.rs",
                expected("full", "rust", "simd"),
            ),
            (
                "crates/dashnzb-engine/src/postproc_extra.rs",
                expected("full", "rust", "simd"),
            ),
            (
                "crates/dashnzb-engine/src/engine/download_extra.rs",
                expected("full", "rust", "simd"),
            ),
        )
        for path, want in cases:
            with self.subTest(path=path):
                self.assertEqual(sc.select_checks([path], event_name="push"), want)

    def test_union_of_multiple_paths_and_simd_invariant(self):
        got = sc.select_checks(
            [
                "README.md",
                "tools/webui/test_webui_i18n.cjs",
                "tools/anneal/verify.sh",
            ],
            event_name="push",
        )
        self.assertEqual(got, expected("full", "webui", "anneal"))

        for event in ("push", "pull_request"):
            for path in (
                "README.md",
                "docs/BENCHMARKS.md",
                "crates/dashnzb-cli/src/main.rs",
                "crates/dashnzb-core/src/config/mod.rs",
                "crates/dashnzb-core/src/simd.rs",
                "tools/webui/a.cjs",
                "tools/ci/simd_tiers.py",
                ".github/workflows/changes.yml",
            ):
                result = sc.select_checks([path], event_name=event)
                if result["simd_cross_os"]:
                    self.assertTrue(result["simd"], (event, path))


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
                    stdout=b"README.md\x00tools/webui/a b.cjs\x00weird\nname.txt\x00",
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
        def fake_run(command, **kwargs):
            if command[:2] == ["git", "cat-file"]:
                return subprocess.CompletedProcess(command, 0)
            return subprocess.CompletedProcess(
                command, 0, stdout=b"misc/\xff.bin\x00", stderr=b""
            )

        with patch("select_checks.subprocess.run", fake_run):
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
                "anneal=false",
                "webui=false",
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
                expected("full", "rust", "simd", "simd_cross_os"),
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


if __name__ == "__main__":
    unittest.main()
