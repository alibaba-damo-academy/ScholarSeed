"""Persistent slot leases and owned downloader processes."""

from __future__ import annotations

import json
import os
import select
import signal
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import HTTPRedirectHandler

from filesystem import filesystem_path, path_exists
from interaction import DownloadOutput
from io_utils import atomic_write_json, atomic_write_text, read_json
from platform_support import (
    WINDOWS,
    executable_command,
    lock_file,
    private_directory,
    utf8_environment,
)
from process_control import ChildProcessCancelled, wait_for_exit
from progress import update_progress
from redact import redact_stream

if sys.platform == "darwin":
    from darwin import group_members as darwin_group_members
    from darwin import process_identity as darwin_identity

if WINDOWS:
    from windows_support import (
        active_count,
        grant,
    )
    from windows_support import process_identity as windows_identity
    from windows_support import (
        record_active,
        start_worker,
        stop_record,
        worker_request,
    )

CAPACITY = 3
DOWNLOAD_BROWSER_ENV = "SCHOLARSEED_DOWNLOAD_BROWSER"
DOWNLOAD_CLIENT_ENV = "SCHOLARSEED_DOWNLOAD_CLIENT"
REFERENCE = "downloads/browser-lease.json"
WORKER_READY_TIMEOUT = 15


class PoolError(ValueError):
    pass


@contextmanager
def cancellation_signals():
    def cancelled(signum, _frame):
        raise ChildProcessCancelled(signum)

    previous = {
        sig: signal.signal(sig, cancelled)
        for sig in (
            (signal.SIGINT, signal.SIGTERM, signal.SIGBREAK)
            if WINDOWS
            else (signal.SIGINT, signal.SIGTERM)
        )
    }
    try:
        yield
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


@contextmanager
def run_lock(run_dir, *, blocking=True):
    path = filesystem_path(Path(run_dir) / "downloads/.paid-download.lock")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+") as handle:
        try:
            lock_file(handle, blocking=blocking)
        except BlockingIOError as exc:
            raise PoolError(
                "Run is executing; stop its adapter before abandoning its browser slot"
            ) from exc
        yield


def process_identity(pid):
    if WINDOWS:
        return windows_identity(pid)
    if sys.platform == "darwin":
        try:
            return darwin_identity(int(pid))
        except OSError as exc:
            raise PoolError("Cannot inspect process ownership; slot remains reserved") from exc
    # Include the worker's unique lease argument as well as start time; ps start
    # times alone have only second precision and are insufficient for PID reuse.
    result = subprocess.run(
        ["ps", "-p", str(int(pid)), "-o", "lstart=", "-o", "command="],
        text=True,
        capture_output=True,
    )
    if result.returncode not in (0, 1):
        raise PoolError("Cannot inspect process ownership; slot remains reserved")
    return result.stdout.strip() or None


