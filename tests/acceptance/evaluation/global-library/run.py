"""Replay the frozen global library scenario against the selected candidate from the current workspace."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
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


def verify_candidate(archive, expected, remote=False):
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
            with bundle.extractfile(member) as source:
                checksum = digest(source)
                if not remote:
                    with (DESKTOP / name).open("rb") as target:
                        if digest(target) != checksum:
                            raise ValueError(f"Candidate file differs: {name}")
                manifest[member.name] = checksum
    if remote and manifest:
        return manifest
    files = {
        path.relative_to(DESKTOP).as_posix() for path in installed.rglob("*") if path.is_file()
    }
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


def verify_startup(snapshot, workspace):
    directory = "apps/desktop/scripts/dev/"
    fixed = {
        "scripts/dev/desktop.cjs",
        "scripts/shared/desktop.cjs",
        "scripts/shared/execution.cjs",
        "apps/desktop/package.json",
    }
    expected = fixed | {
        path.relative_to(workspace).as_posix()
        for path in (workspace / directory).rglob("*")
        if path.is_file() and "__tests__" not in path.parts
    }
    matched = {}
    for member in snapshot.infolist():
        if member.is_dir() or not member.filename.startswith("checkout/"):
            continue
        name = member.filename.removeprefix("checkout/")
        if name not in fixed and not (
            name.startswith(directory) and "__tests__" not in Path(name).parts
        ):
            continue
        if name not in expected or name in matched:
            raise ValueError(f"Unexpected candidate startup file: {name}")
        data = snapshot.read(member)
        if data != (workspace / name).read_bytes():
            raise ValueError(f"Workspace differs from candidate startup file: {name}")
        matched[name] = hashlib.sha256(data).hexdigest()
    if missing := expected - matched.keys():
        raise ValueError(f"Candidate missing startup files: {sorted(missing)}")
    return matched


def judge_evidence(evidence, output):
    packet = {
        key: read(evidence, key)
        for key in (
            "identity.json",
            "instance.json",
            "start.json",
            "choice.json",
            "receipt.json",
            "terminal.json",
        )
        if (evidence / key).is_file()
    }
    prompt = (
        "Independently judge LIT-GLOBAL-OPEN-01. Check the original screenshots and "
        "observations for Project Center start, completed global library navigation, and "
        "selected Literature Center with empty collection and import button. Return JSON "
        "with verdict PASS for proven criteria, FAIL for observed contradictions, or "
        "INSUFFICIENT for missing required evidence, and reasons. Use no tools.\n"
        + json.dumps(packet)
    )
    (output / "judge-input.txt").write_text(prompt)
    with tempfile.TemporaryDirectory() as cwd, (output / "judge.log").open("w") as log:
        attachments = []
        for name in ("before.png", "after.png"):
            if (evidence / name).is_file():
                shutil.copyfile(evidence / name, Path(cwd) / name)
                attachments.extend(["-i", name])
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
                *attachments,
                "-o",
                "decision.json",
                "-",
            ],
            cwd=cwd,
            env={
                k: v
                for k, v in os.environ.items()
                if k not in ("SCHOLARSEED_AUTOMATED_CDP", "SCHOLARSEED_TARGETED_CDP")
            },
            input=prompt,
            text=True,
            stdout=log,
            stderr=subprocess.STDOUT,
            check=True,
        )
        shutil.copyfile(Path(cwd) / "decision.json", output / "judge.json")
    return read(output, "judge.json").get("verdict")


def execute(args, out):
    bindings = {key: os.environ.get(f"SCHOLARSEED_{key}_CDP") for key in ("AUTOMATED", "TARGETED")}
    source_mode = bool(args.source_snapshot)
    if source_mode:
        if not args.remote or not bindings["TARGETED"]:
            raise ValueError("Source replay requires the active source renderer binding")
        bindings["AUTOMATED"] = bindings["TARGETED"]
        binding = json.loads(bindings["TARGETED"])
        if binding.get("snapshotSha256") != args.sha256 or not binding.get("targetId"):
            raise ValueError("Missing matching launch receipt or renderer identity")
    if args.remote and not all(bindings.values()):
        raise ValueError("Remote replay requires two lease-bound fresh candidate renderers")
    if args.device and args.remote:
        for payload in bindings.values():
            if json.loads(payload).get("device") != args.device:
                raise ValueError("Connection provider device differs from the requested device")
    if source_mode:
        with args.source_snapshot.open("rb") as stream:
            if digest(stream) != args.sha256:
                raise ValueError("Source snapshot digest mismatch")
        with zipfile.ZipFile(args.source_snapshot) as snapshot:
            startup = verify_startup(snapshot, ROOT)
            save(out, "startup-files.json", startup)
            files = [
                p
                for p in snapshot.namelist()
                if p.startswith("checkout/apps/desktop/src/") and not p.endswith("/")
            ]
            if not files:
                raise ValueError("Source snapshot has no Desktop sources")
            for name in files:
                if snapshot.read(name) != (ROOT / name.removeprefix("checkout/")).read_bytes():
                    raise ValueError(f"Workspace differs from source snapshot: {name}")
        manifest = {}
    else:
        manifest = verify_candidate(args.archive, args.sha256, args.remote)
    save(
        out,
        "identity.json",
        {
            "device": args.device or ("remote" if args.remote else "local"),
            "scope": args.scope,
            "baselineSha256": hashlib.sha256(BASELINE.read_bytes()).hexdigest(),
            "assetCommit": subprocess.check_output(
                ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
            ).strip(),
            "sourceCommit": args.source,
            "archiveSha256": args.sha256,
            "candidateKind": "source-snapshot" if source_mode else "archive",
            "files": len(files) if source_mode else len(manifest),
        },
    )
    command = ["node", "node_modules/@playwright/test/cli.js", "test"]
    env = dict(
        os.environ,
        SCHOLARSEED_EVALUATION_OUTPUT=str(out),
        SCHOLARSEED_DEVTOOLS="0",
        SCHOLARSEED_EVALUATION_CONTROLS="1" if args.controls else "0",
    )
    for key in bindings:
        env.pop(f"SCHOLARSEED_{key}_CDP", None)
    if source_mode:
        env["SCHOLARSEED_SOURCE_TARGET"] = binding["targetId"]
    elif args.remote:
        save(
            out,
            "renderer-manifest.json",
            {
                name: checksum
                for name, checksum in manifest.items()
                if name.startswith("out/renderer/") and name.endswith(".js")
            },
        )
        env["SCHOLARSEED_RENDERER_MANIFEST"] = str(out / "renderer-manifest.json")
    # Each stage owns a separate fresh renderer.
    stages = (
        ("automated", ["--project", "webmcp", "--grep", "WebMCP opens the literature view$"]),
        ("targeted", ["--config", "e2e/evaluation.config.ts"]),
    )
    for label, options in (reversed(stages) if source_mode else stages):
        with (out / f"{label}.log").open("w") as log:
            subprocess.run(
                command + options + ["--output", str(out / (label + "-artifacts"))],
                cwd=DESKTOP,
                env={
                    **env,
                    **(
                        {f"SCHOLARSEED_{label.upper()}_CDP": bindings[label.upper()]}
                        if args.remote
                        else {}
                    ),
                },
                stdout=log,
                stderr=subprocess.STDOUT,
                check=True,
            )
    instance = read(out, "instance.json")
    if (
        not source_mode
        and instance.get("scriptSha256") != manifest["out/renderer/" + instance["relativeScript"]]
    ):
        raise ValueError("Active renderer differs from the verified candidate")
    results = {"candidate": classify(out)}
    if args.controls:
        for case in ("wrong-page", "missing-terminal"):
            case_dir = out / case
            case_dir.mkdir(exist_ok=True)
            for name in (
                "identity.json",
                "instance.json",
                "choice.json",
                "start.json",
                "before.png",
                "receipt.json",
            ):
                shutil.copyfile(out / name, case_dir / name)
            results[case] = classify(case_dir)
            save(case_dir, "verdict.json", {"control": case, "result": results[case]})
    save(out, "checks.json", results)
    for case, expected in results.items():
        evidence = out if case == "candidate" else out / case
        if judge_evidence(evidence, evidence) != expected:
            raise ValueError(f"Independent Judge disagrees with deterministic checks: {case}")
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
    candidate = parser.add_mutually_exclusive_group(required=True)
    candidate.add_argument("--archive", type=Path)
    candidate.add_argument("--source-snapshot", type=Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--source", required=True)
    parser.add_argument("--remote", action="store_true")
    parser.add_argument("--controls", action="store_true")
    parser.add_argument(
        "--device", help="local or the device ID attested by the connection provider"
    )
    parser.add_argument("--scope", choices=("functional", "tool-acceptance"))
    args = parser.parse_args()
    if args.device == "local" and args.remote:
        parser.error("--device local conflicts with --remote")
    if args.controls and args.scope == "functional":
        parser.error("--controls conflicts with --scope functional")
    args.remote = args.remote or args.device not in (None, "local")
    args.scope = args.scope or ("tool-acceptance" if args.controls else "functional")
    args.controls = args.scope == "tool-acceptance"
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
