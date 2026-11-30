"""Deterministic acceptance for project creation and restart."""

import json
import shutil

STAGES = (("targeted", ["--config", "e2e/evaluation.config.ts", "project-reopen.targeted.ts"]),)
ACCESS_RECORDS = ("model-access-1.json", "model-access-2.json")
JUDGE_CRITERIA = None
CONTROLS = {"wrong-project": "FAIL", "missing-terminal": "INSUFFICIENT"}


def observe_calls(directory):
    """Count controller launches and Serve model bridge requests in the local run."""
    logs = list(directory.glob("targeted-artifacts/*/runtime/artifacts/desktop.log"))
    if len(logs) != 1:
        return
    lines = logs[0].read_text(errors="replace").splitlines()
    boundaries = []
    requests = set()
    for line in lines:
        if "Application startup complete" in line:
            boundaries.append("start")
        if "Application shutdown complete" in line:
            boundaries.append("stop")
        marker = "model_bridge.diagnostic session_id="
        if marker in line:
            _, _, payload = line.split(marker, 1)[1].partition(" ")
            requests.add(json.loads(payload)["request_id"])
    if boundaries != ["start", "stop", "start", "stop"]:
        return
    counts = {
        "driver": len(list(directory.rglob("driver-launch.json"))),
        "judge": len(list(directory.rglob("judge-launch.json"))),
        "product": len(requests),
        "boundaries": boundaries,
        "productScope": "Serve model bridge diagnostic request IDs in both application lifetimes",
        "controllerScope": "Driver and Judge process launch receipts in this evaluation",
    }
    (directory / "model-calls.json").write_text(json.dumps(counts, indent=2) + "\n")


def classify(directory, read):
    start = read(directory, "start.json")
    end = read(directory, "terminal.json")
    calls = read(directory, "model-calls.json")
    pairs = (
        (end.get("projectId"), start.get("projectId")),
        (end.get("profile"), start.get("profile")),
        (end.get("opened"), True),
        *((calls.get(role), 0) for role in ("driver", "product", "judge")),
    )
    missing = False
    for observed, expected in pairs:
        if expected is None or observed is None or type(observed) is not type(expected):
            missing = True
        elif observed != expected:
            return "FAIL"
    first, second = start.get("processId"), end.get("processId")
    if first and second and first == second:
        return "FAIL"
    if not all((start.get("projectId"), start.get("profile"), first, second)):
        missing = True
    for name in ACCESS_RECORDS:
        access = read(directory, name)
        count = access.get("selectableModels")
        if access.get("signedIn") is not False or type(count) is not int or count != 0:
            missing = True
    return "INSUFFICIENT" if missing or not (directory / "after.png").is_file() else "PASS"


def prepare_control(out, case_dir):
    shutil.copyfile(out / "start.json", case_dir / "start.json")
    for name in ("model-calls.json", *ACCESS_RECORDS):
        source = out / name
        if source.is_file():
            shutil.copyfile(source, case_dir / name)
    if case_dir.name == "wrong-project":
        shutil.copyfile(out / "after.png", case_dir / "after.png")
        terminal = json.loads((out / "terminal.json").read_text())
        terminal["projectId"] += "-mismatch"
        (case_dir / "terminal.json").write_text(json.dumps(terminal))