def group_members(pgid):
    if sys.platform == "darwin":
        try:
            return darwin_group_members(int(pgid))
        except OSError as exc:
            raise PoolError("Cannot inspect process groups; slot remains reserved") from exc
    inspector = subprocess.Popen(
        ["ps", "-axo", "pid=,pgid=,stat="],
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    output, _ = inspector.communicate()
    if inspector.returncode:
        raise PoolError("Cannot inspect process groups; slot remains reserved")
    members = []
    for line in output.splitlines():
        pid, group, status = line.split()[:3]
        if int(group) == pgid and int(pid) != inspector.pid and not status.startswith("Z"):
            members.append(int(pid))
    return members


def stop_process(record, timeout=5):
    """Signal only a registered group whose leader still has its original identity."""
    if not record:
        return
    if WINDOWS:
        return stop_record(record, timeout)
    pid = record["pid"]
    for sig in (signal.SIGTERM, signal.SIGKILL):
        if not group_members(pid):
            return
        if process_identity(pid) != record["started"]:
            raise PoolError(
                "Process ownership cannot be verified; close the old processes manually and retry abandon"
            )
        try:
            os.killpg(pid, sig)
        except ProcessLookupError:
            pass
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not group_members(pid):
                return
            time.sleep(0.1)
    raise PoolError("Registered process group did not exit; slot remains reserved")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise PoolError("CDP redirect refused")


class LeasePool:
    abandon_command: str
    other_pool_message = (
        "Run belongs to a different browser pool; use its original pool configuration"
    )

    def __init__(self, root):
        self.root = Path(root).expanduser().resolve()

    def prepare(self, run_dir):
        if self.root == run_dir or run_dir in self.root.parents:
            raise PoolError("Browser pool must stay outside the run directory")
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        private_directory(self.root)

    def unavailable_slots(self, run_dir, existing_only):
        return set()

    def state_fields(self, slot):
        return {}

    def reference_fields(self):
        return {}

    def resume_state(self, state, run_dir, ref, maintenance, allow_handoff):
        return state

    def write_state(self, state):
        atomic_write_json(self.state_path(state["slot"]), state)

    def create_lease(self, run_dir, state, handle):
        raise NotImplementedError

    def lock_handle(self, path):
        return path.open("a+")

    @contextmanager
    def locked(self):
        with self.lock_handle(self.root / "pool.lock") as handle:
            lock_file(handle)
            yield

    def state_path(self, slot):
        return self.root / f"slot-{slot}" / "state.json"

    def state(self, slot):
        path = self.state_path(slot)
        if not path.exists():
            return None
        state = read_json(path)
        if not isinstance(state, dict) or state.get("version") != 1 or state.get("slot") != slot:
            raise PoolError(f"Invalid browser-pool state in slot {slot}; refusing allocation")
        return state

    def acquire(
        self, run_dir, *, existing_only=False, maintenance=False, on_wait=None, allow_handoff=True
    ):
        run_dir = Path(run_dir).resolve()
        if existing_only and not self.root.exists() and not path_exists(run_dir / REFERENCE):
            return None
        self.prepare(run_dir)
        ref_path = run_dir / REFERENCE
        while True:
            unavailable = self.unavailable_slots(run_dir, existing_only)
            with self.locked():
                ref = read_json(ref_path) if path_exists(ref_path) else None
                if ref is not None and (not isinstance(ref, dict) or not ref):
                    raise PoolError("Invalid browser lease reference; refusing allocation")
                if ref and ref.get("pool") != str(self.root):
                    raise PoolError(self.other_pool_message)
                states = [self.state(slot) for slot in range(1, CAPACITY + 1)]
                owned = next((s for s in states if s and s.get("run_dir") == str(run_dir)), None)
                if owned:
                    # The durable state is authoritative if the run reference write was interrupted.
                    if ref and (
                        ref.get("lease_id") != owned["lease_id"] or ref.get("slot") != owned["slot"]
                    ):
                        raise PoolError("Stale browser lease reference; refusing resume or release")
                    if not maintenance and owned["phase"] != "waiting_user":
                        raise PoolError(
                            f"Previous browser execution did not pause cleanly; run {self.abandon_command} first"
                        )
                    state = owned
                else:
                    if ref:
                        raise PoolError("Stale browser lease reference; refusing resume or release")
                    if existing_only:
                        return None
                    slot = next(
                        (i for i, s in enumerate(states, 1) if s is None and i not in unavailable),
                        None,
                    )
                    state = (
                        None
                        if slot is None
                        else {
                            "version": 1,
                            "slot": slot,
                            "lease_id": uuid.uuid4().hex,
                            "run_dir": str(run_dir),
                            "phase": "allocated",
                            "browser": None,
                            "download": None,
                            "endpoint": None,
                            **self.state_fields(slot),
                        }
                    )
                if state is not None:
                    slot_dir = self.root / f'slot-{state["slot"]}'
                    slot_dir.mkdir(exist_ok=True, mode=0o700)
                    handle = self.lock_handle(slot_dir / "execution.lock")
                    try:
                        lock_file(handle, blocking=False)
                    except BlockingIOError:
                        handle.close()
                        if owned:
                            raise PoolError(
                                "This browser slot is already executing; retry after it finishes"
                            )
                    else:
                        try:
                            if owned:
                                state = self.resume_state(
                                    state, run_dir, ref, maintenance, allow_handoff
                                )
                            self.write_state(state)
                            atomic_write_json(
                                ref_path,
                                {
                                    "pool": str(self.root),
                                    "slot": state["slot"],
                                    "lease_id": state["lease_id"],
                                    **self.reference_fields(),
                                },
                            )
                        except BaseException:
                            handle.close()
                            raise
                        return self.create_lease(run_dir, state, handle)
            if on_wait:
                on_wait()
            time.sleep(0.25)

    def status(self):
        if not self.root.exists():
            return []
        with self.locked():
            return [self.state(slot) for slot in range(1, CAPACITY + 1)]


class ProcessLease:
    def __init__(self, pool, run_dir, state, handle):
        self.pool, self.run_dir, self.state, self.handle = pool, run_dir, state, handle
        self.children = []

    @property
    def endpoint(self):
        return self.state.get("endpoint")

    def save(self, **changes):
        with self.pool.locked():
            if self.handle.closed:
                raise PoolError("Stale browser lease; execution lock is no longer held")
            current = self.pool.state(self.state["slot"])
            if not current or current["lease_id"] != self.state["lease_id"]:
                raise PoolError("Stale browser lease; refusing mutation")
            self.state.update(changes)
            self.pool.write_state(self.state)

    def worker_request(self, kind, command, cwd):
        request = {"command": command, "cwd": str(cwd) if cwd else None}
        if self.state.get("embedded_scratch"):
            request["embedded_scratch"] = self.state["embedded_scratch"]
        return request

    def release_browser(self):
        pass

    def worker_stdio(self, kind):
        if kind == "browser":
            return {
                "stdin": subprocess.DEVNULL,
                "stdout": subprocess.DEVNULL,
                "stderr": subprocess.DEVNULL,
            }
        if self.state.get("embedded_scratch"):
            return {
                "stdin": subprocess.PIPE,
                "stdout": subprocess.PIPE,
                "stderr": subprocess.STDOUT,
            }
        return {}

    def spawn(self, kind, command, cwd=None):
        if WINDOWS:
            return self.spawn_windows(kind, command, cwd)
        # No child is launched until ownership has been durably recorded. On EOF
        # (parent killed before granting the gate), the worker exits without work.
        self.save(phase=f"starting_{kind}")
        gate_read, gate_write = os.pipe()
        try:
            ready_read, ready_write = os.pipe()
        except BaseException:
            os.close(gate_read)
            os.close(gate_write)
            raise
        try:
            process = subprocess.Popen(
                [
                    sys.executable,
                    str(Path(__file__).resolve()),
                    "_worker",
                    str(gate_read),
                    str(ready_write),
                    self.state["lease_id"],
                ],
                text=True,
                encoding="utf-8",
                start_new_session=True,
                pass_fds=(gate_read, ready_write),
                **self.worker_stdio(kind),
            )
        except BaseException:
            os.close(gate_write)
            os.close(ready_read)
            raise
        finally:
            os.close(gate_read)
            os.close(ready_write)
        self.children.append(process)
        with os.fdopen(gate_write, "w") as gate, os.fdopen(ready_read, "rb", buffering=0) as ready:
            try:
                # macOS Python launchers can exec the framework interpreter
                # after Popen returns. Record identity only once our Python
                # worker has initialized and is waiting at the command gate.
                readable, _, _ = select.select([ready], [], [], WORKER_READY_TIMEOUT)
                if not readable:
                    raise PoolError("Managed worker initialization timed out before registration")
                if ready.read(6) != b"READY\n":
                    raise PoolError("Managed worker exited before initialization")
            except BaseException:
                # No command has been granted: this direct Popen child cannot
                # have launched Chrome/paper-dl. Reap only that child handle.
                process.terminate()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=2)
                raise
            started = process_identity(process.pid)
            if not started:
                raise PoolError("Managed process exited before registration")
            self.save(**{kind: {"pid": process.pid, "started": started}})
            request = self.worker_request(kind, command, cwd)
            gate.write(json.dumps(request) + "\n")
            gate.flush()
        return process

    def spawn_windows(self, kind, command, cwd=None):
        self.save(phase=f"starting_{kind}")
        options = {
            "text": True,
            "encoding": "utf-8",
            "env": utf8_environment(),
            **self.worker_stdio(kind),
        }
        process, record = start_worker(
            Path(__file__).resolve(), "_windows_worker", kwargs=options, breakaway=kind == "browser"
        )
        self.children.append(process)
        try:
            self.save(**{kind: record})
            request = self.worker_request(kind, executable_command(command), cwd)
            grant(process, request)
        except BaseException:
            process._pls_gate.close()
            stop_record(record)
            process.wait(timeout=5)
            raise
        return process

    def run_download(self, command, cwd=None, timeout=None):
        self.verify_browser()
        process = self.spawn("download", command, cwd)
        self.save(phase="running")
        returncode = self.wait_download(process, timeout)
        if WINDOWS:
            descendants = record_active(self.state["download"])
        else:
            descendants = bool(group_members(process.pid))
        if descendants:
            raise PoolError("Download descendants still exist; slot remains reserved")
        self.save(download=None)
        return subprocess.CompletedProcess(command, returncode)

    def wait_download(self, process, timeout):
        return wait_for_exit(process, timeout=timeout)

    def pause(self):
        if self.state.get("download"):
            raise PoolError("Cannot pause with an active download process")
        self.save(phase="waiting_user")

    def release(self):
        self.save(phase="cleaning")
        try:
            for kind in ("download", "browser"):
                stop_process(self.state.get(kind))
                self.save(**{kind: None})
            for child in self.children:
                child.wait(timeout=2)
            self.release_browser()
            # Delete the reference first. A crash in between is repaired from
            # the durable slot ownership; stale references never free a new lease.
            with self.pool.locked():
                current = self.pool.state(self.state["slot"])
                if not current or current["lease_id"] != self.state["lease_id"]:
                    raise PoolError("Stale browser lease; refusing release")
                reference = filesystem_path(self.run_dir / REFERENCE)
                if reference.is_symlink() or (
                    reference.exists()
                    and read_json(reference)
                    != {
                        "pool": str(self.pool.root),
                        "slot": self.state["slot"],
                        "lease_id": self.state["lease_id"],
                        **self.pool.reference_fields(),
                    }
                ):
                    raise PoolError("Stale browser lease reference; refusing release")
                reference.unlink(missing_ok=True)
                self.pool.state_path(self.state["slot"]).unlink()
        except BaseException:
            self.save(phase="needs_cleanup")
            raise

    def close(self):
        self.handle.close()


