"""Reuse only complete, successful master push CI for the exact release commit."""

import json
import os
import subprocess
import time

# A successful run may only have checked documentation. New or renamed checks
# must match ci.yml here before releases can reuse them.
# "Docker static checks" and "Workflow lint" only run when their files change.
# Releases build and start the image themselves, and the daily run repeats both.
REQUIRED = {
    "Rust fmt, clippy and architecture",
    "Rust unit and integration tests",
    "ARM64 Clippy",
    "Anneal tail hedge verification",
    "Linux musl check (x86_64-unknown-linux-musl)",
    "Linux musl check (aarch64-unknown-linux-musl)",
    "Windows workspace check",
    "WebUI tests",
}


def get(path):
    endpoint = f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/{path}"
    return json.loads(subprocess.check_output(["gh", "api", endpoint], timeout=45))


def reusable(ref, sha, repo_id):
    if ref != "refs/heads/master" and not ref.startswith("refs/tags/"):
        return False

    query = (
        f"workflows/ci.yml/runs?event=push&branch=master&head_sha={sha}&per_page=100"
    )
    while True:
        runs = get(query)["workflow_runs"]
        trusted = (
            run
            for run in runs
            if run["event"] == "push"
            and run["head_branch"] == "master"
            and run["head_sha"] == sha
            and run["path"] == ".github/workflows/ci.yml"
            and run["repository"]["id"] == repo_id
            and (run.get("head_repository") or {}).get("id") == repo_id
        )
        run = max(trusted, key=lambda r: r["id"], default=None)
        if not run:
            return False
        run_id = run["id"]
        if run["status"] == "completed":
            break
        print(f"Waiting for master CI run {run_id} ({run['status']})", flush=True)
        time.sleep(30)  # Bounded by the version-check job timeout.

    result = run["conclusion"]
    if result in ("cancelled", "skipped"):
        return False
    if result != "success":
        raise SystemExit(f"::error::Master CI run {run_id} ended with {result}")

    jobs = get(f"runs/{run_id}/jobs?filter=latest&per_page=100")["jobs"]
    passed = {
        job["name"]
        for job in jobs
        if job["run_id"] == run_id
        and job["head_sha"] == sha
        and job["conclusion"] == "success"
    }
    if missing := REQUIRED - passed:
        print(f"CI run {run_id} lacks passing checks: {sorted(missing)}")
        return False
    print(f"Reusing master CI run {run_id} for {sha}")
    return True


if __name__ == "__main__":
    reuse = reusable(
        os.environ["GITHUB_REF"],
        os.environ["GITHUB_SHA"],
        int(os.environ["GITHUB_REPOSITORY_ID"]),
    )
    if not reuse:
        print("Running full release verification")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(f"reuse={str(reuse).lower()}", file=output)
