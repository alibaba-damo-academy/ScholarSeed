"""Opt-in real-model check of shared native Thread command environments.

This exercises CodexThreadSession and the official model/tool loop. It does not
claim Desktop acceptance and never calls Bridge or supplies Bridge credentials.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import platform
import shlex
import sys
import tempfile
import time
from dataclasses import replace
from pathlib import Path
from typing import Any

from scholarseed_codex.capacity import CapacityPolicy
from scholarseed_codex.configuration import NativeMcpConfiguration
from scholarseed_codex.isolation import managed_codex_launch, managed_shell_environment
from scholarseed_codex.launch import model_connection
from scholarseed_codex.pool import CodexHostPool
from scholarseed_codex.projection import CodexConfigurationEditor
from scholarseed_codex.protocol.session import (
    CODEX_MANAGED_IDENTITY,
    CodexSessionEvent,
    CodexSessionEventKind,
    CodexSessionOpenRequest,
)
from scholarseed_codex.thread import CodexThreadSession
from scholarseed_runtime.contract.evidence import NOOP_RUNTIME_TIMING
from scholarseed_runtime.contract.input import InputItem, InputKind, TurnInput
from scholarseed_runtime.contract.mcp import MCP_INITIAL_CONFIGURATION_REVISION
from service.chat.service.models import ModelService
from service.chat.service.settings import SettingsService
from service.platform.activity import Activities, ActivityDomain
from service.platform.configuration import ConfigurationStorage

TURN_TIMEOUT_SECONDS = 150
WORKER_TIMEOUT_SECONDS = 300
WORKER_CLEANUP_SECONDS = 5
POLL_SECONDS = 0.1
CASES = ("A", "B", "C")
PROBE_KEYS = ("SS_ENV_CASE", "SS_ENV_VALUE", "SS_ENV_ONLY_A", "SS_ENV_MUTATED")
BRIDGE_KEYS = (
    "SCHOLARSEED_BRIDGE_SESSION",
    "SCHOLARSEED_BRIDGE_TOKEN",
    "SCHOLARSEED_BRIDGE_SOCKET",
    "SCHOLARSEED_INTERNAL_BASE_URL",
    "SCHOLARSEED_HOST_PROCESS_KEY",
)
TOOL_EVENTS = frozenset(
    {
        CodexSessionEventKind.TOOL_STARTED,
        CodexSessionEventKind.TOOL_COMPLETED,
        CodexSessionEventKind.TURN_STARTED,
        CodexSessionEventKind.TURN_COMPLETED,
        CodexSessionEventKind.TURN_FAILED,
        CodexSessionEventKind.TURN_UNKNOWN,
    }
)
PROBE_SOURCE = r"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time

KEYS = ("SS_ENV_CASE", "SS_ENV_VALUE", "SS_ENV_ONLY_A", "SS_ENV_MUTATED")
SAMPLE_SECONDS = 0.25

def snapshot():
    return {"pid": os.getpid(), "ppid": os.getppid(), "cwd": os.getcwd(),
            "env": {key: os.environ.get(key) for key in KEYS}, "time": time.time()}

p = argparse.ArgumentParser()
p.add_argument("--root", required=True)
p.add_argument("--case", required=True)
p.add_argument("--phase", required=True)
p.add_argument("--worker", action="store_true")
p.add_argument("--background", action="store_true")
p.add_argument("--deadline", type=float, required=True)
a = p.parse_args()
root = Path(a.root)
if a.worker:
    destination = root / ("worker-" + a.case + ".jsonl")
    with destination.open("a", encoding="utf-8", buffering=1) as stream:
        while time.time() < a.deadline and not (root / "release-workers").exists():
            stream.write(json.dumps(snapshot()) + "\n")
            time.sleep(SAMPLE_SECONDS)
        stream.write(json.dumps({"done": True, **snapshot()}) + "\n")
    sys.exit(0)

began = time.time()
if a.phase == "initial":
    (root / ("ready-" + a.case)).touch()
    barrier_deadline = time.time() + 60
    while not all((root / ("ready-" + case)).exists() for case in ("A", "B", "C")):
        if time.time() >= barrier_deadline:
            raise TimeoutError("concurrent native commands did not reach the barrier")
        time.sleep(0.1)
    time.sleep(0.5)

child = (
    "import json,os,subprocess,sys; "
    "keys=" + repr(KEYS) + "; "
    "before={k:os.environ.get(k) for k in keys}; "
    "os.environ['SS_ENV_MUTATED']='child-' + str(os.getpid()); "
    "code='import json,os;print(json.dumps({k:os.environ.get(k) for k in '+repr(keys)+'}))'; "
    "grandchild=json.loads(subprocess.check_output([sys.executable,'-c',code],text=True)); "
    "print(json.dumps({'before':before,'grandchild':grandchild,'pid':os.getpid()}))"
)
data = {"case": a.case, "phase": a.phase, "command_started": began, "python": snapshot()}
data["child"] = json.loads(subprocess.check_output([sys.executable, "-c", child], text=True))
shell_code = (
    "import json,os; print(json.dumps({k:os.environ.get(k) for k in " + repr(KEYS) + "}))"
)
data["bash_child"] = json.loads(subprocess.check_output(
    ["/bin/bash", "-c", '"$1" -c "$2"', "probe", sys.executable, shell_code], text=True))
data["parent_after"] = snapshot()
if a.background:
    with (root / ("worker-" + a.case + ".stderr")).open("w") as errors:
        worker = subprocess.Popen(
            [sys.executable, __file__, "--root", str(root), "--case", a.case,
             "--phase", a.phase, "--worker", "--deadline", str(a.deadline)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=errors,
            start_new_session=True,
        )
    data["background_pid"] = worker.pid
destination = root / (a.case + "-" + a.phase + ".json")
data["command_ended"] = time.time()
destination.write_text(json.dumps(data, indent=2), encoding="utf-8")
print(json.dumps(data))
"""


