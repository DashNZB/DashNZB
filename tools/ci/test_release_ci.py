"""Exercise the release gate without a GitHub token or network access."""

import unittest
from unittest.mock import patch

import release_ci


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
