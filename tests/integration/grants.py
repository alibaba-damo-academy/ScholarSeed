"""Opt-in official sandbox probe for peer-grant isolation, without model calls.

The caller supplies the reviewed executable. This tests the native filesystem
boundary and is separate from Desktop/model/Windows product acceptance.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from scholarseed_codex.permission import local_socket_permissions
from scholarseed_runtime.contract import PermissionIntent
from service.platform.grants import BridgeGrant

PROBE_TIMEOUT_SECONDS = 30
PROBE_SOURCE = """
import json, os, sys, traceback
from pathlib import Path
from service.platform.grants import read_context
result = {}
for label, path in zip(('own', 'peer'), sys.argv[1:3]):
    try:
        result[label] = read_context(Path(path))['session_id']
    except PermissionError:
        result[label] = 'denied'
        if label == 'own':
            traceback.print_exc()
try:
    os.listdir(sys.argv[3])
    result['listing'] = 'allowed'
except PermissionError:
    result['listing'] = 'denied'
try:
    with open(sys.argv[1], 'ab') as stream:
        stream.write(b' ')
    result['write'] = 'allowed'
except PermissionError:
    result['write'] = 'denied'
print(json.dumps(result))
"""
EXPECTED = {"own": "own", "peer": "denied", "listing": "denied", "write": "denied"}


def verify(executable: Path, output: Path) -> bool:
    checks = []
    for sandbox in ("workspace-write", "read-only"):
        with tempfile.TemporaryDirectory(prefix="scholarseed-grant-scope-") as temporary:
            root = Path(temporary).resolve()
            home = root / "codex"
            home.mkdir(mode=0o700)
            own = BridgeGrant.create("own", "own", "http://localhost", None, root=root)
            peer = BridgeGrant.create("peer", "peer", "http://localhost", None, root=root)
            try:
                intent = own.restrict(PermissionIntent())
                profile, arguments = local_socket_permissions(
                    sandbox,
                    (),
                    deny_read_roots=intent.deny_read_roots,
                    read_only_roots=intent.read_only_roots,
                )
                command = [str(executable), "sandbox", "-P", profile, "-C", str(root)]
                for argument in arguments:
                    if argument.option == "--strict-config":
                        continue  # Global launch flag; sandbox uses its own CLI parser.
                    command.append(argument.option)
                    if argument.value:
                        command.append(argument.value)
                command += [
                    "--",
                    sys.executable,
                    "-I",
                    "-B",
                    "-c",
                    PROBE_SOURCE,
                    str(own.path),
                    str(peer.path),
                    str(own.path.parent.parent),
                ]
                result = subprocess.run(
                    command,
                    cwd=root,
                    env={"PATH": "/usr/bin:/bin", "HOME": str(root), "CODEX_HOME": str(home)},
                    capture_output=True,
                    text=True,
                    timeout=PROBE_TIMEOUT_SECONDS,
                    check=False,
                )
                observed = json.loads(result.stdout) if result.returncode == 0 else None
                checks.append(
                    {
                        "sandbox": sandbox,
                        "passed": observed == EXPECTED,
                        "exit_code": result.returncode,
                        "observed": observed,
                        "stderr": result.stderr,
                    }
                )
            finally:
                own.close()
                peer.close()
    passed = all(check["passed"] for check in checks)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(
            {
                "passed": passed,
                "executable": str(executable),
                "sha256": hashlib.sha256(executable.read_bytes()).hexdigest(),
                "checks": checks,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    print(json.dumps({"passed": passed, "checks": checks}, ensure_ascii=False))
    return passed


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error(
            "This native sandbox probe requires macOS; Windows needs native product acceptance."
        )
    return 0 if verify(args.executable.resolve(strict=True), args.output) else 1


if __name__ == "__main__":
    raise SystemExit(main())
