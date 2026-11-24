"""Run child commands so cancellation and timeouts terminate their process trees."""

from __future__ import annotations

import os
import signal
import subprocess
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterator, Sequence

from platform_support import WINDOWS, executable_command, utf8_environment

SIGNAL_INTERVAL_SECONDS = 0.1


class ChildProcessCancelled(Exception):
    """Raised after a host cancellation signal has been forwarded and reaped."""

    def __init__(self, signum: int) -> None:
        super().__init__(f"child process cancelled by signal {signum}")
        self.signum = signum


def _cancellation_signals() -> tuple[int, ...]:
    signals = (signal.SIGINT, signal.SIGTERM)
    return (*signals, signal.SIGBREAK) if WINDOWS else signals


@contextmanager
def cancellation_scope() -> Iterator[Callable[[], None]]:
    """Capture host signals on the main thread for commands started by worker threads."""
    cancelled_by = None
    previous_handlers: dict[int, Any] = {}

    def record(signum: int, _frame: Any) -> None:
        nonlocal cancelled_by
        if cancelled_by is None:
            cancelled_by = signum

    def check() -> None:
        if cancelled_by is not None:
            raise ChildProcessCancelled(cancelled_by)

    try:
        for signum in _cancellation_signals():
            previous_handlers[signum] = signal.signal(signum, record)
        yield check
    finally:
        for signum, handler in previous_handlers.items():
            signal.signal(signum, handler)


def _wait_with_signals(
    operation: Callable[..., Any],
    timeout: float | None,
    check_cancelled: Callable[[], None] | None = None,
) -> Any:
    """Check worker cancellation and allow SIGBREAK delivery without extending deadlines."""
    if not WINDOWS and check_cancelled is None:
        return operation(timeout=timeout)
    deadline = None if timeout is None else time.monotonic() + timeout
    while True:
        if check_cancelled is not None:
            check_cancelled()
        interval = (
            SIGNAL_INTERVAL_SECONDS
            if deadline is None
            else min(SIGNAL_INTERVAL_SECONDS, max(0, deadline - time.monotonic()))
        )
        try:
            return operation(timeout=interval)
        except subprocess.TimeoutExpired as exc:
            if deadline is not None and time.monotonic() >= deadline:
                exc.timeout = timeout
                raise


def wait_for_exit(process: subprocess.Popen[Any], timeout: float | None = None) -> int:
    return _wait_with_signals(process.wait, timeout)


def _signal_process_tree(process: subprocess.Popen[str], signum: int) -> None:
    if process.poll() is not None:
        return
    try:
        if os.name == "posix":
            os.killpg(process.pid, signum)
        elif signum == signal.SIGTERM or signum in (signal.SIGINT, signal.SIGBREAK):
            try:
                process.send_signal(signal.CTRL_BREAK_EVENT)
            except OSError:
                # GUI hosts may have no attached console. Job termination still
                # stops ordinary descendants; detached pool leases remain durable.
                from windows_support import stop_record

                stop_record(process._pls_record)
        else:
            from windows_support import stop_record

            stop_record(process._pls_record)
    except ProcessLookupError:
        return


def _reap_after_signal(
    process: subprocess.Popen[str], signum: int
) -> tuple[str | None, str | None]:
    _signal_process_tree(process, signum)
    try:
        return process.communicate(timeout=5)
    except subprocess.TimeoutExpired:
        _signal_process_tree(process, getattr(signal, "SIGKILL", 9))
        # Job termination must also close descendant pipe writers. Never turn a
        # failed Windows cleanup into another unbounded wait.
        return process.communicate(timeout=5) if WINDOWS else process.communicate()


def run_cancellable(
    command: Sequence[str],
    *,
    cwd: str | Path | None = None,
    text: bool = True,
    capture_output: bool = False,
    timeout: float | None = None,
    env: dict[str, str] | None = None,
    heartbeat: Callable[[float], None] | None = None,
    heartbeat_interval: float = 1.0,
    check_cancelled: Callable[[], None] | None = None,
) -> subprocess.CompletedProcess[str]:
    """Run a command in its own process group and forward SIGINT/SIGTERM."""
    if heartbeat is not None and heartbeat_interval <= 0:
        raise ValueError("heartbeat_interval must be positive")
    if check_cancelled is not None:
        check_cancelled()
    elif threading.current_thread() is not threading.main_thread():
        raise RuntimeError("worker commands require a main-thread cancellation scope")
    popen_kwargs: dict[str, Any] = {
        "cwd": str(cwd) if cwd is not None else None,
        "text": text,
        "env": utf8_environment(env),
        "start_new_session": os.name == "posix",
    }
    if text and WINDOWS:
        popen_kwargs["encoding"] = "utf-8"
    if capture_output:
        popen_kwargs.update(stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if WINDOWS:
        from windows_support import grant, start_worker

        process, record = start_worker(
            Path(__file__).with_name("windows_support.py"), "_command_worker", kwargs=popen_kwargs
        )
        process._pls_record = record
        try:
            grant(
                process,
                {
                    "command": executable_command(command),
                    "cwd": str(cwd) if cwd else None,
                    "env": env,
                },
            )
        except BaseException:
            from windows_support import stop_record

            process._pls_gate.close()
            stop_record(record)
            process.wait(timeout=5)
            raise
    else:
        process = subprocess.Popen(list(command), **popen_kwargs)
    previous_handlers: dict[int, Any] = {}
    heartbeat_stop = threading.Event()
    started = time.monotonic()

    def heartbeat_loop() -> None:
        while not heartbeat_stop.wait(heartbeat_interval):
            try:
                assert heartbeat is not None
                heartbeat(time.monotonic() - started)
            except Exception:
                return

    heartbeat_thread = None
    if heartbeat is not None:
        heartbeat_thread = threading.Thread(target=heartbeat_loop, daemon=True)
        heartbeat_thread.start()

    def forward(signum: int, _frame: Any) -> None:
        raise ChildProcessCancelled(signum)

    if check_cancelled is None:
        for signum in _cancellation_signals():
            previous_handlers[signum] = signal.signal(signum, forward)
    try:
        try:
            stdout, stderr = _wait_with_signals(process.communicate, timeout, check_cancelled)
        except ChildProcessCancelled as exc:
            _reap_after_signal(process, exc.signum)
            raise
        except subprocess.TimeoutExpired as exc:
            stdout, stderr = _reap_after_signal(process, signal.SIGTERM)
            exc.stdout = stdout
            exc.stderr = stderr
            raise
    finally:
        heartbeat_stop.set()
        if heartbeat_thread is not None:
            heartbeat_thread.join(timeout=max(heartbeat_interval * 2, 0.1))
        for signum, handler in previous_handlers.items():
            signal.signal(signum, handler)
    return subprocess.CompletedProcess(list(command), process.returncode, stdout, stderr)
