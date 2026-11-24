"""Project resource import criteria."""

import json
import shutil

STAGES = (("targeted", ["--config", "e2e/evaluation.config.ts", "resource-copy.targeted.ts"]),)
CONTROLS = {"wrong-content": "FAIL", "missing-version": "INSUFFICIENT"}
JUDGE_CRITERIA = """Judge a single conflict-free project resource COPY from the supplied evidence.
Require an absent initial target, succeeded copy job in the intended project, visible exact target,
and equal SHA-256 for source, copied resource and the sole readable initial v1 of that file.
An observed contradiction is FAIL. Missing required evidence is INSUFFICIENT. Otherwise PASS.
Return JSON with verdict and reasons. Use no tools.\n"""


def classify(directory, read):
    if read(directory, "renderer.json").get("errors"):
        return "FAIL"
    total = read(directory, "versions.json").get("total")
    if type(total) is int and total != 1:
        return "FAIL"
    start = read(directory, "start.json")
    job = read(directory, "receipt.json")
    end = read(directory, "terminal.json")
    expected = start.get("sourceSha256")
    if not expected or not start.get("project") or not start.get("path"):
        return "INSUFFICIENT"
    version = end.get("version", {})
    pairs = (
        (start.get("absent"), True),
        (job.get("status"), "completed"),
        (job.get("mode"), "copy"),
        (job.get("source_names"), [start["path"].rsplit("/", 1)[-1]]),
        (job.get("source_summary", {}).get("total"), 1),
        (job.get("source_summary", {}).get("succeeded"), 1),
        (job.get("project_id"), start["project"]),
        (end.get("visiblePath"), start["path"]),
        (end.get("copySha256"), expected),
        (version.get("sha256"), expected),
        (version.get("sequence"), 1),
        (version.get("total"), 1),
        (version.get("file_id"), end.get("fileId")),
    )
    if any(
        actual is not None and target is not None and actual != target for actual, target in pairs
    ):
        return "FAIL"
    complete = all(actual is not None and target is not None for actual, target in pairs)
    images = all((directory / name).is_file() for name in ("before.png", "after.png"))
    return "PASS" if complete and images and version.get("id") and job.get("id") else "INSUFFICIENT"


def prepare_control(out, case_dir):
    for name in (
        "identity.json",
        "instance.json",
        "start.json",
        "receipt.json",
        "before.png",
        "after.png",
    ):
        shutil.copyfile(out / name, case_dir / name)
    terminal = json.loads((out / "terminal.json").read_text())
    if case_dir.name == "missing-version":
        terminal.pop("version")
    else:
        terminal["copySha256"] = json.loads((out / "control-fixture.json").read_text())["sha256"]
    (case_dir / "terminal.json").write_text(json.dumps(terminal))
