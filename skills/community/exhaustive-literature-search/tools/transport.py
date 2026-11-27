"""Bounded HTTP capture. Persist response text before any provider parsing."""

import json
import math
import os
from pathlib import Path
import re
import socket
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

from settings import (
    BAILIAN_CREDENTIAL,
    DECISION_CREDENTIAL,
    JEV_CREDENTIAL,
    OPENALEX_CREDENTIAL,
    PAPERHUB_CREDENTIAL,
    PAPERHUB_ENDPOINT,
)
from state import file_lock

KEY_NAMES = (PAPERHUB_CREDENTIAL, DECISION_CREDENTIAL, OPENALEX_CREDENTIAL,
             BAILIAN_CREDENTIAL, JEV_CREDENTIAL)
SECRET_FIELDS = {"api_key", "access_token", "authorization"}
MAX_BODY_BYTES = 24 * 1024 * 1024
INTERVALS = {"paperhub": 0.4, "openalex": 0.2, "arxiv": 3.1}
RETRYABLE = {429, 500, 502, 503, 504}


def redact(value):
    text = str(value)
    for name in KEY_NAMES:
        secret = os.environ.get(name, "").strip()
        if secret:
            text = text.replace(secret, "[REDACTED]")
            text = text.replace(urllib.parse.quote(secret, safe=""), "[REDACTED]")
    return re.sub(r'(?i)(api_key|access_token|authorization)([\s"\x27:=]+)(?:Bearer[ \t]+)?[^\s"\x27&,}]+',
                  r'\1\2[REDACTED]', text)


def _redact_json(value, *, word_index=False):
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            positions = word_index and isinstance(item, list) and all(type(i) is int and i >= 0 for i in item)
            # OpenAlex abstract index keys are words and their values are integer positions.
            # generate by onesec-code-guardian skill
            result[redact(key)] = ("[REDACTED]" if key.casefold() in SECRET_FIELDS and not positions else
                                   _redact_json(item, word_index=key == "abstract_inverted_index"))
        return result
    if isinstance(value, list):
        return [_redact_json(item) for item in value]
    return redact(value) if isinstance(value, str) else value


def _redact_body(text, content_type):
    mime = content_type.partition(";")[0].strip().lower()
    if mime == "application/json" or mime.endswith("+json") or text.lstrip().startswith(("{", "[")):
        try:
            value = json.loads(text)
            redacted = _redact_json(value)
            return text if redacted == value else json.dumps(redacted, separators=(",", ":"))
        except (ValueError, RecursionError):
            # Preserve malformed responses as text for diagnostics.
            pass
    return redact(text)


def atomic_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         delete=False) as stream:
            temporary = stream.name
            json.dump(data, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary and os.path.exists(temporary):
            os.unlink(temporary)


def safe_batch_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,120}", value):
        raise ValueError("batch_id must contain only letters, digits, underscore or hyphen")
    return value


def credential(source):
    if source == "paperhub":
        return os.environ.get(PAPERHUB_CREDENTIAL, "").strip()
    return os.environ.get(OPENALEX_CREDENTIAL, "").strip() if source == "openalex" else ""


def validate_endpoint(source, url):
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError("source endpoint must be an HTTPS URL")
    if parsed.username or parsed.password or parsed.fragment:
        raise ValueError("source endpoint cannot contain credentials or fragments")
    if source == "openalex" and (parsed.scheme != "https" or parsed.netloc != "api.openalex.org"):
        raise ValueError("OpenAlex endpoint must be https://api.openalex.org")
    if source == "arxiv" and (parsed.scheme != "https" or parsed.netloc != "export.arxiv.org"):
        raise ValueError("arXiv endpoint must be https://export.arxiv.org")
    if source == "paperhub" and url != PAPERHUB_ENDPOINT:
        raise ValueError("PaperHub endpoint must be the ScholarSeed gateway")
    if source not in INTERVALS:
        raise ValueError("unsupported source")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _response_socket(response):
    # HTTPError adds an extra HTTPResponse wrapper around the normal fp/raw path.
    pending, seen = [response], set()
    while pending:
        current = pending.pop()
        if id(current) in seen or len(seen) > 12:
            continue
        seen.add(id(current))
        sock = getattr(current, "_sock", None)
        if sock is not None:
            return sock
        pending.extend(value for value in (getattr(current, "fp", None), getattr(current, "raw", None)) if value is not None)
    return None


def _read_response(response, deadline):
    chunks = []
    length = 0
    truncated = False
    read_error = None
    while True:
        remaining = deadline - time.time()
        if remaining <= 0:
            read_error = "budget_limit"
            truncated = True
            break
        try:
            sock = _response_socket(response)
            if sock is not None:
                sock.settimeout(max(0.01, min(30.0, remaining)))
            reader = getattr(response, "read1", response.read)
            chunk = reader(min(65536, MAX_BODY_BYTES + 1 - length))
        except (OSError, TimeoutError, socket.timeout):
            read_error = "response_read_error"
            truncated = True
            break
        if not chunk:
            break
        chunks.append(chunk)
        length += len(chunk)
        if length > MAX_BODY_BYTES:
            truncated = True
            read_error = "response_size_limit"
            break
    return b"".join(chunks).decode("utf-8", errors="replace"), truncated, read_error


