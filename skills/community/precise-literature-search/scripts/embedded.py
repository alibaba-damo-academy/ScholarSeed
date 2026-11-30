"""Paper-dl browser leases backed by the running ScholarSeed Desktop."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
import os
import stat
import subprocess
import sys
import threading
import time
import uuid
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path
from queue import Empty, SimpleQueue
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener

from filesystem import filesystem_path
from interaction import LOGIN_INTERACTION, UNKNOWN_LOGIN_GROUP, LoginBudget
from io_utils import atomic_write_json
from leases import (
    DOWNLOAD_BROWSER_ENV,
    DOWNLOAD_CLIENT_ENV,
    REFERENCE,
    DownloadProcess,
    NoRedirect,
    PoolError,
    cancellation_signals,
    embedded_output,
    run_lock,
    stop_process,
    worker_active,
)
from platform_support import WINDOWS, is_reparse, lock_file, private_directory
from process_control import ChildProcessCancelled
from progress import heartbeat_if_due, read_progress

if WINDOWS:
    from windows_support import open_regular

SERVICE_ENV = DOWNLOAD_BROWSER_ENV
SERVICE_ROUTE = "/download-browser"
SERVICE_HEADER = "x-scholarseed-download-key"
SCOPE_ROUTE = "/api/internal/bridge/task/download-scope"
SCOPE_SESSION_HEADER = "X-ScholarSeed-Session"
SCOPE_TOKEN_HEADER = "X-ScholarSeed-Bridge-Token"
HEARTBEAT_SECONDS = 10
INTERACTION_POLL_SECONDS = 0.25
DOWNLOAD_PROFILE_SLOT = 1
WORKER_RECEIPT = "downloads/.paid-download-worker.json"
RECEIPT_LIMIT = 65536
REQUEST_TIMEOUT = 10
STARTUP_DEADLINE: ContextVar[float | None] = ContextVar("download_browser_startup_deadline", default=None)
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


@dataclass(frozen=True)
class BrowserConfiguration:
    port: int
    key: str
    work_root: Path
    legacy_root: Path | None


def valid_id(value):
    return (
        isinstance(value, str)
        and len(value) == 32
        and all(char in "0123456789abcdef" for char in value)
    )


def browser_configuration() -> BrowserConfiguration:
    try:
        configuration = json.loads(os.environ.get(SERVICE_ENV, ""))
        port, key = configuration["port"], configuration["key"]
        root = Path(configuration["workRoot"])
        legacy_root = Path(configuration["legacyRoot"]) if "legacyRoot" in configuration else None
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError
        if (
            not isinstance(key, str)
            or len(key) != 64
            or any(char not in "0123456789abcdef" for char in key)
            or not root.is_absolute()
            or (legacy_root is not None and not legacy_root.is_absolute())
        ):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise PoolError(
            "ScholarSeed embedded browser is unavailable; run this download inside Desktop"
        ) from None
    return BrowserConfiguration(port, key, root, legacy_root)


def browser_work_root() -> Path:
    root = browser_configuration().work_root
    try:
        if not root.is_dir():
            raise ValueError
        private_directory(root)
    except (OSError, ValueError):
        raise PoolError("The Desktop download working directory is missing or unsafe") from None
    return root


def request_timeout():
    deadline = STARTUP_DEADLINE.get()
    if deadline is None:
        return REQUEST_TIMEOUT
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise PoolError("Embedded browser startup timed out")
    return remaining


class BrowserBusy(PoolError):
    pass


def browser_request(action, lease_id, *, configuration=None, **payload):
    config = configuration or browser_configuration()
    request = Request(
        f"http://127.0.0.1:{config.port}{SERVICE_ROUTE}",
        data=json.dumps({"id": lease_id, "action": action, **payload}).encode(),
        headers={SERVICE_HEADER: config.key, "Content-Type": "application/json"},
        method="POST",
    )
    timeout = request_timeout()
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(
            request, timeout=timeout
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
        if action == "acquire" and error.code == 409:
            raise BrowserBusy("The download browser is busy") from None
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
    timeout = request_timeout()
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(
            request, timeout=timeout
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


def checked_scope(run_dir):
    scope = authorized_scope(run_dir)
    try:
        encoded = scope.split(".", 1)[0]
        payload = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        workspace = Path(payload["workspace"])
        if (
            payload["runId"] != run_dir.name
            or not workspace.parts
            or workspace.is_absolute()
            or run_dir.parts[-len(workspace.parts) :] != workspace.parts
        ):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise PoolError("The Desktop download scope does not belong to this run") from None
    return scope


def regular_receipt(info):
    if not stat.S_ISREG(info.st_mode) or is_reparse(info) or info.st_nlink != 1:
        raise PoolError("Invalid download receipt file")


def read_receipt(path):
    path = filesystem_path(path)
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    regular_receipt(info)
    descriptor = (
        open_regular(path)
        if WINDOWS
        else os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    )
    with os.fdopen(descriptor, "rb") as handle:
        opened = os.fstat(handle.fileno())
        regular_receipt(opened)
        if not os.path.samestat(info, opened):
            raise PoolError("Download receipt changed while opening it")
        raw = handle.read(RECEIPT_LIMIT + 1)
        current = path.lstat()
        # On Windows the descriptor and path APIs can report different metadata
        # timestamps. Compare both path snapshots using the same API.
        if (
            not os.path.samestat(info, current)
            or (info.st_size, info.st_mtime_ns, info.st_ctime_ns)
            != (current.st_size, current.st_mtime_ns, current.st_ctime_ns)
        ):
            raise PoolError("Download receipt changed while reading it")
    if len(raw) > RECEIPT_LIMIT:
        raise PoolError("Download receipt exceeds its size limit")
    result = json.loads(raw)
    if not isinstance(result, dict):
        raise PoolError("Invalid download receipt contents")
    return result


def check_worker(record):
    if record is not None and (
        not isinstance(record, dict)
        or type(record.get("pid")) is not int
        or not 0 < record["pid"] <= 4294967295
        or not isinstance(record.get("started"), str)
        or not record["started"]
        or (WINDOWS and (not isinstance(record.get("job"), str) or not record["job"]))
    ):
        raise PoolError("Cannot verify the registered download worker")


def worker_receipt(run_dir):
    receipt = read_receipt(run_dir / WORKER_RECEIPT)
    if receipt is not None:
        if (
            set(receipt) != {"version", "lease_id", "profile", "download"}
            or receipt["version"] != 1
            or not valid_id(receipt["lease_id"])
            or not valid_id(receipt["profile"])
        ):
            raise PoolError("Invalid download worker receipt")
        check_worker(receipt["download"])
    return receipt


def check_legacy(run_dir):
    reference = read_receipt(run_dir / REFERENCE)
    if reference is None:
        return False

    legacy_root = browser_configuration().legacy_root
    message = (
        "Cannot confirm older download cleanup. Close its Desktop and worker, then retry recovery."
    )
    if (
        legacy_root is None
        or set(reference) != {"pool", "slot", "lease_id", "protocol"}
        or reference["protocol"] != "desktop-profile-v1"
        or type(reference["slot"]) is not int
        or reference["slot"] != DOWNLOAD_PROFILE_SLOT
        or not valid_id(reference["lease_id"])
        or not isinstance(reference["pool"], str)
        or not Path(reference["pool"]).is_absolute()
    ):
        raise PoolError(message)
    root = filesystem_path(legacy_root)
    slot = root / "slot-1"
    for directory in (root.parent, root, slot):
        info = directory.lstat()
        if (
            not stat.S_ISDIR(info.st_mode)
            or is_reparse(info)
            or (not WINDOWS and info.st_mode & 0o077)
        ):
            raise PoolError(message)
    if filesystem_path(reference["pool"]) != filesystem_path(root.resolve(strict=True)):
        raise PoolError(message)
    lock_path = slot / "execution.lock"
    regular_receipt(lock_path.lstat())
    # Windows byte-range locks need a writable handle. This opens the existing
    # file without creating or modifying any legacy data.
    descriptor = os.open(
        lock_path, os.O_RDWR | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    )
    try:
        regular_receipt(os.fstat(descriptor))
        if not os.path.samestat(os.fstat(descriptor), lock_path.lstat()):
            raise PoolError(message)
        lock_file(descriptor, blocking=False)
        state = read_receipt(slot / "state.json")
        if (
            state is None
            or set(state)
            != {"version", "slot", "lease_id", "run_dir", "phase", "download", "pool_owner"}
            or state["version"] != 1
            or type(state["slot"]) is not int
            or state["slot"] != DOWNLOAD_PROFILE_SLOT
            or not valid_id(state["pool_owner"])
            or state["lease_id"] != reference["lease_id"]
            or state["run_dir"] != str(run_dir)
            or state["phase"] not in (
                "allocated", "starting_download", "running", "waiting_user", "cleaning", "needs_cleanup"
            )
        ):
            raise PoolError(message)
        worker = state["download"]
        check_worker(worker)
        if worker is not None and worker_active(worker):
            raise PoolError(message)
        return True
    finally:
        os.close(descriptor)


def prepare_download(run_dir):
    # Call under run_lock so an interrupted adapter cannot overlap its recovery.
    if worker_receipt(run_dir) is not None:
        raise PoolError("Previous download cleanup is pending. Run embedded.py abandon for this run first.")
    check_legacy(run_dir)
    return EmbeddedLease(run_dir, browser_configuration())


class EmbeddedLease(DownloadProcess):
    def __init__(self, run_dir, configuration, receipt=None):
        if configuration.legacy_root is None:
            raise PoolError("The Desktop download profile is unavailable")
        profile_path = os.fsencode(os.path.normcase(configuration.legacy_root))
        profile = hashlib.sha256(profile_path).hexdigest()[:32]
        if receipt is not None and receipt["profile"] != profile:
            raise PoolError("Download cleanup requires the original Desktop profile")
        super().__init__(
            run_dir,
            receipt or {"version": 1, "lease_id": uuid.uuid4().hex, "profile": profile, "download": None},
        )
        self.configuration = configuration
        self._reader = None
        self.registered = receipt is not None

    def request(self, action, **payload):
        return browser_request(
            action, self.state["lease_id"], configuration=self.configuration, **payload
        )

    def save(self, **changes):
        if self.registered and "download" in changes:
            fields = {key: self.state[key] for key in ("version", "lease_id", "profile")}
            fields["download"] = changes["download"]
            atomic_write_json(self.run_dir / WORKER_RECEIPT, fields)
        self.state.update(changes)

    def ensure_browser(self, timeout=15, on_wait=None):
        if not math.isfinite(timeout) or timeout <= 0:
            raise PoolError("Embedded browser startup timeout must be positive and finite")
        while True:
            token = STARTUP_DEADLINE.set(time.monotonic() + timeout)
            try:
                self._connect()
                request_timeout()
                return
            except BrowserBusy:
                if on_wait is None:
                    raise
            finally:
                STARTUP_DEADLINE.reset(token)
            on_wait()
            time.sleep(0.25)

    def _connect(self):
        scope = checked_scope(self.run_dir)
        if not self.registered:
            self.registered = True
            self.save(download=None)
        result = self.request("acquire", slot=DOWNLOAD_PROFILE_SLOT, scope=scope)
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
                        if papers is UNKNOWN_LOGIN_GROUP:
                            raise PoolError(
                                "Cannot verify the institutional login group size; stopped "
                                "without sending a login answer. Retry the download."
                            )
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
                    result = self.request("ping", interaction=interaction, prompt=prompt)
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
        self.request("ping")
        return self.endpoint

    def release(self):
        if not self.registered:
            return
        self.stop_download()
        for child in self.children:
            child.wait(timeout=2)
        self.request("release")
        filesystem_path(self.run_dir / WORKER_RECEIPT).unlink(missing_ok=True)
        self.registered = False

    def stop_download(self):
        record = self.state.get("download")
        if record:
            stop_process(record)
            self.save(download=None)
        if self._reader is not None:
            self._reader.join(timeout=REQUEST_TIMEOUT)
            if self._reader.is_alive():
                raise PoolError("Embedded download output did not finish")

def abandon(run_dir):
    receipt = worker_receipt(run_dir)
    if receipt is not None:
        checked_scope(run_dir)
        EmbeddedLease(run_dir, browser_configuration(), receipt).release()
    legacy = check_legacy(run_dir)
    return {"browser_pool_released": True, "had_lease": receipt is not None or legacy}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["status", "abandon"])
    parser.add_argument("--run-dir", type=Path, required=True)
    arguments = parser.parse_args()
    try:
        run_dir = arguments.run_dir.resolve()
        if not filesystem_path(run_dir).is_dir():
            raise PoolError("Expected an existing --run-dir")
        with cancellation_signals(), run_lock(run_dir, blocking=False):
            result = (
                abandon(run_dir)
                if arguments.command == "abandon"
                else {
                    "cleanup_pending": worker_receipt(run_dir) is not None,
                    "legacy_reference": read_receipt(run_dir / REFERENCE) is not None,
                }
            )
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (OSError, ValueError, ChildProcessCancelled) as error:
        print(f"embedded browser: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
