#!/usr/bin/env scholarseed-skill-python
"""External browser pool and offline profile maintenance."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import ProxyHandler, build_opener

from filesystem import filesystem_path, path_exists
from io_utils import atomic_write_json
from leases import (
    CAPACITY,
    REFERENCE,
    LeasePool,
    NoRedirect,
    PoolError,
    ProcessLease,
    cancellation_signals,
    group_members,
    process_identity,
    record_browser_ready,
    run_lock,
    stop_process,
    windows_worker,
    worker,
)
from platform_support import WINDOWS, private_directory
from process_control import ChildProcessCancelled
from profile_template import (
    ProfileInUse,
    create_template,
    initialize_profile,
    require_offline,
    sanitize_profile,
)


def cdp_json(endpoint, path):
    # endpoint is constructed exclusively from a pool-owned DevToolsActivePort.
    opener = build_opener(ProxyHandler({}), NoRedirect())
    with opener.open(endpoint + path, timeout=1.5) as response:
        return json.loads(response.read(1024 * 1024))


def validate_config():
    for name in ("PAPER_DL_CDP_ENDPOINT", "PAPER_DL_CDP_PROFILE", "PAPER_DL_PROFILE"):
        if os.getenv(name):
            raise PoolError(
                f"Unset {name}: both download modes use the shared three-slot browser pool; use PAPER_DL_PROFILE_TEMPLATE for login templates"
            )
    if os.getenv("PAPER_DL_ZOTERO_MODE", "off") != "off":
        raise PoolError(
            "The browser-pool requires PAPER_DL_ZOTERO_MODE=off; Zotero concurrency is not supported"
        )
    if os.getenv("PAPER_DL_AUTO_LAUNCH_CHROME", "yes").lower() in {"0", "no", "false"}:
        raise PoolError("The browser pool owns browser startup; unset PAPER_DL_AUTO_LAUNCH_CHROME")


def chrome_executable():
    """Resolve the configured browser, otherwise Chrome first and Edge second."""
    configured = os.getenv("PAPER_DL_CHROME_EXECUTABLE")
    candidates = (
        [configured]
        if configured
        else [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            str(Path.home() / "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
            shutil.which("google-chrome"),
            shutil.which("google-chrome-stable"),
        ]
    )
    if WINDOWS and not configured:
        candidates = [
            str(Path(base) / vendor / "Application/chrome.exe")
            for key in ("LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)")
            if (base := os.getenv(key))
            for vendor in ("Google/Chrome",)
        ]
        candidates.append(shutil.which("chrome.exe"))
    if not configured:
        if WINDOWS:
            candidates.extend(
                str(Path(base) / "Microsoft/Edge/Application/msedge.exe")
                for key in ("LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)")
                if (base := os.getenv(key))
            )
            candidates.append(shutil.which("msedge.exe"))
            candidates.extend(
                str(Path(base) / "Chromium/Application/chrome.exe")
                for key in ("LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)")
                if (base := os.getenv(key))
            )
        else:
            candidates.extend(
                [
                    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                    str(
                        Path.home()
                        / "Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
                    ),
                    shutil.which("microsoft-edge"),
                    shutil.which("microsoft-edge-stable"),
                    shutil.which("chromium"),
                ]
            )
    for value in candidates:
        if value and Path(value).is_file() and os.access(value, os.X_OK):
            return str(Path(value).resolve())
    raise PoolError(
        "Browser executable not found; install Chrome or Edge and configure PAPER_DL_CHROME_EXECUTABLE or PATH"
    )


def browser_kind(executable):
    return (
        "edge"
        if Path(executable).name.lower()
        in {
            "msedge",
            "msedge.exe",
            "microsoft edge",
            "microsoft-edge",
            "microsoft-edge-stable",
        }
        else "chrome"
    )


class BrowserPool(LeasePool):
    abandon_command = "browser_pool.py abandon"

    def __init__(self, root=None):
        self.default_root = (Path.home() / ".paper-dl/browser-pool").resolve()
        super().__init__(root or os.getenv("PAPER_DL_BROWSER_POOL_DIR") or self.default_root)

    def profile_path(self, slot, browser="chrome"):
        if browser == "edge":
            return self.root / f"slot-{slot}" / "edge-profile"
        if self.root == self.default_root:
            if slot == 1:
                return Path.home() / ".paper-dl-cdp-profile"
            return Path.home() / ".paper-dl-cdp-profile-pool" / f"slot-{slot - 1}"
        # Preserve explicit pool overrides and their existing isolated profiles.
        return self.root / f"slot-{slot}" / "profile"

    def prepare(self, run_dir):
        paths = [self.root, *(self.profile_path(slot) for slot in range(1, CAPACITY + 1))]
        if any(path.resolve() == run_dir or run_dir in path.resolve().parents for path in paths):
            raise PoolError("Browser pool profiles must stay outside the run directory")
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            private_directory(self.root)
        except ValueError as exc:
            raise PoolError(str(exc)) from exc

    def unavailable_slots(self, run_dir, existing_only):
        if (
            self.root == self.default_root
            and not existing_only
            and not path_exists(run_dir / REFERENCE)
        ):
            try:
                require_offline(self.profile_path(1))
            except ProfileInUse:
                return {1}
        return set()

    def state_fields(self, slot):
        return {"profile": str(self.profile_path(slot).resolve())}

    def create_lease(self, run_dir, state, handle):
        return Lease(self, run_dir, state, handle)


class Lease(ProcessLease):
    def __init__(self, *args):
        super().__init__(*args)
        self.profile = Path(
            self.state.get("profile", self.pool.root / f'slot-{self.state["slot"]}' / "profile")
        )

    def worker_request(self, kind, command, cwd):
        request = super().worker_request(kind, command, cwd)
        if kind == "browser":
            request.update(
                ready_file=str(self.profile / "DevToolsActivePort"), port=self.state["port"]
            )
        return request

    def prepare_profile(self):
        # Check before touching Preferences/history, including for legacy
        # profiles which may be open outside this pool. Paused resumes skip it.
        require_offline(self.profile)
        initialize_profile(
            self.profile, self.pool.root, browser=self.state.get("browser_kind", "chrome")
        )
        self.profile.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.profile.mkdir(exist_ok=True, mode=0o700)
        if WINDOWS:
            private_directory(self.profile)
        # This profile is pool-owned. Keep cookies/login stores, discard only
        # session restoration and download/history databases between leases.
        sanitize_profile(self.profile)

    def verify_browser(self):
        record = self.state.get("browser")
        if not record or process_identity(record["pid"]) != record["started"]:
            raise PoolError(
                "Owned browser process is unavailable; abandon this lease before retrying"
            )
        active = (self.profile / "DevToolsActivePort").read_text().splitlines()
        port = int(active[0])
        if not 0 < port < 65536 or not active[1].startswith("/devtools/browser/"):
            raise PoolError("Invalid owned browser discovery record")
        if self.state.get("port") is not None and port != self.state["port"]:
            raise PoolError("Browser discovery port does not match this lease's reservation")
        endpoint = f"http://127.0.0.1:{port}"
        version = cdp_json(endpoint, "/json/version")
        websocket = urlparse(version.get("webSocketDebuggerUrl", ""))
        if (
            websocket.hostname != "127.0.0.1"
            or websocket.port != port
            or websocket.path != active[1]
        ):
            raise PoolError("CDP endpoint does not belong to the leased browser")
        if self.endpoint and self.endpoint != endpoint:
            raise PoolError("Owned browser endpoint changed unexpectedly")
        return endpoint

    def reserve_port(self):
        """Select a nonzero port while excluding other slots' startup reservations.

        The socket must be released before Chrome binds. If another process wins
        that race, Chrome must still announce its own matching CDP identity; we
        never trust a service merely because it responds on the reserved port.
        """
        with self.pool.locked():
            current = self.pool.state(self.state["slot"])
            if not current or current["lease_id"] != self.state["lease_id"]:
                raise PoolError("Stale browser lease; refusing port allocation")
            reserved = {
                state.get("port")
                for slot in range(1, CAPACITY + 1)
                if (state := self.pool.state(slot))
            }
            for _ in range(32):
                with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                    probe.bind(("127.0.0.1", 0))
                    port = probe.getsockname()[1]
                    if port in reserved:
                        continue
                    self.state["port"] = port
                    atomic_write_json(self.pool.state_path(self.state["slot"]), self.state)
                    return port
            raise PoolError("Could not reserve a distinct browser port")

    def ensure_browser(self, timeout=15):
        if self.state.get("browser"):
            endpoint = self.verify_browser()
            self.save(phase="running", endpoint=endpoint)
            return
        executable = self.state.get("browser_executable") or chrome_executable()
        kind = browser_kind(executable)
        if not self.state.get("browser_executable"):
            if kind == "edge":
                self.profile = self.pool.profile_path(self.state["slot"], kind).resolve()
            self.save(browser_executable=executable, browser_kind=kind, profile=str(self.profile))
        self.prepare_profile()
        port = self.reserve_port()
        process = self.spawn(
            "browser",
            [
                executable,
                "--remote-debugging-address=127.0.0.1",
                f"--remote-debugging-port={port}",
                f"--user-data-dir={self.profile}",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-session-crashed-bubble",
                "about:blank",
            ],
        )
        deadline = time.monotonic() + timeout
        last_error = "Browser startup timed out"
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise PoolError("Managed browser exited during startup")
            try:
                endpoint = self.verify_browser()
                pages = cdp_json(endpoint, "/json/list")
                if not isinstance(pages, list) or any(
                    page.get("type") == "page"
                    and page.get("url")
                    not in {"", "about:blank", "chrome://newtab/", "edge://newtab/"}
                    for page in pages
                ):
                    raise PoolError("Browser restored old pages; slot cannot start a new download")
                self.save(phase="running", endpoint=endpoint)
                return
            except (OSError, ValueError, IndexError) as exc:
                last_error = str(exc)
                time.sleep(0.2)
        raise PoolError(f"Owned browser did not become ready: {last_error}")


def abandon(run_dir):
    """Caller must hold the run lock; refuses to race an active slot executor."""
    lease = BrowserPool().acquire(run_dir, existing_only=True, maintenance=True)
    if lease:
        try:
            lease.release()
        finally:
            lease.close()
    return {"browser_pool_released": True, "had_lease": lease is not None}


def main():
    if WINDOWS and len(sys.argv) == 5 and sys.argv[1] == "_windows_worker":
        return windows_worker(*sys.argv[2:5])
    if len(sys.argv) == 5 and sys.argv[1] == "_worker":
        return worker(int(sys.argv[2]), int(sys.argv[3]))
    # Allow a parent already running the previous version to finish its spawn.
    if len(sys.argv) == 4 and sys.argv[1] == "_worker":
        return worker(int(sys.argv[2]))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["status", "abandon", "create-template"])
    parser.add_argument("--run-dir", type=Path)
    parser.add_argument(
        "--source-profile",
        type=Path,
        help="Closed Chrome or Edge user-data directory containing Default",
    )
    parser.add_argument(
        "--template-dir",
        type=Path,
        help="New output directory; defaults to pool/profile-template or pool/edge-profile-template",
    )
    parser.add_argument(
        "--browser",
        choices=["chrome", "edge"],
        default="chrome",
        help="Browser owning the source template (default: chrome)",
    )
    args = parser.parse_args()
    try:
        if args.command == "status":
            result = BrowserPool().status()
        elif args.command == "create-template":
            if args.source_profile is None:
                raise PoolError("create-template requires --source-profile")
            destination = args.template_dir or BrowserPool().root / (
                "edge-profile-template" if args.browser == "edge" else "profile-template"
            )
            with cancellation_signals():
                path = create_template(args.source_profile, destination, browser=args.browser)
            result = {"profile_template": str(path), "created": True}
        else:
            if args.run_dir is None or not filesystem_path(args.run_dir).is_dir():
                raise PoolError("abandon requires an existing --run-dir")
            with cancellation_signals(), run_lock(args.run_dir, blocking=False):
                result = abandon(args.run_dir.resolve())
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (OSError, ValueError, ChildProcessCancelled) as exc:
        print(f"browser pool: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
