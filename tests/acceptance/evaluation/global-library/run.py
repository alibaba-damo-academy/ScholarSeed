"""Replay the frozen global library scenario against a prepared QA checkout."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
DESKTOP = ROOT / "apps/desktop"
BASELINE = Path(__file__).with_name("baseline.md")


def read(directory, name):
    path = directory / name
    return json.loads(path.read_text()) if path.is_file() else {}


def save(directory, name, value):
    (directory / name).write_text(json.dumps(value, indent=2) + "\n")


def digest(stream):
    return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_candidate(archive, expected):
    with archive.open("rb") as stream:
        if digest(stream) != expected:
            raise ValueError("Candidate archive hash mismatch")
    installed = DESKTOP / "out"
    manifest = {}
    with tarfile.open(archive) as bundle:
        for member in bundle:
            if not member.isfile() or Path(member.name).name.startswith("._"):
                continue
            name = Path(member.name)
            if name.parts[0] != "out" or ".." in name.parts or member.name in manifest:
                raise ValueError(f"Unexpected archive member: {name}")
            with bundle.extractfile(member) as source, (DESKTOP / name).open("rb") as target:
                checksum = digest(source)
                if digest(target) != checksum:
                    raise ValueError(f"Candidate file differs: {name}")
                manifest[member.name] = checksum
    files = {str(path.relative_to(DESKTOP)) for path in installed.rglob("*") if path.is_file()}
    if not files or files != set(manifest):
        raise ValueError("Candidate inventory differs")
    return manifest


def classify(directory):
    start = read(directory, "start.json")
    receipt = read(directory, "receipt.json")
    terminal = read(directory, "terminal.json")
    if terminal.get("selected") and terminal["selected"] != "activity-literature":
        return "FAIL"
    if receipt and (receipt.get("scope"), receipt.get("view"), receipt.get("status")) != (
        "global",
        "literature",
        "completed",
    ):
        return "FAIL"
    if not all((directory / name).is_file() for name in ("before.png", "after.png", "after.txt")):
        return "INSUFFICIENT"
    if start.get("selected") != "home" or not receipt or not terminal.get("selected"):
        return "INSUFFICIENT"
    if any(type(terminal.get(key)) is not bool for key in ("empty", "importVisible")):
        return "INSUFFICIENT"
    return "PASS" if terminal["empty"] and terminal["importVisible"] else "FAIL"


def execute(args, out):
    manifest = verify_candidate(args.archive, args.sha256)
    save(
        out,
        "identity.json",
        {
            "baselineSha256": hashlib.sha256(BASELINE.read_bytes()).hexdigest(),
            "assetCommit": subprocess.check_output(
                ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
            ).strip(),
            "sourceCommit": args.source,
            "archiveSha256": args.sha256,
            "files": len(manifest),
        },
    )
    command = ["node", "node_modules/@playwright/test/cli.js", "test"]
    env = dict(
        os.environ,
        SCHOLARSEED_EVALUATION_OUTPUT=str(out),
        SCHOLARSEED_EVALUATION_CONTROLS="1" if args.controls else "0",
    )
    # Each command launches its own fresh Electron home.
    for label, options in (
        ("automated", ["--project", "webmcp", "--grep", "WebMCP opens the literature view$"]),
        ("targeted", ["--config", "e2e/evaluation.config.ts"]),
    ):
        with (out / f"{label}.log").open("w") as log:
            subprocess.run(
                command + options,
                cwd=DESKTOP,
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
                check=True,
            )
    instance = read(out, "instance.json")
    if instance.get("scriptSha256") != manifest["out/renderer/" + instance["relativeScript"]]:
        raise ValueError("Active renderer differs from the verified candidate")
    results = {"candidate": classify(out)}
    if args.controls:
        for case in ("wrong-page", "missing-terminal"):
            case_dir = out / case
            case_dir.mkdir(exist_ok=True)
            for name in ("start.json", "before.png", "receipt.json"):
                shutil.copyfile(out / name, case_dir / name)
            results[case] = classify(case_dir)
            save(case_dir, "verdict.json", {"control": case, "result": results[case]})
    save(out, "checks.json", results)
    # A fresh Judge sees only this evidence packet. It has no need to scan a checkout.
    packet = {
        key: read(out, key)
        for key in (
            "identity.json",
            "instance.json",
            "start.json",
            "choice.json",
            "receipt.json",
            "terminal.json",
        )
    }
    prompt = (
        "Independently judge LIT-GLOBAL-OPEN-01. Check the original screenshots and "
        "observations for Project Center start, completed global library navigation, and "
        "selected Literature Center with empty collection and import button. Return JSON "
        "with verdict PASS, FAIL or INSUFFICIENT and reasons. Use no tools.\n" + json.dumps(packet)
    )
    (out / "judge-input.txt").write_text(prompt)
    with tempfile.TemporaryDirectory() as cwd, (out / "judge.log").open("w") as log:
        subprocess.run(
            [
                "codex",
                "exec",
                "--ephemeral",
                "--ignore-user-config",
                "--disable",
                "plugins",
                "--disable",
                "apps",
                "--skip-git-repo-check",
                "-s",
                "read-only",
                "-i",
                str(out / "before.png"),
                "-i",
                str(out / "after.png"),
                "-o",
                str(out / "judge.json"),
                "-",
            ],
            cwd=cwd,
            input=prompt,
            text=True,
            stdout=log,
            stderr=subprocess.STDOUT,
            check=True,
        )
    judge = read(out, "judge.json")
    if judge.get("verdict") != "PASS" or results["candidate"] != "PASS":
        raise ValueError("Candidate criteria did not pass")
    if args.controls and (results["wrong-page"], results["missing-terminal"]) != (
        "FAIL",
        "INSUFFICIENT",
    ):
        raise ValueError("Control classifications differ from the baseline")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--source", required=True)
    parser.add_argument("--controls", action="store_true")
    args = parser.parse_args()
    parent = ROOT / "tmp/evaluation/global-library"
    parent.mkdir(parents=True, exist_ok=True)
    out = Path(tempfile.mkdtemp(prefix="qa-", dir=parent))
    print(out, flush=True)
    try:
        execute(args, out)
    except Exception as exc:
        save(out, "runner-error.json", {"error": str(exc), "observation": classify(out)})
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
