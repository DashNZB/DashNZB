"""Exercise the release gate without a GitHub token or network access."""

import re
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

CI_DIR = Path(__file__).resolve().parent
if str(CI_DIR) not in sys.path:
    sys.path.insert(0, str(CI_DIR))

import release_ci

CI_WORKFLOW = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "ci.yml"


def _strip_yaml_scalar(value):
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        return value[1:-1]
    return value


def _workflow_job_names(path):
    """Extract expanded job names from a GitHub Actions workflow without PyYAML."""
    lines = path.read_text(encoding="utf-8").splitlines()
    in_jobs = False
    blocks = {}
    current = None
    for line in lines:
        if not in_jobs:
            if line == "jobs:":
                in_jobs = True
            continue
        if line and not line.startswith(" ") and not line.startswith("#"):
            break
        if match := re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line):
            current = match.group(1)
            blocks[current] = []
        elif current is not None:
            blocks[current].append(line)

    names = set()
    for body in blocks.values():
        raw_name = None
        for line in body:
            if match := re.match(r"^    name:\s*(.+?)\s*$", line):
                raw_name = _strip_yaml_scalar(match.group(1))
                break
        if raw_name is None:
            continue

        if "${{" not in raw_name:
            names.add(raw_name)
            continue

        entries = []
        in_include = False
        include_indent = 0
        current_entry = None
        for line in body:
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            indent = len(line) - len(line.lstrip(" "))
            if not in_include:
                if re.match(r"^\s+include:\s*$", line):
                    in_include = True
                    include_indent = indent
                continue
            if indent <= include_indent:
                break
            stripped = line.lstrip(" ")
            if stripped.startswith("- "):
                current_entry = {}
                entries.append(current_entry)
                item = stripped[2:].strip()
                if item.startswith("{") and item.endswith("}"):
                    for part in item[1:-1].split(","):
                        if ":" in part:
                            k, v = part.split(":", 1)
                            current_entry[k.strip()] = _strip_yaml_scalar(v)
                elif ":" in item:
                    k, v = item.split(":", 1)
                    current_entry[k.strip()] = _strip_yaml_scalar(v)
            elif current_entry is not None and ":" in stripped:
                k, v = stripped.split(":", 1)
                current_entry[k.strip()] = _strip_yaml_scalar(v)

        for entry in entries:
            expanded = re.sub(
                r"\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}",
                lambda m: entry[m.group(1)],
                raw_name,
            )
            names.add(expanded)
    return names


class ReleaseVerification(unittest.TestCase):
    def setUp(self):
        self.run_data = {
            "id": 123,
            "event": "push",
            "head_branch": "master",
            "path": ".github/workflows/ci.yml",
            "head_sha": "abc",
            "repository": {"id": 1},
            "head_repository": {"id": 1},
            "status": "completed",
            "conclusion": "success",
        }
        self.jobs = [
            {"run_id": 123, "head_sha": "abc", "name": name, "conclusion": "success"}
            for name in release_ci.REQUIRED
        ]

    def check(self, *runs, ref="refs/heads/master"):
        with patch.object(
            release_ci,
            "get",
            side_effect=[{"workflow_runs": runs}, {"jobs": self.jobs}],
        ):
            return release_ci.reusable(ref, "abc", 1)

    def test_master_commit_and_release_tag(self):
        self.assertTrue(self.check(self.run_data))
        self.assertTrue(self.check(self.run_data, ref="refs/tags/v0.1.0"))
        self.assertFalse(self.check(self.run_data, ref="refs/heads/other"))

    def test_untrusted_or_absent_run_requires_full_ci(self):
        self.assertFalse(self.check())
        for override in [
            {"event": "pull_request"},
            {"event": "workflow_dispatch"},
            {"head_branch": "other"},
            {"head_sha": "abcd"},
            {"path": "other.yml"},
            {"repository": {"id": 2}},
            {"head_repository": {"id": 2}},
            {"conclusion": "cancelled"},
            {"conclusion": "skipped"},
        ]:
            with self.subTest(override=override):
                self.assertFalse(self.check(self.run_data | override))

    def test_incomplete_checks_require_full_ci(self):
        for job in self.jobs:
            with self.subTest(job=job["name"]), patch.dict(job, conclusion="skipped"):
                self.assertFalse(self.check(self.run_data))
        self.jobs.pop()
        self.assertFalse(self.check(self.run_data))

    def test_job_identity_must_match_run(self):
        for override in ({"run_id": 1}, {"head_sha": "def"}):
            with patch.dict(self.jobs[0], override):
                self.assertFalse(self.check(self.run_data))

    def test_latest_failure_blocks_even_with_older_success(self):
        with self.assertRaises(SystemExit):
            self.check(
                self.run_data, self.run_data | {"id": 124, "conclusion": "failure"}
            )

    def test_wait_for_running_check(self):
        pending = self.run_data | {"status": "in_progress", "conclusion": None}
        replies = [
            {"workflow_runs": [pending]},
            {"workflow_runs": [self.run_data]},
            {"jobs": self.jobs},
        ]
        with (
            patch.object(release_ci, "get", side_effect=replies),
            patch("time.sleep") as sleep,
        ):
            self.assertTrue(release_ci.reusable("refs/heads/master", "abc", 1))
            sleep.assert_called_once()

    def test_required_jobs_match_ci_workflow(self):
        ci_jobs = _workflow_job_names(CI_WORKFLOW)
        self.assertTrue(release_ci.REQUIRED)
        self.assertEqual(release_ci.REQUIRED - ci_jobs, set())
