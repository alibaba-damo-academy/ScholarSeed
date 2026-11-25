"""Redact private browser capabilities before logs or reports leave the worker."""

from __future__ import annotations

import codecs
import re
from urllib.parse import urlsplit

REPLACEMENT = "[embedded-browser]"
CHUNK_BYTES = 4096


class TerminalText:
    """Discard terminal controls across chunk boundaries without buffering their payloads."""

    def __init__(self):
        self.state = "text"

    def feed(self, text):
        visible = []
        for char in text:
            if self.state in ("string", "string_escape"):
                if char in ("\a", "\x9c") or (self.state == "string_escape" and char == "\\"):
                    self.state = "text"
                else:
                    self.state = "string_escape" if char == "\x1b" else "string"
            elif char == "\x1b":
                self.state = "escape"
            elif char == "\x9b" or (self.state == "escape" and char == "["):
                self.state = "csi"
            elif char in "\x90\x98\x9d\x9e\x9f" or (self.state == "escape" and char in "PX]^_"):
                self.state = "string"
            elif self.state == "csi":
                if "@" <= char <= "~":
                    self.state = "text"
            elif self.state == "escape":
                if not " " <= char <= "/":
                    self.state = "text"
            elif not "\x80" <= char <= "\x9f":
                visible.append(char)
        return "".join(visible)


def token_pattern(endpoint):
    token = urlsplit(endpoint).path.rsplit("/", 1)[-1]
    if not token:
        raise ValueError("Missing browser capability")
    return token, re.compile(r"\s*".join(re.escape(character) for character in token))


def redact_text(value, endpoint):
    return redact_json(value, endpoint)


def redact_stream(stream, output, endpoint, observe=None):
    token, pattern = token_pattern(endpoint)
    pending = ""
    terminal = TerminalText()
    decoder = codecs.getincrementaldecoder("utf-8")("replace")

    def emit(text):
        if text:
            clean = text.encode("utf-8")
            output.write(clean)
            output.flush()
            if observe is not None:
                observe(clean)

    with stream:
        for raw in iter(lambda: stream.read1(CHUNK_BYTES), b""):
            pending = pattern.sub(REPLACEMENT, pending + terminal.feed(decoder.decode(raw)))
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
            emit(pending[:boundary])
            pending = pending[boundary:]
    emit(pattern.sub(REPLACEMENT, pending + terminal.feed(decoder.decode(b"", final=True))))


def redact_json(document, endpoint):
    _, pattern = token_pattern(endpoint)

    def clean(value):
        if isinstance(value, str):
            return pattern.sub(REPLACEMENT, TerminalText().feed(value).replace(endpoint, REPLACEMENT))
        if isinstance(value, dict):
            return {clean(key): clean(item) for key, item in value.items()}
        if isinstance(value, list):
            return [clean(item) for item in value]
        return value

    return clean(document)
