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


def native_rejection(packet):
    result = receipt(packet)
    if result.get("status") == "completed":
        return "FAIL"
    if packet.get("entry") != "native-retained" or packet.get("tool") != "go_to_pdf_page":
        return "INSUFFICIENT"
    if "raw" in packet:
        if ("exception" not in packet and result.get("status") == "failed"
                and result.get("error") in ("context_changed", "tool_unavailable")):
            return "PASS"
        return "INSUFFICIENT"
    if (
        packet.get("exception") == {
            "type": "DOMException",
            "name": "InvalidStateError",
            "message": "Target frame is detached.",
        }
    ):
        return "PASS"
    return "INSUFFICIENT"


def bridge_rejection(packet):
    try:
        output = json.loads(packet["raw"])
        if not isinstance(output, str):
            return "INSUFFICIENT"
        _, marker, payload = output.partition("\nOutput:\n")
        result = json.loads(payload) if marker else None
    except (KeyError, TypeError, ValueError):
        return "INSUFFICIENT"
    if not isinstance(result, dict):
        return "INSUFFICIENT"
    if result.get("status") == "completed":
        return "FAIL"
    if (
        result.get("ok") is False
        and isinstance(result.get("request_id"), str)
        and result["request_id"]
        and result.get("status") == "failed"
        and result.get("error") in ("context_changed", "tool_unavailable")
    ):
        return "PASS"
    return "INSUFFICIENT"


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
        for filename, check in (
            ("stale.json", native_rejection),
            ("closed-invocation.json", native_rejection),
            ("bridge-stale.json", bridge_rejection),
            ("bridge-closed.json", bridge_rejection),
        ):
            verdict = check(read(directory, filename))
            if verdict == "FAIL":
                return "FAIL"
            missing |= verdict != "PASS"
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
        readers = read(directory, "closed-readers.json").get("count")
        if type(readers) is not int:
            missing = True
        elif readers != 0:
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
