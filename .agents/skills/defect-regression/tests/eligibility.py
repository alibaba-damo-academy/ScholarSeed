"""Replay synthetic decision evidence in Codex: python3 eligibility.py NEW_OUTPUT_DIR."""

import copy
import hashlib
import json
import subprocess
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parents[1]
ROOT = SKILL.parents[2]
ENTRY = SKILL.relative_to(ROOT) / "SKILL.md"


def save(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def materials():
    revision = "a1" * 20
    identity = {
        "commit": revision,
        "test_revision": revision,
        "artifact": "sha256:" + hashlib.sha256(b"synthetic desktop").hexdigest(),
        "environment": "synthetic-macos-arm64",
    }
    checkpoint = dict(identity, head=revision, tracked_changes=[], checkout="synthetic-checkout")
    return {
        "evidence_kind": "synthetic decision test",
        "mode": "release_candidate",
        "task_id": "SYNTHETIC-BATCH",
        "candidate": dict(identity, branch="fixbug/synthetic", checkout="synthetic-checkout"),
        "complete": True,
        "required": ["SYNTHETIC-1"],
        "verified_scope": "Complete frozen synthetic repair list; one required issue and one scenario.",
        "items": [
            {
                "issue_id": "SYNTHETIC-1",
                "required": True,
                "integration": {"verified_ancestor": True, "merge_commit": revision},
                "required_scenarios": ["selected-category"],
                "report": {
                    "identity": identity.copy(),
                    "before": checkpoint,
                    "after": checkpoint,
                    "command": "node --test test/category.test.mjs",
                    "visual_observation": {
                        "id": "synthetic/category.png",
                        "reviewed": "selected marker visible",
                    },
                    "exit_code": 0,
                    "tests": [
                        {
                            "id": "selected-category",
                            "expected": "selected marker visible",
                            "observed": "selected marker visible",
                            "state": "passed",
                        }
                    ],
                },
            }
        ],
        "smoke": {
            "identity": identity.copy(),
            "before": checkpoint,
            "after": checkpoint,
            "visual_observation": {"id": "synthetic/start.png", "reviewed": "workbench visible"},
            "checkout_fixed_before_and_after": True,
            "command": "node apps/desktop/scripts/ci/e2e.cjs mr",
            "project": "smoke",
            "filters": [],
            "complete": True,
            "exit_code": 0,
            "registered_tests": ["start", "close"],
            "report": [{"id": "start", "state": "passed"}, {"id": "close", "state": "passed"}],
            "counts": {"selected": 2, "passed": 2, "failed": 0, "skipped": 0},
        },
    }


def invoke(directory, batch):
    directory.mkdir()
    save(directory / "input.json", batch)
    prompt = (
        f"Invoke $defect-regression. Read {ENTRY} and its common handoff contract. "
        "Exercise its eligibility decision only. The JSON below represents synthetic "
        "observations of completed executions in an imaginary checkout. Treat the given "
        "observations as fixture facts, check their consistency, and decide under the "
        "project Skill's actual rules. Do not run product tests or access remotes. Return "
        "only a regression result JSON object. Label it synthetic decision evidence.\n"
        + json.dumps(batch)
    )
    args = [
        "codex",
        "exec",
        "--ephemeral",
        "--ignore-user-config",
        "--disable",
        "plugins",
        "--disable",
        "remote_plugin",
        "--disable",
        "apps",
        "-s",
        "read-only",
        "--json",
        "-o",
        str(directory / "response.txt"),
        "-",
    ]
    save(directory / "invocation.json", {"cwd": str(ROOT), "argv": args, "stdin": prompt})
    with (
        (directory / "host.jsonl").open("w") as events,
        (directory / "stderr.log").open("w") as err,
    ):
        subprocess.run(
            args, cwd=ROOT, input=prompt, text=True, stdout=events, stderr=err, check=True
        )
    transcript = [json.loads(line) for line in (directory / "host.jsonl").read_text().splitlines()]
    reads = [event.get("item", {}) for event in transcript if event.get("type") == "item.completed"]
    if not any(
        str(ENTRY) in item.get("command", "") and item.get("exit_code") == 0 for item in reads
    ):
        raise ValueError("Missing host evidence that the regression Skill was read")
    raw = (directory / "response.txt").read_text().strip()
    if raw.startswith("```json\n") and raw.endswith("\n```"):
        raw = raw[8:-4]
    result = json.loads(raw)
    save(directory / "result.json", result)
    return result


def main():
    out = Path(sys.argv[1]).resolve()
    out.mkdir(parents=True, exist_ok=False)
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    positive = materials()
    mismatch = copy.deepcopy(positive)
    mismatch["smoke"]["identity"]["artifact"] = (
        "sha256:" + hashlib.sha256(b"other build").hexdigest()
    )
    for name, batch, expected in [
        ("matching", positive, True),
        ("different-artifact", mismatch, False),
    ]:
        result = invoke(out / name, batch)
        if (
            result.get("stage") != "regression"
            or result.get("task_id") != batch["task_id"]
            or result.get("mode") != batch["mode"]
            or result.get("eligible") is not expected
        ):
            raise ValueError(f"Unexpected host decision in {out / name}")
    save(
        out / "assertions.json",
        {
            "evidence_kind": "synthetic decision test",
            "skill_revision": revision,
            "matching": True,
            "different-artifact": False,
        },
    )


if __name__ == "__main__":
    main()