def record_browser_ready(stderr, ready_file, expected_port):
    """Keep only Chrome's own CDP announcement, discard all other stderr.

    Chrome writes DevToolsActivePort itself only with --remote-debugging-port=0.
    Nonzero ports retain the original interactive launch behavior. The owned
    child's stderr provides the same unguessable browser identity without
    trusting an unrelated process which may have raced to bind the port.
    """
    with stderr:
        while line := stderr.readline(65536):
            prefix = b"DevTools listening on "
            if not line.strip().startswith(prefix):
                continue
            try:
                url = urlparse(line.strip()[len(prefix) :].decode("ascii"))
                if (
                    url.scheme != "ws"
                    or url.hostname != "127.0.0.1"
                    or url.port != expected_port
                    or url.username
                    or url.password
                    or url.query
                    or url.fragment
                    or not url.path.startswith("/devtools/browser/")
                ):
                    continue
                atomic_write_text(Path(ready_file), f"{expected_port}\n{url.path}\n")
            except (UnicodeError, ValueError):
                continue


def embedded_output(stream, endpoint, run_dir, control):
    def publish(**event):
        try:
            update_progress(
                Path(run_dir),
                stage="download",
                **event,
                emit=lambda message: print(f"\n{message}", flush=True),
            )
        except (OSError, ValueError) as error:
            print(
                f"Download progress could not be recorded: {type(error).__name__}", file=sys.stderr
            )

    redact_stream(stream, sys.stdout.buffer, endpoint, DownloadOutput(publish, control).feed)