def write_json(path: Path, value: Any) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def observed_environment(case: str, revision: str = "1") -> dict[str, str]:
    values = {"SS_ENV_CASE": case, "SS_ENV_VALUE": f"value-{case}-{revision}"}
    if case == "A" and revision == "1":
        values["SS_ENV_ONLY_A"] = "only-A"
    return values


async def verify(args: argparse.Namespace) -> int:
    root = Path(tempfile.mkdtemp(prefix="ss-thread-env-")).resolve()
    args.output.mkdir(parents=True, exist_ok=False)
    probe = root / "probe.py"
    probe.write_text(PROBE_SOURCE, encoding="utf-8")
    runtime_home = root / "native-home"
    runtime_home.mkdir(mode=0o700)
    workdirs = {case: root / ("project-b" if case == "B" else "project-a") for case in CASES}
    for directory in set(workdirs.values()):
        directory.mkdir()
    activities = Activities()
    models = ModelService(SettingsService(), activities=activities)
    spec = models.session_spec(args.model_key, user_id="local")
    intent, credentials = spec.runtime_model("low")
    environment, arguments = managed_codex_launch(runtime_home, {}, ())

    def resource_lease():
        return activities.enter(ActivityDomain.RESOURCE, root=True)

    storage = ConfigurationStorage((runtime_home / "config.toml",), resource_lease)

    def make_pool():
        result = CodexHostPool(
            CapacityPolicy(execution_hosts=1),
            resource_lease=resource_lease,
            mcp_editor=CodexConfigurationEditor(storage, runtime_home),
        )
        result.configure_mcp(NativeMcpConfiguration(MCP_INITIAL_CONFIGURATION_REVISION, b"{}", ()))
        return result

    pool = make_pool()
    sessions: dict[str, CodexThreadSession] = {}
    requests: dict[str, CodexSessionOpenRequest] = {}
    uncatalogued: dict[str, CodexSessionOpenRequest] = {}
    events: list[dict[str, Any]] = []
    results: list[dict[str, Any]] = []
    checks: list[dict[str, Any]] = []
    host_pids: list[int] = []
    worker_deadline = time.time() + WORKER_TIMEOUT_SECONDS

    def record(case: str):
        async def observe(event: CodexSessionEvent) -> None:
            if event.kind not in TOOL_EVENTS:
                return
            row = {
                "case": case,
                "kind": event.kind.value,
                "thread_id": event.session_id,
                "turn_id": event.turn_id,
                "item_id": event.item_id,
                "payload": dict(event.payload),
                "time": time.time(),
            }
            events.append(row)
            if event.kind in {
                CodexSessionEventKind.TOOL_STARTED,
                CodexSessionEventKind.TURN_COMPLETED,
            }:
                print(json.dumps({k: v for k, v in row.items() if k != "payload"}), flush=True)

        return observe

    def check(name: str, passed: bool, detail: Any = None) -> None:
        checks.append({"name": name, "passed": passed, "detail": detail})
        print(json.dumps(checks[-1], ensure_ascii=False), flush=True)

    async def run(case: str, phase: str, *, background: bool = False, revision: str = "1") -> None:
        command = [
            sys.executable,
            str(probe),
            "--root",
            str(root),
            "--case",
            case,
            "--phase",
            phase,
            "--deadline",
            str(worker_deadline),
        ]
        if background:
            command.append("--background")
        bash = shlex.join(["/bin/bash", "-c", shlex.join(command)])
        prompt = (
            "Perform this local environment-isolation diagnostic. Execute the following command "
            "unchanged with your native command tool, then briefly report whether it exited successfully. "
            "Do not set, unset, export, or infer any SS_ENV variables; do not inspect other environment "
            "variables or credentials. Do not implement the diagnostic yourself or write its output. "
            "The program itself reads the actual environment and writes the evidence.\n" + bash
        )
        began = time.time()
        result = await asyncio.wait_for(
            sessions[case].run(TurnInput(items=(InputItem(InputKind.TEXT, text=prompt),))),
            TURN_TIMEOUT_SECONDS,
        )
        results.append(
            {
                "case": case,
                "phase": phase,
                "started": began,
                "ended": time.time(),
                "status": str(getattr(result, "status", "")),
                "error": str(getattr(result, "error", "")),
                "thread_id": sessions[case].session_id,
                "text": result.final_text,
            }
        )
        destination = root / f"{case}-{phase}.json"
        check(f"{case}/{phase}: real command produced evidence", destination.is_file())
        if not destination.is_file():
            return
        data = json.loads(destination.read_text())
        expected = {key: observed_environment(case, revision).get(key) for key in PROBE_KEYS}
        for field in ("python", "parent_after"):
            check(f"{case}/{phase}: {field}", data[field]["env"] == expected, data[field]["env"])
        for field in ("bash_child",):
            check(f"{case}/{phase}: {field}", data[field] == expected, data[field])
        check(
            f"{case}/{phase}: Python subprocess",
            data["child"]["before"] == expected,
            data["child"]["before"],
        )
        grandchild = data["child"]["grandchild"]
        check(
            f"{case}/{phase}: grandchild inherits only local mutation",
            all(grandchild.get(key) == expected[key] for key in PROBE_KEYS[:-1])
            and str(grandchild.get("SS_ENV_MUTATED", "")).startswith("child-"),
            grandchild,
        )
        check(f"{case}/{phase}: cwd", data["python"]["cwd"] == str(workdirs[case]))

    error = None
    try:
        for case in CASES:
            config = managed_shell_environment({}, execution_environment=observed_environment(case))
            config["model_reasoning_effort"] = "low"
            config["web_search"] = "disabled"
            request = CodexSessionOpenRequest(
                request_id=f"environment-{case}",
                runtime_id="codex",
                cwd=workdirs[case],
                launch_cwd=Path(environment["HOME"]),
                execution_scope=f"environment-{case}",
                process_sharing_scope="environment-validation-owner",
                executable=str(args.executable),
                identity=CODEX_MANAGED_IDENTITY,
                process_environment=environment,
                remove_environment=(*BRIDGE_KEYS, *PROBE_KEYS),
                launch_arguments=arguments,
                sandbox="workspace-write",
                approval_policy="never",
                writable_roots=(str(root),),
                thread_config=config,
                developer_instructions="Run the requested diagnostic command. Keep the shell environment unchanged.",
            )
            request = await model_connection(
                intent, request, credentials, timing=NOOP_RUNTIME_TIMING
            )
            uncatalogued[case] = request
            catalog = await pool.model_catalog_argument(intent, request)
            request = replace(request, launch_arguments=(*request.launch_arguments, catalog))
            requests[case] = request
            sessions[case] = CodexThreadSession(request, on_event=record(case), host_pool=pool)
        await asyncio.gather(*(session.open() for session in sessions.values()))
        host = sessions["A"].host
        pid = host._proc.pid
        host_pids.append(pid)
        check(
            "three Threads share exactly one physical App Server",
            all(session.host is host for session in sessions.values()),
            {"pid": pid},
        )
        check(
            "shared startup environment excludes marker and Bridge variables",
            not any(key in host.process_environment for key in (*PROBE_KEYS, *BRIDGE_KEYS)),
        )
        write_json(
            args.output / "provenance.json",
            {
                "executable": str(args.executable),
                "binary_sha256": hashlib.sha256(args.executable.read_bytes()).hexdigest(),
                "platform": platform.platform(),
                "python": sys.executable,
                "runtime_root": str(root),
                "model": intent.model_ref,
                "model_key": spec.key,
                "thread_ids": {case: session.session_id for case, session in sessions.items()},
                "process_id": pid,
                "native_arguments": [arg.value for arg in arguments if "snapshot" in arg.value],
            },
        )
        print("starting concurrent native model/tool turns", flush=True)
        await asyncio.gather(*(run(case, "initial", background=True) for case in CASES))
        await asyncio.gather(*(run(case, "concurrent") for case in reversed(CASES)))
        previous_id = sessions["A"].session_id
        await sessions["A"].suspend(host.process_generation)
        revised = dict(requests["A"].thread_config)
        revised = {
            key: value
            for key, value in revised.items()
            if not key.startswith("shell_environment_policy.")
        }
        revised.update(
            managed_shell_environment({}, execution_environment=observed_environment("A", "2"))
        )
        requests["A"] = replace(
            requests["A"],
            request_id="environment-A-resumed",
            resume_session_id=previous_id,
            thread_config=revised,
        )
        uncatalogued["A"] = replace(uncatalogued["A"], thread_config=revised)
        sessions["A"] = CodexThreadSession(requests["A"], on_event=record("A"), host_pool=pool)
        await sessions["A"].open()
        host_pids.append(sessions["A"].host._proc.pid)
        check("resume retains native Thread ID", sessions["A"].session_id == previous_id)
        check("resume retains shared physical PID", host_pids[-1] == pid)
        await asyncio.gather(
            run("A", "resumed", revision="2"), run("B", "during-resume"), run("C", "during-resume")
        )
        previous_ids = {case: session.session_id for case, session in sessions.items()}
        await asyncio.gather(*(session.aclose() for session in sessions.values()))
        await pool.aclose()
        pool = make_pool()
        for case in CASES:
            request = replace(
                uncatalogued[case],
                request_id=f"environment-{case}-cold",
                resume_session_id=previous_ids[case],
            )
            catalog = await pool.model_catalog_argument(intent, request)
            request = replace(request, launch_arguments=(*request.launch_arguments, catalog))
            sessions[case] = CodexThreadSession(request, on_event=record(case), host_pool=pool)
        await asyncio.gather(*(session.open() for session in sessions.values()))
        restarted = sessions["A"].host
        host_pids.append(restarted._proc.pid)
        check(
            "cold resume starts a new shared App Server",
            host_pids[-1] != pid
            and all(session.host is restarted for session in sessions.values()),
            {"previous_pid": pid, "new_pid": host_pids[-1]},
        )
        check(
            "cold resume retains all native Thread IDs",
            all(session.session_id == previous_ids[case] for case, session in sessions.items()),
        )
        await asyncio.gather(
            *(run(case, "cold-resumed", revision="2" if case == "A" else "1") for case in CASES)
        )
        for case in CASES:
            worker = root / f"worker-{case}.jsonl"
            samples = (
                [json.loads(line) for line in worker.read_text().splitlines()]
                if worker.exists()
                else []
            )
            expected = {key: observed_environment(case).get(key) for key in PROBE_KEYS}
            check(
                f"{case}: background retains its original environment",
                len(samples) >= 2 and all(sample["env"] == expected for sample in samples),
                {"samples": len(samples), "envs": [sample["env"] for sample in samples[:2]]},
            )
        initial = [
            json.loads((root / f"{case}-initial.json").read_text())
            for case in CASES
            if (root / f"{case}-initial.json").exists()
        ]
        check(
            "three native commands overlap at the barrier",
            len(initial) == 3
            and max(row["command_started"] for row in initial)
            < min(row["command_ended"] for row in initial),
        )
        check(
            "real command tools were observed",
            any(event["kind"] == CodexSessionEventKind.TOOL_COMPLETED.value for event in events),
        )
    except Exception as caught:
        error = {"type": type(caught).__name__, "message": str(caught)}
        print(json.dumps({"error": error}), flush=True)
    finally:
        (root / "release-workers").touch()
        cleanup_deadline = time.monotonic() + WORKER_CLEANUP_SECONDS
        while time.monotonic() < cleanup_deadline:
            workers = list(root.glob("worker-*.jsonl"))
            if all(json.loads(path.read_text().splitlines()[-1]).get("done") for path in workers):
                break
            await asyncio.sleep(POLL_SECONDS)
        for path in root.glob("worker-*.jsonl"):
            check(
                f"{path.stem}: background worker exited",
                bool(json.loads(path.read_text().splitlines()[-1]).get("done")),
            )
        await asyncio.gather(
            *(session.aclose() for session in sessions.values()), return_exceptions=True
        )
        await pool.aclose()
        write_json(args.output / "events.json", events)
        write_json(args.output / "turns.json", results)
        for destination in root.glob("*.json*"):
            if destination.is_file():
                (args.output / destination.name).write_bytes(destination.read_bytes())
        passed = error is None and bool(checks) and all(item["passed"] for item in checks)
        report = {
            "passed": passed,
            "checks": checks,
            "error": error,
            "runtime_root": str(root),
            "host_pids": host_pids,
            "scope": "real native App Server model/tool integration; not Desktop acceptance",
        }
        write_json(args.output / "report.json", report)
        print(
            json.dumps(
                {
                    "passed": passed,
                    "output": str(args.output),
                    "runtime_root": str(root),
                    "checks": len(checks),
                    "failed": [item["name"] for item in checks if not item["passed"]],
                }
            ),
            flush=True,
        )
    return 0 if passed else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", required=True, type=Path)
    parser.add_argument("--model-key", required=True)
    parser.add_argument("--output", required=True, type=Path)
    return asyncio.run(verify(parser.parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
