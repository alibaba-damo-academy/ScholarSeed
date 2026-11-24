"""Verify the observed PDF objects, page transitions and tool lifecycle."""

STAGES = (("targeted", ["--config", "e2e/evaluation.config.ts", "pdf-switch.targeted.ts"]),)
CONTROLS = {}
JUDGE_CRITERIA = None


def classify(directory, read):
    for key in ("a", "b"):
        step = read(directory, f"{key}-navigation.json")
        if step:
            expected, receipt = step["expected"], step["receipt"]
            if not isinstance(receipt, dict):
                return "INSUFFICIENT"
            if any(
                field in receipt and receipt[field] != value for field, value in expected.items()
            ):
                return "FAIL"
            if not all(field in receipt for field in expected):
                return "INSUFFICIENT"
    viewport = read(directory, "viewport.json")
    key = viewport.get("key")
    if key in ("a", "b") and viewport.get("ratio") == 0:
        receipt = viewport.get("receipt", {})
        target = viewport.get("target", {})
        project = viewport.get("project")
        attachment = target.get("attachment_id")
        if (
            project
            and attachment
            and receipt.get("projectId") == project
            and receipt.get("attachment_id") == attachment
            and receipt.get("status") == "completed"
            and receipt.get("page") == {"a": 8, "b": 2}[key]
        ):
            return "FAIL"
    start = read(directory, "start.json")
    end = read(directory, "terminal.json")
    if not start.get("project") or not all(start.get(key) for key in ("a", "b")):
        return "INSUFFICIENT"
    if start["a"] == start["b"]:
        return "FAIL"
    for key, page in (("a", 8), ("b", 2)):
        result = end.get(key, {})
        expected = {"attachment_id": start[key], "projectId": start["project"], "page": page}
        for field, value in expected.items():
            if field not in result:
                return "INSUFFICIENT"
            if result[field] != value:
                return "FAIL"
    flags = ("staleRejected", "bUnchanged", "aUnchanged", "withdrawn")
    if any(end.get(key) is False for key in flags):
        return "FAIL"
    if not all(end.get(key) is True for key in flags):
        return "INSUFFICIENT"
    return (
        "PASS"
        if all((directory / f"{key}.png").is_file() for key in ("a", "b", "after"))
        else "INSUFFICIENT"
    )
