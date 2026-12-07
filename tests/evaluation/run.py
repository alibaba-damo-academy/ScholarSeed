"""Run a registered evaluation scenario against the selected candidate from the current workspace."""

import argparse
import hashlib
import json
import os
import re
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
DESKTOP = ROOT / "apps/desktop"
SCENARIOS = ("global-library", "resource-copy", "project-reopen", "project-question", "pdf-switch")


PILOT_FIVE = ("global-library", "resource-copy", "project-reopen", "pdf-switch", "project-question")


def read(directory, name):
    path = directory / name
    return json.loads(path.read_text()) if path.is_file() else {}


def save(directory, name, value):
    (directory / name).write_text(json.dumps(value, indent=2) + "\n")


def digest(stream):
    return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_candidate(archive, expected, remote=False, desktop=DESKTOP):
    with archive.open("rb") as stream:
        if digest(stream) != expected:
            raise ValueError("Candidate archive hash mismatch")
    installed = desktop / "out"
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
                    with (desktop / name).open("rb") as target:
                        if digest(target) != checksum:
                            raise ValueError(f"Candidate file differs: {name}")
                manifest[member.name] = checksum
    if remote and manifest:
        return manifest
    files = {
        path.relative_to(desktop).as_posix() for path in installed.rglob("*") if path.is_file()
    }
    if not files or files != set(manifest):
        raise ValueError("Candidate inventory differs")
    return manifest


def snapshot_revision(snapshot, requested):
    """Read the base commit inside the digest-verified Device Hub snapshot."""
    manifest = json.loads(snapshot.read("manifest.json"))
    revision = manifest.get("revision")
    if not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Snapshot manifest has no valid Git revision")
    if revision != requested:
        raise ValueError(f"Source commit mismatch: requested {requested}, snapshot {revision}")
    return revision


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


def judge_prompt(evidence, criteria):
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
    return criteria + json.dumps(packet)


QUESTION_FILES = (
    "identity.json",
    "instance.json",
    "start.json",
    "terminal.json",
    "after.png",
    "judge.json",
    "judge-input.txt",
    "judge-launch.json",
    "judge.log",
)


def question_digest(packet, case):
    missing = [name for name in QUESTION_FILES if not (packet / name).is_file()]
    if missing:
        raise ValueError(f"Incomplete question evidence for {case}: {', '.join(missing)}")
    checksum = hashlib.sha256()
    for name in QUESTION_FILES:
        checksum.update(hashlib.sha256((packet / name).read_bytes()).digest())
    return checksum.hexdigest()


def reuse_question(args, out, scenario, manifest):
    root = args.question_evidence
    prior = read(root, "identity.json")
    if prior.get("scenario") and (
        prior["scenario"] != args.scenario or prior.get("archiveSha256") != args.sha256
    ):
        raise ValueError("Question replay identity differs from the selected scenario or archive")
    build = {"sourceCommit": args.source, **args.build_pins}
    frozen = read(ROOT / "tests/evaluation/project-question", "history.json").get(args.source, {})
    original = root / "original-judge" if prior.get("reusedEvidence") else root
    results = {}
    for case in ["candidate", *(scenario.CONTROLS if args.controls else ())]:
        source = root if case == "candidate" else root / case
        target = out if case == "candidate" else out / case
        packet = source / "original-judge" if prior.get("reusedEvidence") else source
        checksum = question_digest(packet, case)
        identity = read(packet, "identity.json")
        if (
            identity != read(original, "identity.json")
            or read(source, "identity.json") != prior
            or any(identity.get(k) != v or prior.get(k) != v for k, v in build.items())
        ):
            raise ValueError(f"Question evidence identity mismatch: {case}")
        if identity.get("scenario"):
            if (
                identity["scenario"] != args.scenario
                or identity.get("archiveSha256") != args.sha256
            ):
                raise ValueError(f"Question scenario or archive mismatch: {case}")
            expected = read(packet, "integrity.json").get("sha256")
        else:
            expected = frozen.get(case)
        if checksum != expected:
            raise ValueError(f"Question evidence checksum mismatch: {case}")
        logged = (packet / "judge.log").read_text().rstrip()
        if not logged.endswith((packet / "judge.json").read_text().strip()):
            raise ValueError(f"Stored judgment differs from Judge output: {case}")
        instance = read(packet, "instance.json")
        script = instance.get("relativeScript")
        if (
            not script
            or not instance.get("scriptSha256")
            or (
                manifest.get("out/renderer/" + script) != instance["scriptSha256"]
                or instance != read(root, "instance.json")
            )
        ):
            raise ValueError(f"Unexpected question renderer: {case}")
        if (packet / "judge-input.txt").read_text() != judge_prompt(
            packet, scenario.JUDGE_CRITERIA
        ):
            raise ValueError(f"Historical Judge input mismatch: {case}")
        history = target / "original-judge"
        history.mkdir(parents=True)
        for name in QUESTION_FILES:
            shutil.copyfile(packet / name, history / name)
        save(history, "integrity.json", {"sha256": checksum})
        shutil.copyfile(packet / "identity.json", target / "original-identity.json")
        for name in ("instance.json", "start.json", "terminal.json", "after.png", "judge.json"):
            if packet != source and (
                not (source / name).is_file()
                or (source / name).read_bytes() != (packet / name).read_bytes()
            ):
                raise ValueError(f"Replayed evidence differs from Judge packet: {case}/{name}")
            shutil.copyfile(packet / name, target / name)
        if target != out:
            shutil.copyfile(out / "identity.json", target / "identity.json")
        results[case] = scenario.classify(target, read)
    return results