def _open_once(spec, deadline):
    remaining = deadline - time.time()
    if remaining <= 0:
        return {"status": None, "body": "", "error_code": "budget_limit"}
    key = credential(spec["source"])
    if any(char in key for char in "\r\n\0"):
        return {"status": None, "body": "", "error_code": "invalid_credential"}
    headers = {"User-Agent": "exhaustive-literature-search/1.1", "Accept": spec.get("accept", "application/json")}
    if key:
        headers["Authorization"] = "Bearer " + key
    data = None
    if spec.get("json") is not None:
        data = json.dumps(spec["json"]).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(spec["url"], data=data, headers=headers, method=spec["method"])
    opener = urllib.request.build_opener(NoRedirect())
    started = time.monotonic()
    request_started_at = time.time()
    try:
        try:
            response = opener.open(request, timeout=max(0.01, min(30.0, remaining)))
        except urllib.error.HTTPError as error:
            response = error
        with response:
            text, truncated, read_error = _read_response(response, deadline)
            result = {"status": response.code, "body": _redact_body(text, response.headers.get("Content-Type", "")),
                      "headers": {name: redact(response.headers[name]) for name in
                                  ("Content-Type", "Retry-After", "X-RateLimit-Remaining",
                                   "X-RateLimit-Credits-Used", "X-RateLimit-Reset")
                                  if response.headers.get(name)},
                      "body_truncated": truncated}
            if read_error:
                result["error_code"] = read_error
    except (OSError, urllib.error.URLError, TimeoutError, ValueError) as error:
        # URLs, proxy credentials and bearer values can appear in exception text.
        result = {"status": None, "body": "", "error_code": "transport_error",
                  "error_type": type(error).__name__}
        reason = getattr(error, "reason", error)
        result["cause_type"] = type(reason).__name__
        number = getattr(reason, "errno", None)
        if isinstance(number, int):
            result["errno"] = number
    result["transport"] = "urllib"
    result["request_started_at_epoch"] = request_started_at
    result["proxy_mode"] = "inherit"
    result["elapsed_seconds"] = round(time.monotonic() - started, 4)
    return result


def capture(query, spec, raw_dir, batch_id, request_key, deadline, max_attempts=2):
    """Save one immutable operation journal, including every retry response."""
    safe_batch_id(batch_id)
    validate_endpoint(spec["source"], spec["url"])
    if not math.isfinite(deadline):
        raise ValueError("deadline must be finite")
    raw_dir = Path(raw_dir)
    raw_dir.mkdir(parents=True, exist_ok=True)
    path = raw_dir / (batch_id + ".json")
    if path.exists():
        with path.open(encoding="utf-8") as stream:
            previous = json.load(stream)
        if previous.get("request_key") != request_key:
            raise ValueError("batch_id already belongs to a different request")
        return previous, str(path)
    journal = {"format_version": 1, "batch_id": batch_id, "source": spec["source"],
               "query": query, "request_key": request_key, "request": spec,
               "created_at_epoch": time.time(), "attempts": [], "complete": False}
    atomic_json(path, journal)
    if spec["source"] == "paperhub" and not credential("paperhub"):
        journal.update(complete=True, error_code="auth_missing")
        atomic_json(path, journal)
        return journal, str(path)
    if spec["source"] == "openalex" and query.get("cursor") not in (None, "*") and not credential("openalex"):
        journal.update(complete=True, error_code="cursor_requires_key")
        atomic_json(path, journal)
        return journal, str(path)
    for attempt in range(max(1, min(3, int(max_attempts)))):
        pace_path = raw_dir / (".pace-" + spec["source"])
        lock = file_lock(str(pace_path) + ".lock", deadline=deadline)
        try:
            lock.__enter__()
        except TimeoutError:
            journal.update(complete=True, error_code="budget_limit")
            atomic_json(path, journal)
            return journal, str(path)
        try:
            response = _paced_request(pace_path, spec, deadline, attempt)
        finally:
            lock.__exit__(None, None, None)
        journal["attempts"].append(response)
        # The raw body is durable before source parsing or pool/cursor mutation.
        atomic_json(path, journal)
        permission_denied = response.get("errno") in {1, 13}
        retry = not permission_denied and (response.get("status") in RETRYABLE or response.get("error_code") == "transport_error")
        if not retry or attempt + 1 >= max_attempts:
            break
        try:
            delay = min(10.0, max(0.0, float(response.get("headers", {}).get("Retry-After", 1 + attempt))))
        except (ValueError, TypeError):
            delay = 1 + attempt
        if deadline - time.time() <= delay:
            journal["error_code"] = "budget_limit"
            break
        time.sleep(delay)
    journal["complete"] = True
    atomic_json(path, journal)
    return journal, str(path)


def _paced_request(pace_path, spec, deadline, attempt):
    with pace_path.open("a+", encoding="utf-8") as pace:
        pace.seek(0)
        try:
            previous_time = float(pace.read() or "0")
        except ValueError:
            previous_time = 0.0
        wait = max(0.0, INTERVALS[spec["source"]] - (time.time() - previous_time))
        if deadline - time.time() <= wait:
            return {"status": None, "body": "", "error_code": "budget_limit"}
        if wait:
            time.sleep(wait)
        pace.seek(0)
        pace.truncate()
        pace.write(str(time.time()))
        pace.flush()
        return _open_once(spec, deadline)
