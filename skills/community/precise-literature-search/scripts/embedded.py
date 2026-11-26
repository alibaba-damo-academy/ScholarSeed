"""Paper-dl browser leases backed by the running ScholarSeed Desktop."""

from __future__ import annotations

import argparse
import base64
import json
import math
import os
import stat
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path
from queue import Empty, SimpleQueue
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener

from interaction import LOGIN_INTERACTION, UNKNOWN_LOGIN_GROUP, LoginBudget
from io_utils import atomic_write_json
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
from platform_support import WINDOWS, is_reparse, open_regular_nofollow, private_directory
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
PROFILE_RECEIPT = "desktop-profile-v1"
PERSISTED_FIELDS = ("version", "slot", "lease_id", "run_dir", "phase", "download", "pool_owner")
POOL_STATE_LIMIT = 65536
REQUEST_TIMEOUT = 10
POOL_CHECK_TIMEOUT = 2
STARTUP_DEADLINE: ContextVar[float | None] = ContextVar("download_browser_startup_deadline", default=None)
POOL_CHECK_DEADLINE: ContextVar[float | None] = ContextVar(
    "download_browser_pool_check_deadline", default=None
)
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
    pool_root: Path
    owner: str


def owner_id(value):
    return (
        isinstance(value, str)
        and len(value) == 32
        and all(char in "0123456789abcdef" for char in value)
    )


def browser_configuration() -> BrowserConfiguration:
    try:
        configuration = json.loads(os.environ.get(SERVICE_ENV, ""))
        port, key = configuration["port"], configuration["key"]
        root, pool = Path(configuration["workRoot"]), Path(configuration["poolRoot"])
        owner = configuration["poolOwner"]
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError
        if (
            not isinstance(key, str)
            or len(key) != 64
            or any(char not in "0123456789abcdef" for char in key)
            or not root.is_absolute()
            or not pool.is_absolute()
            or not owner_id(owner)
        ):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise PoolError(
            "ScholarSeed embedded browser is unavailable; run this download inside Desktop"
        ) from None
    return BrowserConfiguration(port, key, root, pool, owner)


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
    message = "Embedded browser startup timed out"
    pool_deadline = POOL_CHECK_DEADLINE.get()
    if pool_deadline is not None and (deadline is None or pool_deadline < deadline):
        deadline = pool_deadline
        message = "Embedded browser pool ownership check timed out"
    if deadline is None:
        return REQUEST_TIMEOUT
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise PoolError(message)
    return remaining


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


