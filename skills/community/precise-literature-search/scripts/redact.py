"""Redact private browser capabilities before logs or reports leave the worker."""

from __future__ import annotations

import codecs
import re
from urllib.parse import urlsplit

ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
REPLACEMENT = "[embedded-browser]"
CHUNK_BYTES = 4096
INCOMPLETE_ANSI = re.compile(r"\x1b(?:\[[0-9;]*)?$")


def token_pattern(endpoint):
    token = urlsplit(endpoint).path.rsplit("/", 1)[-1]
    if not token:
        raise ValueError("Missing browser capability")
    return token, re.compile(r"\s*".join(re.escape(character) for character in token))


def redact_text(value, endpoint):
    _token, pattern = token_pattern(endpoint)
    return pattern.sub(REPLACEMENT, ANSI.sub("", value).replace(endpoint, REPLACEMENT))


def redact_stream(stream, output, endpoint, observe=None):
    token, pattern = token_pattern(endpoint)
    pending = ""
    decoder = codecs.getincrementaldecoder("utf-8")("replace")
    with stream:
        for raw in iter(lambda: stream.read1(CHUNK_BYTES), b""):
            pending = ANSI.sub("", pending + decoder.decode(raw))
            incomplete = INCOMPLETE_ANSI.search(pending)
            escape = pending[incomplete.start() :] if incomplete else ""
            pending = pattern.sub(
                REPLACEMENT, pending[: incomplete.start()] if incomplete else pending
            )
            positions = [
                index for index, character in enumerate(pending) if not character.isspace()
            ]
            normalized = "".join(pending[index] for index in positions)
            retained = 0
            for length in range(min(len(token) - 1, len(normalized)), 0, -1):
                if normalized.endswith(token[:length]):
                    retained = length
                    break
            boundary = positions[-retained] if retained else len(pending)
            clean = pending[:boundary].encode("utf-8")
            output.write(clean)
            output.flush()
            if observe is not None:
                observe(clean)
            pending = pending[boundary:] + escape
    if pending:
        output.write(REPLACEMENT.encode("utf-8"))
        output.flush()
