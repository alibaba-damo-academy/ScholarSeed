"""Paper-dl browser leases backed by the running ScholarSeed Desktop."""

from __future__ import annotations

import argparse
import base64
import json
import os
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from queue import Empty, SimpleQueue
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener

from interaction import LOGIN_INTERACTION, LoginBudget
from leases import (
    CAPACITY,
    DOWNLOAD_BROWSER_ENV,
    DOWNLOAD_CLIENT_ENV,
    LeasePool,
    NoRedirect,
    PoolError,
    ProcessLease,
    cancellation_signals,
    embedded_output,
    run_lock,
    stop_process,
)
from platform_support import private_directory
from process_control import ChildProcessCancelled
from progress import heartbeat_if_due, read_progress

SERVICE_ENV = DOWNLOAD_BROWSER_ENV
SERVICE_ROUTE = "/download-browser"
SERVICE_HEADER = "x-scholarseed-download-key"
SCOPE_ROUTE = "/api/internal/bridge/task/download-scope"
SCOPE_SESSION_HEADER = "X-ScholarSeed-Session"
SCOPE_TOKEN_HEADER = "X-ScholarSeed-Bridge-Token"
HEARTBEAT_SECONDS = 10
INTERACTION_POLL_SECONDS = 0.25
DOWNLOAD_PROFILE_SLOT = 1
POOL_DIRECTORY = "pool"
REQUEST_TIMEOUT = 10
MAX_RESPONSE = 16_384
ZOTERO_MODE = "off"


def validate_config():
    for name in (
        "PAPER_DL_CDP_ENDPOINT",
        "PAPER_DL_CDP_PROFILE",
        "PAPER_DL_PROFILE",
        "PAPER_DL_CHROME_EXECUTABLE",
        "PAPER_DL_PROFILE_TEMPLATE",
        "PAPER_DL_AUTO_LAUNCH_CHROME",
    ):
        if os.getenv(name):
            raise PoolError(
                f"Unset {name}: downloads use ScholarSeed's embedded browser and its persistent profiles"
            )
    if os.getenv("PAPER_DL_ZOTERO_MODE", ZOTERO_MODE) != ZOTERO_MODE:
        raise PoolError("The embedded browser requires PAPER_DL_ZOTERO_MODE=off")


def browser_configuration() -> tuple[int, str, Path]:
    try:
        configuration = json.loads(os.environ.get(SERVICE_ENV, ""))
        port, key = configuration["port"], configuration["key"]
        root = Path(configuration["workRoot"])
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError
        if (
            not isinstance(key, str)
            or len(key) != 64
            or any(char not in "0123456789abcdef" for char in key)
            or not root.is_absolute()
        ):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise PoolError(
            "ScholarSeed embedded browser is unavailable; run this download inside Desktop"
        ) from None
    return port, key, root


def browser_work_root() -> Path:
    _, _, root = browser_configuration()
    try:
        if not root.is_dir():
            raise ValueError
        private_directory(root)
    except (OSError, ValueError):
        raise PoolError("The Desktop download working directory is missing or unsafe") from None
    return root