def child_environment(data):
    environment = utf8_environment()
    if data.get("embedded_scratch"):
        environment.pop(DOWNLOAD_BROWSER_ENV, None)
        environment.pop(DOWNLOAD_CLIENT_ENV, None)
        for name in ("TMPDIR", "TMP", "TEMP"):
            environment[name] = data["embedded_scratch"]
    return environment


def worker(gate_fd, ready_fd=None):
    if ready_fd is not None:
        with os.fdopen(ready_fd, "wb", buffering=0) as ready:
            ready.write(b"READY\n")
    with os.fdopen(gate_fd) as gate:
        line = gate.readline()
    if not line:
        return 0
    data = json.loads(line)
    # Caught signals revert to default in exec'd children. The supervisor stays
    # alive to prove group identity until all regular descendants have exited.
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: None)
    ready_file = data.get("ready_file")
    child = subprocess.Popen(
        data["command"],
        cwd=data["cwd"],
        stderr=subprocess.PIPE if ready_file else None,
        env=child_environment(data),
    )
    reader = None
    if ready_file:
        reader = threading.Thread(
            target=record_browser_ready, args=(child.stderr, ready_file, data["port"]), daemon=True
        )
        reader.start()
    result = child.wait()
    if reader:
        reader.join(timeout=2)
    while any(pid != os.getpid() for pid in group_members(os.getpgrp())):
        time.sleep(0.1)
    return result if result >= 0 else 128 - result


def windows_worker(name, port, token):
    # Keep the handle until process exit. Closing it explicitly would kill this
    # supervisor too and overwrite its successful exit status.
    job, data = worker_request(name, port, token)
    if data is None:
        return 0
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGBREAK):
        signal.signal(sig, lambda *_: None)
    ready_file = data.get("ready_file")
    child = subprocess.Popen(
        executable_command(data["command"]),
        cwd=data["cwd"],
        stderr=subprocess.PIPE if ready_file else None,
        env=child_environment(data),
    )
    reader = None
    if ready_file:
        reader = threading.Thread(
            target=record_browser_ready, args=(child.stderr, ready_file, data["port"]), daemon=True
        )
        reader.start()
    result = child.wait()
    if reader:
        reader.join(timeout=2)
    while active_count(job) > 1:
        time.sleep(0.1)
    return result


def main():
    if len(sys.argv) == 5 and sys.argv[1] == "_windows_worker":
        return windows_worker(*sys.argv[2:5])
    if len(sys.argv) == 5 and sys.argv[1] == "_worker":
        return worker(int(sys.argv[2]), int(sys.argv[3]))
    raise PoolError("Worker entry requires an owned process gate")


if __name__ == "__main__":
    raise SystemExit(main())