def judge_evidence(evidence, output, criteria, *, include_screenshots=True):
    prompt = judge_prompt(evidence, criteria)
    (output / "judge-input.txt").write_text(prompt)
    with tempfile.TemporaryDirectory() as cwd, (output / "judge.log").open("w") as log:
        attachments = []
        for name in ("before.png", "after.png"):
            if include_screenshots and (evidence / name).is_file():
                shutil.copyfile(evidence / name, Path(cwd) / name)
                attachments.extend(["-i", name])
        save(output, "judge-launch.json", {"role": "judge", "startedAtNs": time.time_ns()})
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


def execute(args, out, scenario):
    desktop = args.product / "apps/desktop" if args.product else DESKTOP
    bindings = {key: os.environ.get(f"SCHOLARSEED_{key}_CDP") for key in ("AUTOMATED", "TARGETED")}
    source_mode = bool(args.source_snapshot)
    provider = os.environ.get("SCHOLARSEED_BINDING_COMMAND")
    if source_mode and provider:
        # Acquire a fresh target for each scenario, including those after an application restart.
        result = subprocess.run(
            [provider],
            env={
                **os.environ,
                "SCHOLARSEED_DEVICE": args.device or "",
                "SCHOLARSEED_SOURCE_SHA256": args.sha256,
            },
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=60,
        )
        if result.returncode:
            raise ValueError("The controller could not bind the requested source candidate")
        bindings["TARGETED"] = result.stdout.strip()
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
        source_checkout = (args.source_checkout or ROOT).resolve(strict=True)
        with args.source_snapshot.open("rb") as stream:
            if digest(stream) != args.sha256:
                raise ValueError("Source snapshot digest mismatch")
        with zipfile.ZipFile(args.source_snapshot) as snapshot:
            revision = snapshot_revision(snapshot, args.source)
            startup = verify_startup(snapshot, source_checkout)
            save(out, "startup-files.json", startup)
            files = [
                p
                for p in snapshot.namelist()
                if p.startswith("checkout/apps/desktop/src/") and not p.endswith("/")
            ]
            if not files:
                raise ValueError("Source snapshot has no Desktop sources")
            for name in files:
                if (
                    snapshot.read(name)
                    != (source_checkout / name.removeprefix("checkout/")).read_bytes()
                ):
                    raise ValueError(f"Workspace differs from source snapshot: {name}")
        manifest = {}
    else:
        manifest = verify_candidate(args.archive, args.sha256, args.remote, desktop)
    # Unadopted baseline drafts do not participate in a scenario replay.
    dirty = bool(
        subprocess.check_output(["git", "diff", "--name-only", "HEAD"], cwd=ROOT)
        or subprocess.check_output(
            [
                "git",
                "ls-files",
                "--others",
                "--exclude-standard",
                "--",
                "apps",
                "packages",
                "scripts",
                "examples",
                ".agents/skills",
                "tests/evaluation/*.py",
                f"tests/evaluation/{args.scenario}",
            ],
            cwd=ROOT,
        )
    )
    candidate_flag = "--source-snapshot" if source_mode else "--archive"
    replay = [
        "python3",
        "tests/evaluation/run.py",
        "--scenario",
        args.scenario,
        "--scope",
        args.scope,
        "--device",
        args.device or ("remote" if args.remote else "local"),
        candidate_flag,
        str((args.source_snapshot if source_mode else args.archive).resolve()),
        "--sha256",
        args.sha256,
        "--source",
        args.source,
    ]
    if args.source_checkout:
        replay.extend(["--source-checkout", str(args.source_checkout.resolve())])
    if args.product:
        replay.extend(
            [
                "--product",
                str(args.product),
                "--build-manifest",
                str(args.build_manifest),
                "--recipe",
                str(args.recipe),
            ]
        )
    question = args.question_evidence if args.scenario == "project-question" else None
    if question:
        replay.extend(["--question-evidence", str(question)])
    # The two frozen releases bracket the Desktop e2e directory migration.
    config = next(
        (
            path
            for path in ("tests/e2e/evaluation.config.ts", "e2e/evaluation.config.ts")
            if (desktop / path).is_file()
        ),
        None,
    )
    save(
        out,
        "identity.json",
        {
            "device": args.device or ("remote" if args.remote else "local"),
            "scope": args.scope,
            "reportUse": "local-trial" if dirty else "shared",
            "replayArgs": replay,
            "interactiveLogin": bool(os.environ.get("SCHOLARSEED_EVALUATION_ACCOUNT_LOGIN")),
            "judgeRequired": scenario.JUDGE_CRITERIA is not None
            and (args.controls or getattr(scenario, "SEMANTIC_JUDGE", False)),
            "scenario": args.scenario,
            "baselineSha256": hashlib.sha256(
                (
                    (args.product if args.product and args.scenario == "pdf-switch" else ROOT)
                    / "tests/evaluation"
                    / args.scenario
                    / "baseline.md"
                ).read_bytes()
            ).hexdigest(),
            "assetCommit": subprocess.check_output(
                ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
            ).strip(),
            "sourceCommit": revision if source_mode else args.source if args.product else None,
            "declaredSourceCommit": args.source,
            "sourceCommitBasis": (
                "snapshot-manifest"
                if source_mode
                else "frozen-build" if args.product else "caller-declared"
            ),
            "desktop": str(desktop),
            **(args.build_pins if args.product else {}),
            "targetedConfig": config,
            "reusedEvidence": str(question) if question else None,
            **({"sourceCheckout": str(source_checkout)} if source_mode else {}),
            "archiveSha256": args.sha256,
            "candidateKind": "source-snapshot" if source_mode else "archive",
            "files": len(files) if source_mode else len(manifest),
        },
    )
    if not config:
        raise ValueError(f"No targeted evaluation configuration in {desktop}")
    if question:
        results = reuse_question(args, out, scenario, manifest)
        save(out, "checks.json", results)
        if summarize(out)["status"] != "passed":
            raise ValueError(
                "Reused question observations or judgments did not satisfy the baseline"
            )
        return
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
    for label, options in reversed(scenario.STAGES) if source_mode else scenario.STAGES:
        options = [config if option == "e2e/evaluation.config.ts" else option for option in options]
        with (out / f"{label}.log").open("w") as log:
            subprocess.run(
                command + options + ["--output", str(out / (label + "-artifacts"))],
                cwd=desktop,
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
    if not args.remote and hasattr(scenario, "observe_calls"):
        scenario.observe_calls(out)
    results = {"candidate": scenario.classify(out, read)}
    if args.controls:
        for case in scenario.CONTROLS:
            case_dir = out / case
            case_dir.mkdir(exist_ok=True)
            scenario.prepare_control(out, case_dir)
            results[case] = scenario.classify(case_dir, read)
            save(case_dir, "verdict.json", {"control": case, "result": results[case]})
    save(out, "checks.json", results)
    final = results.copy()
    if read(out, "identity.json")["judgeRequired"]:
        for case, expected in results.items():
            evidence = out if case == "candidate" else out / case
            judgment = judge_evidence(
                evidence,
                evidence,
                scenario.JUDGE_CRITERIA,
                include_screenshots=not getattr(scenario, "SEMANTIC_JUDGE", False),
            )
            if args.product and args.scenario == "project-question":
                save(evidence, "integrity.json", {"sha256": question_digest(evidence, case)})
            if getattr(scenario, "SEMANTIC_JUDGE", False) and expected == "PASS":
                final[case] = judgment
            elif judgment != expected:
                raise ValueError(f"Independent Judge disagrees with deterministic checks: {case}")
    if final["candidate"] != "PASS":
        raise ValueError("Candidate criteria did not pass")
    if args.controls and any(final[k] != v for k, v in scenario.CONTROLS.items()):
        raise ValueError("Control classifications differ from the baseline")


def session_usage(directory):
    session = read(directory, "terminal.json").get("sessionId")
    if not session:
        return None
    marker = f"model_bridge.diagnostic session_id={session} "
    requests = {}
    for path in directory.glob("targeted-artifacts/*/runtime/artifacts/desktop.log"):
        with path.open(errors="replace") as stream:
            for line in stream:
                if marker not in line:
                    continue
                try:
                    row = json.loads(line.partition(marker)[2])
                except ValueError:
                    continue
                if not isinstance(row, dict):
                    continue
                upstream = row.get("upstream")
                usage = upstream.get("usage") if isinstance(upstream, dict) else None
                total = usage.get("total_tokens") if isinstance(usage, dict) else None
                key = row.get("request_id")
                if isinstance(key, str) and key and type(total) is int and total >= 0:
                    requests[key] = total
    if requests:
        return {"requestsWithUsage": len(requests), "reportedTokens": sum(requests.values())}
    return None


def measured_usage(directory, cases):
    driver = []
    transcript = directory / "driver.jsonl"
    if transcript.is_file():
        for line in transcript.read_text().splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict) and event.get("type") == "turn.completed":
                driver.append(event.get("usage"))
    judges = {}
    for case in cases:
        path = (directory if case == "candidate" else directory / case) / "judge.log"
        matches = (
            re.findall(r"^tokens used\n([\d,]+)$", path.read_text(), re.MULTILINE)
            if path.is_file()
            else []
        )
        judges[case] = int(matches[-1].replace(",", "")) if matches else None
    return {
        "driverTurns": driver or None,
        "judgeTokensByCase": judges,
        "productTokens": None,
        "reportedProductSessionUsage": session_usage(directory),
    }


