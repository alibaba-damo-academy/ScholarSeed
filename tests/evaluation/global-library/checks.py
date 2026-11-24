"""Global library scenario contract for the evaluation controller."""

import shutil

STAGES = (
    ("automated", ["--project", "webmcp", "--grep", "WebMCP opens the literature view$"]),
    ("targeted", ["--config", "e2e/evaluation.config.ts", "global-library.targeted.ts"]),
)
JUDGE_CRITERIA = (
    "Independently judge LIT-GLOBAL-OPEN-01. Check the original screenshots and "
    "observations for Project Center start, completed global library navigation, and "
    "selected Literature Center with the All scope active, zero papers and import button. Return JSON "
    "with verdict PASS for proven criteria, FAIL for observed contradictions, or "
    "INSUFFICIENT for missing required evidence, and reasons. Use no tools.\n"
)

CONTROLS = {"wrong-page": "FAIL", "wrong-scope": "FAIL", "missing-terminal": "INSUFFICIENT"}


def classify(directory, read):
    start = read(directory, "start.json")
    receipt = read(directory, "receipt.json")
    terminal = read(directory, "terminal.json")
    observations = (
        (start.get("selected"), "home"),
        (receipt.get("scope"), "global"),
        (receipt.get("view"), "literature"),
        (receipt.get("status"), "completed"),
        (terminal.get("selected"), "activity-literature"),
        (terminal.get("scope"), "all"),
        (terminal.get("zeroCount"), True),
        (terminal.get("empty"), True),
        (terminal.get("importVisible"), True),
    )
    for actual, expected in observations:
        if actual is not None and type(actual) is type(expected) and actual != expected:
            return "FAIL"
    if any(type(actual) is not type(expected) for actual, expected in observations):
        return "INSUFFICIENT"
    evidence = ("before.png", "before.txt", "after.png", "after.txt")
    return "PASS" if all((directory / name).is_file() for name in evidence) else "INSUFFICIENT"


def prepare_control(out, case_dir):
    for name in (
        "identity.json",
        "instance.json",
        "choice.json",
        "start.json",
        "before.png",
        "before.txt",
        "receipt.json",
    ):
        shutil.copyfile(out / name, case_dir / name)