def browser_request(action, lease_id, **payload):
    port, key, _ = browser_configuration()
    request = Request(
        f"http://127.0.0.1:{port}{SERVICE_ROUTE}",
        data=json.dumps({"id": lease_id, "action": action, **payload}).encode(),
        headers={SERVICE_HEADER: key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(
            request, timeout=REQUEST_TIMEOUT
        ) as response:
            raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise ValueError
        result = json.loads(raw)
        if not isinstance(result, dict) or result.get("ok") is not True:
            raise ValueError
        return result
    except HTTPError as error:
        error.close()
        raise PoolError(
            "ScholarSeed embedded browser lease operation failed; no external browser was started"
        ) from None
    except (OSError, ValueError):
        raise PoolError(
            "ScholarSeed embedded browser lease operation failed; no external browser was started"
        ) from None


def authorized_scope(run_dir: Path) -> str:
    try:
        client = json.loads(os.environ.get(DOWNLOAD_CLIENT_ENV, ""))
        port, session, key = client["port"], client["session"], client["key"]
        if (
            type(port) is not int
            or not 1 <= port <= 65535
            or not isinstance(session, str)
            or not session
            or not isinstance(key, str)
            or len(key) != 64
            or any(char not in "0123456789abcdef" for char in key)
        ):
            raise ValueError
    except (KeyError, TypeError, ValueError):
        raise PoolError("Download scope is unavailable in this Desktop session") from None
    request = Request(
        f"http://127.0.0.1:{port}{SCOPE_ROUTE}",
        data=json.dumps({"run": str(run_dir)}).encode(),
        headers={
            SCOPE_SESSION_HEADER: session,
            SCOPE_TOKEN_HEADER: key,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(
            request, timeout=REQUEST_TIMEOUT
        ) as response:
            raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise ValueError
        result = json.loads(raw)
        scope = result["download_scope"]
        if result.get("ok") is not True or not isinstance(scope, str) or not scope:
            raise ValueError
        return scope
    except HTTPError as error:
        error.close()
        if error.code == 403:
            raise PoolError(
                "The current task is not authorized to use the download browser"
            ) from None
        raise PoolError("The Desktop download scope service is unavailable") from None
    except (KeyError, OSError, TypeError, ValueError):
        raise PoolError("The Desktop download scope service is unavailable") from None


class EmbeddedBrowserPool(LeasePool):
    abandon_command = "embedded.py abandon"
    other_pool_message = (
        "This Desktop cannot confirm that the recorded download lease and its workers stopped. "
        "If the original Desktop is still running, stop its adapter and abandon the run there. "
        "Otherwise leave this run and its locks intact; start a new task and authorize its papers again."
    )

    def __init__(self, root=None):
        super().__init__(root if root is not None else browser_work_root() / POOL_DIRECTORY)

    def create_lease(self, run_dir, state, handle):
        return EmbeddedLease(self, run_dir, state, handle)

    def unavailable_slots(self, run_dir, existing_only):
        return set(range(DOWNLOAD_PROFILE_SLOT + 1, CAPACITY + 1))


class EmbeddedLease(ProcessLease):
    def __init__(self, *args):
        super().__init__(*args)
        self._reader = None

    def ensure_browser(self, timeout=15):
        scope = authorized_scope(self.run_dir)
        try:
            encoded = scope.split(".", 1)[0]
            payload = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
            workspace = Path(payload["workspace"])
            if (
                payload["runId"] != self.run_dir.name
                or not workspace.parts
                or workspace.is_absolute()
                or self.run_dir.parts[-len(workspace.parts) :] != workspace.parts
            ):
                raise ValueError
        except (ValueError, KeyError, TypeError):
            raise PoolError("The Desktop download scope does not belong to this run") from None
        result = browser_request(
            "acquire", self.state["lease_id"], slot=self.state["slot"], scope=scope
        )
        endpoint = result.get("endpoint", "")
        address = urlsplit(endpoint)
        scratch = result.get("scratch", "")
        if (
            address.scheme != "ws"
            or address.hostname != "127.0.0.1"
            or not address.port
            or address.username
            or address.password
            or address.query
            or address.fragment
            or not address.path.startswith("/devtools/browser/")
            or not Path(scratch).is_absolute()
        ):
            raise PoolError("Invalid embedded browser connection")
        self.save(phase="running", endpoint=endpoint, embedded_scratch=scratch)

    def wait_download(self, process, timeout):
        controls = SimpleQueue()
        self._reader = threading.Thread(
            target=embedded_output,
            args=(
                process.stdout.buffer,
                self.endpoint,
                self.run_dir,
                lambda count: controls.put((time.monotonic(), count)),
            ),
            daemon=True,
        )
        budget = LoginBudget(time.monotonic(), timeout)
        self._reader.start()
        prompt = None
        finish_sent = False
        previous = None
        last_ping = 0.0
        with process.stdin:
            while process.poll() is None:
                if prompt is None and not finish_sent:
                    try:
                        moment, papers = controls.get_nowait()
                    except Empty:
                        pass
                    else:
                        if papers is None:
                            process.stdin.close()
                            finish_sent = True
                        else:
                            budget.begin(moment)
                            prompt = {"id": uuid.uuid4().hex, "papers": papers}
                now = time.monotonic()
                if budget.execution_expired(now):
                    raise subprocess.TimeoutExpired(process.args, timeout)
                progress = read_progress(self.run_dir) or {}
                interaction = prompt is not None or (
                    progress.get("stage") == "download"
                    and progress.get("needs_user_action") is True
                    and progress.get("activity") != LOGIN_INTERACTION
                )
                signal = (interaction, prompt and prompt["id"])
                choice = None
                if prompt or signal != previous or now - last_ping >= HEARTBEAT_SECONDS:
                    result = browser_request(
                        "ping", self.state["lease_id"], interaction=interaction, prompt=prompt
                    )
                    previous, last_ping = signal, now
                    decision = result.get("decision")
                    if prompt and isinstance(decision, dict) and decision.get("id") == prompt["id"]:
                        choice = decision.get("choice")
                    if not interaction:
                        heartbeat_if_due(
                            self.run_dir, emit=lambda message: print(message, flush=True)
                        )
                command = budget.command(time.monotonic(), choice)
                if command is not None:
                    self._answer(process, command)
                    prompt = None
                try:
                    process.wait(timeout=INTERACTION_POLL_SECONDS)
                except subprocess.TimeoutExpired:
                    pass
        self._reader.join(timeout=REQUEST_TIMEOUT)
        if self._reader.is_alive():
            raise PoolError("Embedded download output did not finish")
        return process.returncode

    @staticmethod
    def _answer(process, command):
        try:
            process.stdin.write(command)
            process.stdin.flush()
        except BrokenPipeError:
            if process.poll() is None:
                raise

    def verify_browser(self):
        browser_request("ping", self.state["lease_id"])
        return self.endpoint

    def release(self):
        self.stop_download()
        super().release()

    def stop_download(self):
        record = self.state.get("download")
        if record:
            stop_process(record)
            self.save(download=None)
        if self._reader is not None:
            self._reader.join(timeout=REQUEST_TIMEOUT)
            if self._reader.is_alive():
                raise PoolError("Embedded download output did not finish")

    def release_browser(self):
        browser_request("release", self.state["lease_id"])


def abandon(run_dir):
    lease = EmbeddedBrowserPool().acquire(run_dir, existing_only=True, maintenance=True)
    if lease:
        try:
            lease.release()
        finally:
            lease.close()
    return {"browser_pool_released": True, "had_lease": lease is not None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["status", "abandon"])
    parser.add_argument("--run-dir", type=Path)
    arguments = parser.parse_args()
    try:
        if arguments.command == "status":
            result = [
                {"slot": state["slot"], "phase": state["phase"], "run_dir": state["run_dir"]}
                for state in EmbeddedBrowserPool().status()
                if state
            ]
        else:
            if arguments.run_dir is None or not arguments.run_dir.is_dir():
                raise PoolError("abandon requires an existing --run-dir")
            with cancellation_signals(), run_lock(arguments.run_dir, blocking=False):
                result = abandon(arguments.run_dir.resolve())
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (OSError, ValueError, ChildProcessCancelled) as error:
        print(f"embedded browser: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
