"""Classify document navigation and the optional PDF tool lifecycle."""

import json

STAGES = (("targeted", ["--config", "e2e/evaluation.config.ts", "pdf-switch.targeted.ts"]),)
CONTROLS = {}
JUDGE_CRITERIA = None


def receipt(packet):
    try:
        envelope = json.loads(packet["raw"])
        result = json.loads(envelope["content"][0]["text"])
    except (KeyError, IndexError, TypeError, ValueError):
        return {}
    return result if isinstance(result, dict) else {}


def classify(directory, read):
    scope = read(directory, "identity.json").get("scope")
    start = read(directory, "start.json")
    documents = start.get("documents", {})
    attachments = start.get("attachments", {})
    missing = not start.get("project") or scope not in ("functional", "tool-acceptance")
    if attachments.get("a") and attachments["a"] == attachments.get("b"):
        return "FAIL"
    for key, page in (("a", 8), ("b", 2)):
        step = read(directory, f"{key}-navigation.json")
        actual = step.get("receipt")
        expected = step.get("expected", {})
        if not isinstance(actual, dict) or actual.get("status") not in (None, "completed"):
            missing = True
            continue
        if any(field in actual and actual[field] != value for field, value in expected.items()):
            return "FAIL"
        attachment = attachments.get(key)
        if not attachment or not documents.get(key) or not actual.get("ref_id"):
            missing = True
        elif documents[key] != f"{actual['ref_id']}:attachment:{attachment}":
            return "FAIL"
        required = {
            "attachment_id": attachment,
            "projectId": start.get("project"),
            "status": "completed",
            "view": "pdf",
            "page": page,
        }
        for field, value in required.items():
            if actual.get(field) is None or value is None:
                missing = True
            elif actual[field] != value:
                return "FAIL"

    observations = [("a", "a", 8), ("b", "b", 2)]
    if scope == "tool-acceptance":
        stale = receipt(read(directory, "stale.json"))
        if stale.get("status") == "completed":
            return "FAIL"
        if stale.get("status") != "failed" or stale.get("error") not in (
            "context_changed",
            "tool_unavailable",
        ):
            missing = True
        fresh = receipt(read(directory, "fresh.json"))
        if fresh.get("status") != "completed":
            missing = True
        else:
            for field, value in (("view", "pdf"), ("page", 1)):
                if field not in fresh:
                    missing = True
                elif fresh[field] != value:
                    return "FAIL"
        observations.extend(
            [
                ("b-after-stale", "b", 2),
                ("a-after-stale", "a", 8),
                ("b-before-fresh", "b", 2),
                ("b-after-fresh", "b", 1),
                ("a-after-fresh", "a", 8),
            ]
        )
        closed = read(directory, "closed-tools.json")
        inventory = closed.get("inventory") if isinstance(closed, dict) else None
        if not isinstance(inventory, list):
            missing = True
        elif "go_to_pdf_page" in inventory:
            return "FAIL"

    for step, key, page in observations:
        body = read(directory, f"{step}-body.json")
        if not body.get("documentId") or not documents.get(key):
            missing = True
        elif body["documentId"] != documents[key]:
            return "FAIL"
        if body.get("currentPage") is None:
            missing = True
        elif body["currentPage"] != str(page):
            return "FAIL"
        ratio = body.get("ratio")
        if body.get("page") != page or type(ratio) not in (float, int):
            missing = True
        elif ratio == 0:
            return "FAIL"
        if not (directory / f"{step}.png").is_file():
            missing = True
    return "INSUFFICIENT" if missing else "PASS"
