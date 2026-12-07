"""Replay a recorded frozen tool-acceptance command twice without invoking a model."""

import argparse
import json
import shutil
import subprocess
import tempfile
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("identity", type=Path)
    args = parser.parse_args()
    identity = json.loads(args.identity.read_text())
    command = identity["replayArgs"].copy()
    if identity["scenario"] != "project-question" or identity["scope"] != "tool-acceptance":
        parser.error("Expected a project-question tool-acceptance identity")
    index = command.index("--question-evidence") + 1
    for _ in range(2):
        result = subprocess.run(command, capture_output=True, text=True, check=True)
        directory = Path(result.stdout.strip())
        summary = json.loads((directory / "summary.json").read_text())
        assert summary["status"] == "passed"
        assert summary["cases"]["wrong-facts"]["judge"] == "FAIL"
        print(directory, flush=True)
        command[index] = str(directory)
    with tempfile.TemporaryDirectory() as scratch:
        copy = Path(scratch) / "packet"
        shutil.copytree(directory, copy)
        command[index] = str(copy)
        decision = copy / "wrong-facts" / "original-judge" / "judge.json"
        decision.write_text('{"verdict":"PASS"}')
        for fault in ("checksum mismatch", "Incomplete question evidence"):
            result = subprocess.run(command, capture_output=True, text=True)
            assert result.returncode == 1
            error = json.loads((Path(result.stdout.strip()) / "runner-error.json").read_text())
            assert fault in error["error"], error
            decision.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
