"""Project recognized paper-dl console events without interpreting outcomes."""

from __future__ import annotations

import re

CONSOLE_TAIL = 2048
LOGIN_INTERACTION = "Waiting for institutional login"
LOGIN_GROUP_SECONDS = 180.0
LOGIN_TOTAL_SECONDS = 600.0
EVENT = re.compile(
    r"(?P<captcha>CAPTCHA\s*/\s*bot challenge\s+detected|bot challenge on the PDF tab)"
    r"|(?P<assistance>^Institutional login assistance\s*\r?$)"
    r"|(?P<group>^\[\d+/\d+\][ \t]+(?!doi:|url:|arxiv:)[^\r\n]{1,240}?"
    r"(?:\r?\n[^\r\n]{0,240}?){0,2}[ \t]*\((?P<count>[1-9]\d*)\s+paper\(s\)\)[ \t]*\r?$)"
    r"|(?P<login>Enter=login\s+complete,\s*retry\s+group;\s*n=Institute\s+no\s+access\s*"
    r"\(marks\s+whole\s+platform;\s*be\s+cautious\);\s*s=skip\s+group;\s*q=stop\s+login\s+assistance:)"
    r"|(?P<finish>Press\s+Enter\s+(?:alone\s+)?to\s+finish\.)"
    r"|(?P<resumed>challenge\s+cleared|captcha still unsolved|"
    r"Stopping institutional-login assistance|Leaving \d+ paper\(s\)|Retrying\s+\[)"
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
        remaining = self._tail + chunk.decode("utf-8", errors="replace")
        while match := EVENT.search(remaining):
            remaining = remaining[match.end() :]
            if match["paper"]:
                current, total = int(match["current"]), int(match["total"])
                if not 1 <= current <= total:
                    continue
                self._position = {"current": current, "total": total, "completed": current - 1}
                self._interaction = None
                self._running()
            elif match["assistance"]:
                self._assistance = True
            elif match["group"]:
                if self._assistance:
                    self._group = int(match["count"])
            elif match["finish"]:
                self._control(None)
            elif match["resumed"]:
                if self._interaction is not None:
                    self._interaction = None
                    self._running()
            else:
                action = "login" if match["login"] else "captcha"
                papers = self._group if action == "login" else None
                if (action == "login" and papers is None) or action == self._interaction:
                    continue
                self._group = None if action == "login" else self._group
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
        self._tail = remaining[-CONSOLE_TAIL:]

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