def summarize(directory):
    identity = read(directory, "identity.json")
    scenario = identity.get("scenario")
    expected = {"candidate": "PASS"}
    if directory.parent.name != scenario or scenario not in SCENARIOS:
        return {"status": "incomplete", "cases": {}}
    contract = import_module(f"{scenario}.checks")
    needs_judge = identity.get("judgeRequired", contract.JUDGE_CRITERIA is not None)
    if identity.get("scope") == "tool-acceptance":
        expected.update(contract.CONTROLS)
    checks = read(directory, "checks.json")
    failure = read(directory, "runner-error.json")
    if failure.get("observation"):
        checks.setdefault("candidate", failure["observation"])
    cases = {}
    for case, verdict in expected.items():
        packet = directory if case == "candidate" else directory / case
        cases[case] = {
            "expected": verdict,
            "deterministic": checks.get(case),
            "judge": read(packet, "judge.json").get("verdict"),
        }
        if identity.get("reusedEvidence"):
            cases[case]["judgeSource"] = "reused"
            if (packet / "original-judge").is_dir():
                cases[case]["originalJudgeDirectory"] = "original-judge"
    complete = all(
        row["deterministic"]
        == ("PASS" if getattr(contract, "SEMANTIC_JUDGE", False) else row["expected"])
        and (not needs_judge or row["judge"] == row["expected"])
        for row in cases.values()
    )
    status = "passed" if complete and not failure else "incomplete"
    if cases["candidate"]["deterministic"] == "FAIL" or cases["candidate"]["judge"] == "FAIL":
        status = "failed"
    return {
        "status": status,
        "judgeRequired": needs_judge,
        "measuredUsage": measured_usage(directory, cases),
        "candidate": identity,
        "page": read(directory, "terminal.json"),
        "cases": cases,
    }


