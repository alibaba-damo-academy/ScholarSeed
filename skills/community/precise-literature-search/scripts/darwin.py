"""Inspect owned macOS process groups without a system-wide process listing."""

from __future__ import annotations

import ctypes
import errno

PROC_PIDTBSDINFO = 3
MAXCOMLEN = 16
SZOMB = 5
GROUP_BUFFER_START = 16
MICROSECONDS_PER_SECOND = 1_000_000


class BSDInfo(ctypes.Structure):
    """Darwin SDK's proc_bsdinfo ABI (sys/proc_info.h)."""

    _fields_ = [
        ("flags", ctypes.c_uint32),
        ("status", ctypes.c_uint32),
        ("exit_status", ctypes.c_uint32),
        ("pid", ctypes.c_uint32),
        ("parent", ctypes.c_uint32),
        ("credentials", ctypes.c_uint32 * 6),
        ("reserved", ctypes.c_uint32),
        ("command", ctypes.c_char * MAXCOMLEN),
        ("name", ctypes.c_char * (2 * MAXCOMLEN)),
        ("open_files", ctypes.c_uint32),
        ("group", ctypes.c_uint32),
        ("job_control", ctypes.c_uint32),
        ("tty_device", ctypes.c_uint32),
        ("tty_group", ctypes.c_uint32),
        ("nice", ctypes.c_int32),
        ("start_seconds", ctypes.c_uint64),
        ("start_microseconds", ctypes.c_uint64),
    ]


_libproc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
_pid_info = _libproc.proc_pidinfo
_pid_info.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int)
_pid_info.restype = ctypes.c_int
_group_pids = _libproc.proc_listpgrppids
_group_pids.argtypes = (ctypes.c_int, ctypes.c_void_p, ctypes.c_int)
_group_pids.restype = ctypes.c_int


def _read(pid: int) -> BSDInfo | None:
    info = BSDInfo()
    size = ctypes.sizeof(info)
    ctypes.set_errno(0)
    count = _pid_info(pid, PROC_PIDTBSDINFO, 0, ctypes.byref(info), size)
    if count == size:
        if info.pid != pid:
            raise OSError(errno.EIO, "Unexpected PID in process information")
        return info
    error = ctypes.get_errno()
    if not count and error == errno.ESRCH:
        return None
    raise OSError(error or errno.EIO, "Cannot inspect owned process")


def process_identity(pid: int) -> str | None:
    info = _read(pid)
    if info is None or info.status == SZOMB or info.group != pid:
        return None
    if not info.start_seconds or info.start_microseconds >= MICROSECONDS_PER_SECOND:
        raise OSError(errno.EIO, "Invalid process start time")
    return f"darwin:{info.start_seconds}:{info.start_microseconds}"


def group_members(group: int) -> list[int]:
    capacity = GROUP_BUFFER_START
    while True:
        pids = (ctypes.c_int * capacity)()
        ctypes.set_errno(0)
        count = _group_pids(group, pids, ctypes.sizeof(pids))
        error = ctypes.get_errno()
        if count < 0 or error:
            if error == errno.ESRCH:
                return []
            raise OSError(error or errno.EIO, "Cannot inspect owned process group")
        if count < capacity:
            return [
                pid
                for pid in pids[:count]
                if (info := _read(pid)) is not None and info.group == group and info.status != SZOMB
            ]
        capacity *= 2