class EmbeddedBrowserPool(LeasePool):
    abandon_command = "embedded.py abandon"
    other_pool_message = (
        "This Desktop cannot confirm that the recorded download lease and its workers stopped. "
        "If the original Desktop is still running, stop its adapter and abandon the run there. "
        "Otherwise leave this run and its locks intact; start a new task and authorize its papers again."
    )

    def __init__(self):
        self.configuration = browser_configuration()
        root = self.configuration.pool_root
        self.require_owner()
        if not root.is_dir():
            raise PoolError("Desktop profile lease storage is unavailable")
        private_directory(root)
        super().__init__(root)

    def request(self, action, identifier, **payload):
        return browser_request(action, identifier, configuration=self.configuration, **payload)

    def require_owner(self, scope=None):
        owner = self.configuration.owner
        result = self.request("owner", owner, **({"scope": scope} if scope is not None else {}))
        if result.get("poolOwner") != owner or result.get("poolRoot") != str(
            self.configuration.pool_root
        ):
            raise PoolError("Desktop no longer owns this profile lease generation")

    def acquire(self, run_dir, **options):
        self.require_owner()
        return super().acquire(run_dir, **options)

    def status(self):
        self.require_owner()
        return super().status()

    def prepare(self, run_dir):
        if self.root == run_dir or run_dir in self.root.parents:
            raise PoolError("Browser pool must stay outside the run directory")
        self.directory(self.root)

    @staticmethod
    def directory(path):
        info = path.lstat()
        if (
            not stat.S_ISDIR(info.st_mode)
            or is_reparse(info)
            or (not WINDOWS and info.st_mode & 0o077)
        ):
            raise PoolError("Invalid private Desktop lease directory")
        return info.st_dev, info.st_ino

    @staticmethod
    def regular(info):
        if not stat.S_ISREG(info.st_mode) or is_reparse(info) or info.st_nlink != 1:
            raise PoolError("Invalid Desktop lease file")

    def lock_handle(self, path):
        parent = self.directory(path.parent)
        try:
            self.regular(path.lstat())
        except FileNotFoundError:
            pass
        descriptor = os.open(
            path,
            os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0),
            0o600,
        )
        try:
            opened, located = os.fstat(descriptor), path.lstat()
            self.regular(opened)
            self.regular(located)
            if not os.path.samestat(opened, located) or self.directory(path.parent) != parent:
                raise PoolError("Desktop lease lock identity changed")
            return os.fdopen(descriptor, "r+")
        except BaseException:
            os.close(descriptor)
            raise

    def state(self, slot):
        path = self.state_path(slot)
        self.directory(self.root)
        try:
            parent = self.directory(path.parent)
            info = path.lstat()
        except FileNotFoundError:
            return None
        self.regular(info)
        expected = (info.st_mode, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        with os.fdopen(open_regular_nofollow(path, expected), "rb") as handle:
            self.regular(os.fstat(handle.fileno()))
            if self.directory(path.parent) != parent:
                raise PoolError("Desktop lease directory identity changed")
            raw = handle.read(POOL_STATE_LIMIT + 1)
        if len(raw) > POOL_STATE_LIMIT:
            raise PoolError("Desktop lease state exceeds its size limit")
        state = json.loads(raw)
        if (
            not isinstance(state, dict)
            or set(state) != set(PERSISTED_FIELDS)
            or state["version"] != 1
            or type(state["slot"]) is not int
            or state["slot"] != slot
            or not owner_id(state["lease_id"])
            or not owner_id(state["pool_owner"])
        ):
            raise PoolError(self.other_pool_message)
        return state

    @contextmanager
    def locked(self):
        self.require_owner()
        with super().locked():
            token = POOL_CHECK_DEADLINE.set(time.monotonic() + POOL_CHECK_TIMEOUT)
            try:
                self.require_owner()
                yield
            finally:
                POOL_CHECK_DEADLINE.reset(token)

    def state_fields(self, slot):
        return {"pool_owner": self.configuration.owner}

    def reference_fields(self):
        return {"protocol": PROFILE_RECEIPT}

    def write_state(self, state):
        saved = {key: state[key] for key in PERSISTED_FIELDS}
        atomic_write_json(self.state_path(state["slot"]), saved)

    def resume_state(self, state, run_dir, ref, maintenance, allow_handoff):
        if ref is not None and (
            ref.get("protocol") != PROFILE_RECEIPT
            or set(ref) != {"pool", "slot", "lease_id", "protocol"}
        ):
            raise PoolError(self.other_pool_message)
        record = state["download"]
        if record is not None:
            if (
                not isinstance(record, dict)
                or type(record.get("pid")) is not int
                or record["pid"] <= 0
                or not isinstance(record.get("started"), str)
                or not record["started"]
                or (WINDOWS and (not isinstance(record.get("job"), str) or not record["job"]))
            ):
                raise PoolError(
                    "Cannot verify the registered download worker; the lease stays reserved"
                )
            if not maintenance:
                raise PoolError("A registered download worker requires explicit abandonment")
        if state["pool_owner"] != self.configuration.owner:
            if not allow_handoff:
                raise PoolError("Previous Desktop generation requires explicit recovery")
            self.require_owner(checked_scope(run_dir))
            state = {**state, "pool_owner": self.configuration.owner}
        return state

    def create_lease(self, run_dir, state, handle):
        return EmbeddedLease(self, run_dir, state, handle)

    def unavailable_slots(self, run_dir, existing_only):
        return set(range(DOWNLOAD_PROFILE_SLOT + 1, CAPACITY + 1))


class EmbeddedLease(ProcessLease):
    def __init__(self, *args):
        super().__init__(*args)
        self._reader = None

    def require_current(self):
        if self.handle.closed:
            raise PoolError("Browser execution lock is no longer held")
        self.pool.require_owner()

    def ensure_browser(self, timeout=15):
        if not math.isfinite(timeout) or timeout <= 0:
            raise PoolError("Embedded browser startup timeout must be positive and finite")
        token = STARTUP_DEADLINE.set(time.monotonic() + timeout)
        try:
            self._connect()
            request_timeout()
        finally:
            STARTUP_DEADLINE.reset(token)

    def _connect(self):
        self.require_current()
        scope = checked_scope(self.run_dir)
        result = self.pool.request(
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
                    result = self.pool.request(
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
        self.require_current()
        self.pool.request("ping", self.state["lease_id"])
        return self.endpoint

    def release(self):
        self.stop_download()
        super().release()

    def stop_download(self):
        self.require_current()
        record = self.state.get("download")
        if record:
            stop_process(record)
            self.save(download=None)
        if self._reader is not None:
            self._reader.join(timeout=REQUEST_TIMEOUT)
            if self._reader.is_alive():
                raise PoolError("Embedded download output did not finish")

    def release_browser(self):
        self.require_current()
        self.pool.request("release", self.state["lease_id"])


def abandon(run_dir, *, allow_handoff=True):
    lease = EmbeddedBrowserPool().acquire(
        run_dir, existing_only=True, maintenance=True, allow_handoff=allow_handoff
    )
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
