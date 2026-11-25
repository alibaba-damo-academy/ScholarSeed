"""Project recognized paper-dl console events without interpreting outcomes."""

from __future__ import annotations

import re

CONSOLE_TAIL = 2048
LOGIN_INTERACTION = "Waiting for institutional login"
LOGIN_GROUP_SECONDS = 180.0
LOGIN_TOTAL_SECONDS = 600.0
UNKNOWN_LOGIN_GROUP = object()
EVENT = re.compile(
    r"(?P<captcha>CAPTCHA\s*/\s*bot challenge\s+detected|bot challenge on the PDF tab)"
    r"|(?P<assistance>^Institutional\s+login\s+assistance[ \t]*(?=\r?\n))"
    r"|(?P<group>^\[\d+/\d+\][ \t]+(?!doi:|url:|arxiv:)[^\r\n]*"
    r"(?:\r?\n(?![ \t]*(?:\r?$|\[\d+/\d+\]|Opening\b|Enter=))[^\r\n]*)*?"
    r"\((?P<count>[1-9]\d{0,14})\s+paper\(s\)\)[ \t]*(?=\r?\n))"
    r"|(?P<login>^Enter=login\s+complete,\s*retry\s+group;\s*n=Institute\s+no\s+access\s*"
    r"\(marks\s+whole\s+platform;\s*be\s+cautious\);\s*s=skip\s+group;\s*q=stop\s+login\s+assistance:)"
    r"|(?P<finish>Press\s+Enter\s+(?:alone\s+)?to\s+finish\.)"
    r"|(?P<stopped>Stopping institutional-login assistance)"
    r"|(?P<resumed>challenge\s+cleared|captcha still unsolved|Leaving \d+ paper\(s\)|Retrying\s+\[)"
    r"|(?P<paper>\[(?P<current>\d+)/(?P<total>\d+)\]\s*(?:doi|url|arxiv):)",
    re.IGNORECASE | re.MULTILINE,
)


class DownloadOutput:
    def __init__(self, publish, control=lambda _count: None):
        self._publish = publish
        self._control = control
        self._tail = ""
        self._interaction = None
        self._position = {}
        self._assistance = False
        self._group = None

    def feed(self, chunk: bytes) -> None:
        output = self._tail + chunk.decode("utf-8", errors="replace")
        consumed = 0
        while match := EVENT.search(output, consumed):
            consumed = match.end()
            if match["paper"]:
                current, total = int(match["current"]), int(match["total"])
                if not 1 <= current <= total:
                    continue
                self._position = {"current": current, "total": total, "completed": current - 1}
                self._interaction = None
                self._running()
            elif match["assistance"]:
                self._assistance = True
                self._group = None
            elif match["group"]:
                if self._assistance:
                    self._group = int(match["count"])
            elif match["finish"]:
                self._assistance = False
                self._group = None
                self._control(None)
            elif match["stopped"] or match["resumed"]:
                if match["stopped"]:
                    self._assistance = False
                self._group = None
                if self._interaction is not None:
                    self._interaction = None
                    self._running()
            else:
                action = "login" if match["login"] else "captcha"
                papers = self._group if action == "login" else None
                if action == "login":
                    if not self._assistance:
                        continue
                    self._group = None
                    if papers is None:
                        self._control(UNKNOWN_LOGIN_GROUP)
                        continue
                elif action == self._interaction:
                    continue
                self._interaction = action
                self._publish(
                    status="action_required",
                    activity=LOGIN_INTERACTION if papers else "Waiting for publisher interaction",
                    needs_user_action=True,
                    action=(
                        f"{papers} paper(s) need institutional login. Use the current side browser prompt to retry or skip this group."
                        if papers
                        else "Complete the verification in the side browser; the downloader checks it automatically."
                    ),
                    **self._position,
                )
                if papers:
                    self._control(papers)
        start = max(consumed, len(output) - CONSOLE_TAIL)
        self._tail = ("\0" if start and output[start - 1] != "\n" else "") + output[start:]

    def _running(self):
        self._publish(
            status="running",
            activity="Downloading papers",
            needs_user_action=False,
            **self._position,
        )


class LoginBudget:
    def __init__(
        self, started, execution, per_group=LOGIN_GROUP_SECONDS, total=LOGIN_TOTAL_SECONDS
    ):
        self.started = started
        self.execution = execution
        self.per_group = per_group
        self.total = total
        self.waited = 0.0
        self.pending = None

    def begin(self, now):
        self.pending = now

    def execution_expired(self, now):
        end = now if self.pending is None else self.pending
        return self.execution is not None and end - self.started - self.waited >= self.execution

    def command(self, now, choice):
        if self.pending is None:
            return None
        elapsed = now - self.pending
        if self.waited + elapsed >= self.total:
            command = "q\n"
        elif elapsed >= self.per_group or choice == "skip":
            command = "s\n"
        elif choice == "retry":
            command = "\n"
        else:
            return None
        self.pending = None
        self.waited += elapsed
        return command