def main():
    if sys.argv[1:2] == ["frozen-desktop"]:
        frozen = argparse.ArgumentParser(description="Replay frozen macOS Desktop business checks.")
        frozen.add_argument("--source-checkout", required=True, type=Path)
        frozen.add_argument("--source", required=True)
        frozen.add_argument("--build-manifest", required=True, type=Path)
        frozen.add_argument(
            "--recipe", type=Path, default=ROOT / "tests/evaluation/project-search/frozen.json"
        )
        frozen.add_argument("--scope", choices=("functional", "tool-acceptance"), required=True)
        args = frozen.parse_args(sys.argv[2:])
        return subprocess.call(
            [
                "node",
                ROOT / "tests/evaluation/project-search/search.cjs",
                args.source_checkout,
                args.source,
                args.build_manifest,
                args.scope,
                args.recipe,
            ]
        )
    parser = argparse.ArgumentParser(description=__doc__)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument("--scenario", choices=SCENARIOS)
    selection.add_argument("--suite", choices=("pilot-five",))
    candidate = parser.add_mutually_exclusive_group(required=True)
    candidate.add_argument("--archive", type=Path)
    candidate.add_argument("--source-snapshot", type=Path)
    parser.add_argument(
        "--source-checkout",
        type=Path,
        help="Local product checkout to compare with the launched source snapshot (defaults to this checkout)",
    )
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--product", type=Path, help="Frozen local macOS product checkout")
    parser.add_argument("--build-manifest", type=Path)
    parser.add_argument(
        "--recipe", type=Path, default=ROOT / "tests/evaluation/project-search/frozen.json"
    )
    parser.add_argument(
        "--question-evidence", type=Path, help="Reuse an observed model turn and its judgments"
    )
    parser.add_argument("--source", required=True)
    parser.add_argument("--remote", action="store_true")
    parser.add_argument("--controls", action="store_true")
    parser.add_argument(
        "--device", help="local or the device ID attested by the connection provider"
    )
    parser.add_argument("--scope", choices=("functional", "tool-acceptance"))
    args = parser.parse_args()
    if args.source_checkout and not args.source_snapshot:
        parser.error("--source-checkout requires --source-snapshot")
    if args.device == "local" and args.remote:
        parser.error("--device local conflicts with --remote")
    if args.controls and args.scope == "functional":
        parser.error("--controls conflicts with --scope functional")
    args.remote = args.remote or args.device not in (None, "local")
    if bool(args.product) != bool(args.build_manifest):
        parser.error("--product and --build-manifest must be supplied together")
    if args.question_evidence and (
        not args.product or args.scenario not in (None, "project-question")
    ):
        parser.error("--question-evidence requires a frozen product and a question scenario")
    if args.product:
        if args.remote or not args.archive or sys.platform != "darwin":
            parser.error("--product requires a local macOS archive")
        args.product = args.product.resolve(strict=True)
        args.build_manifest = args.build_manifest.resolve(strict=True)
        args.recipe = args.recipe.resolve(strict=True)
        pins = json.loads(args.recipe.read_text()).get(args.source)
        revision = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=args.product, text=True
        ).strip()
        dirty = subprocess.check_output(["git", "status", "--porcelain", "-uno"], cwd=args.product)
        if not pins or dirty or revision != args.source:
            parser.error("Expected the clean product checkout at the requested frozen revision")
        with args.build_manifest.open("rb") as stream:
            if digest(stream) != pins["manifestSha256"]:
                parser.error("Unexpected frozen build manifest")
        checked = subprocess.run(
            ["shasum", "-a", "256", "-c", str(args.build_manifest)],
            cwd=args.product,
            stdout=subprocess.DEVNULL,
        )
        if checked.returncode:
            parser.error("Frozen build files differ from the verified manifest")
        args.build_pins = {key: pins[key] for key in ("manifestSha256", "electronSha256")}
        executable = (
            args.product
            / "apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
        )
        with executable.open("rb") as stream:
            if digest(stream) != pins["electronSha256"]:
                parser.error("Unexpected frozen Electron executable")
        if args.question_evidence:
            args.question_evidence = args.question_evidence.resolve(strict=True)
    args.scope = args.scope or ("tool-acceptance" if args.controls else "functional")
    args.controls = args.scope == "tool-acceptance"
    if args.scenario:
        return run_scenario(args)[0]
    parent = ROOT / "tmp/evaluation" / args.suite
    parent.mkdir(parents=True, exist_ok=True)
    group = Path(tempfile.mkdtemp(prefix="suite-", dir=parent))
    print(group, flush=True)
    rows = []
    for name in PILOT_FIVE:
        options = argparse.Namespace(**vars(args))
        options.scenario = name
        started = time.monotonic()
        _, directory = run_scenario(options)
        rows.append(
            {
                "scenario": name,
                "status": read(directory, "summary.json")["status"],
                "elapsedSeconds": round(time.monotonic() - started, 3),
                "directory": str(directory),
            }
        )
        complete = len(rows) == len(PILOT_FIVE) and all(row["status"] == "passed" for row in rows)
        status = "passed" if complete else "incomplete"
        if any(row["status"] == "failed" for row in rows):
            status = "failed"
        save(group, "summary.json", {"status": status, "rows": rows})
    return 0 if complete else 1


def run_scenario(args):
    scenario = import_module(f"{args.scenario}.checks")
    if args.product and args.scenario == "pdf-switch":
        scenario = SimpleNamespace(
            **runpy.run_path(str(args.product / "tests/evaluation/pdf-switch/checks.py"))
        )
    parent = ROOT / "tmp/evaluation" / args.scenario
    parent.mkdir(parents=True, exist_ok=True)
    out = Path(tempfile.mkdtemp(prefix="qa-", dir=parent))
    print(out, flush=True)
    try:
        execute(args, out, scenario)
    except Exception as exc:
        save(
            out,
            "runner-error.json",
            {"error": str(exc), "observation": scenario.classify(out, read)},
        )
        save(out, "summary.json", summarize(out))
        return 1, out
    save(out, "summary.json", summarize(out))
    return 0, out


if __name__ == "__main__":
    sys.exit(main())
