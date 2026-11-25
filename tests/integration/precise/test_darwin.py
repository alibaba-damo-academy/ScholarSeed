from __future__ import annotations

import ctypes
import os
import subprocess
import sys
import unittest
from unittest.mock import patch

if sys.platform == "darwin":
    import darwin
    from leases import PoolError, process_identity


@unittest.skipUnless(sys.platform == "darwin", "macOS process inspection")
class DarwinIdentityTests(unittest.TestCase):
    def test_enumerates_both_members_of_owned_group(self):
        wait_for_eof = [sys.executable, "-c", "import sys; sys.stdin.buffer.read()"]
        with (
            subprocess.Popen(wait_for_eof, stdin=subprocess.PIPE, process_group=0) as leader,
            subprocess.Popen(wait_for_eof, stdin=subprocess.PIPE, process_group=leader.pid) as peer,
        ):
            self.assertCountEqual(darwin.group_members(leader.pid), (leader.pid, peer.pid))

    def returned_info(self, returned_pid, seconds, microseconds):
        def fill(pid, flavor, argument, buffer, size):
            record = ctypes.cast(buffer, ctypes.POINTER(darwin.BSDInfo)).contents
            record.pid = returned_pid
            record.group = pid
            record.start_seconds = seconds
            record.start_microseconds = microseconds
            return size

        return patch.object(darwin, "_pid_info", side_effect=fill)

    def test_inconsistent_ownership_keeps_slot_reserved(self):
        pid = os.getpid()
        for fields in ((pid + 1, 1, 0), (pid, 0, 0), (pid, 1, 1_000_000)):
            with self.subTest(fields=fields), self.returned_info(*fields):
                with self.assertRaisesRegex(PoolError, "slot remains reserved"):
                    process_identity(pid)

    def test_integral_start_time_is_valid(self):
        pid = os.getpid()
        with self.returned_info(pid, 42, 0):
            self.assertEqual(process_identity(pid), "darwin:42:0")
