"""Summarize recorded evaluations without replaying a page or invoking a Judge."""

import argparse
import json
from pathlib import Path

from run import summarize

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    report = summarize(parser.parse_args().directory)
    print(json.dumps(report, indent=2))
    raise SystemExit(0 if report["status"] == "passed" else 1)
