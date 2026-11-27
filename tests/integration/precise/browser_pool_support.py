import base64
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import uuid4

from browser_pool import BrowserPool

ROOT = Path(__file__).resolve().parents[3]


def pool_environment(root):
    environment = os.environ.copy()
    for key in (
        "PAPER_DL_CDP_ENDPOINT",
        "PAPER_DL_CDP_PROFILE",
        "PAPER_DL_AUTO_LAUNCH_CHROME",
        "PAPER_DL_CONFIG",
        "PAPER_DL_PROFILE_TEMPLATE",
    ):
        environment.pop(key, None)
    environment.update(
        {
            "PAPER_DL_BROWSER_POOL_DIR": str(Path(root) / "pool"),
            "PAPER_DL_CHROME_EXECUTABLE": str(
                ROOT / "tests/integration/precise/fixtures/fake_chrome.py"
            ),
            "PAPER_DL_ZOTERO_MODE": "off",
            "PAPER_DL_CDP_STARTUP_TIMEOUT": "3",
        }
    )
    return environment


def cleanup_pool(root):
    pool = BrowserPool(Path(root) / "pool")
    for state in pool.status():
        if state:
            lease = pool.acquire(Path(state["run_dir"]), existing_only=True, maintenance=True)
            try:
                lease.release()
            finally:
                lease.close()


class EmbeddedService:
    def __init__(self, root, *, legacy_root=None):
        self.root = Path(root)
        transport_id = uuid4().hex
        self.active = True
        self.scope_allowed = True
        self.legacy_root = legacy_root or self.root / "download-pool"
        self.work_root = self.root / ("download-host-" + transport_id)
        self.work_root.mkdir(mode=0o700)
        self.leases = {}
        self.download_scopes = set()
        self.fail_ping_once = False
        self.fail_release_once = False
        self.login_prompts = []
        self.login_decision = lambda _prompt: None
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_arguments):
                pass

            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path == "/api/internal/bridge/task/download-scope":
                    if (
                        not owner.scope_allowed
                        or self.headers.get("X-ScholarSeed-Session") != "embedded-contract"
                        or self.headers.get("X-ScholarSeed-Bridge-Token") != "b" * 64
                    ):
                        self.send_error(403)
                        return
                    run = Path(payload["run"])
                    scope = (
                        base64.urlsafe_b64encode(
                            json.dumps({"runId": run.name, "workspace": run.name}).encode()
                        )
                        .decode()
                        .rstrip("=")
                        + ".fixture-"
                        + transport_id
                    )
                    owner.download_scopes.add(scope)
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"ok": True, "download_scope": scope}).encode())
                    return
                if not owner.active or self.headers.get("x-scholarseed-download-key") != "a" * 64:
                    self.send_error(403)
                    return
                lease_id, action = payload["id"], payload["action"]
                if action == "ping" and owner.fail_ping_once:
                    owner.fail_ping_once = False
                    self.send_error(400)
                    return
                if action == "release" and owner.fail_release_once:
                    owner.fail_release_once = False
                    self.send_error(400)
                    return
                decision = None
                if action == "acquire":
                    if payload.get("scope") not in owner.download_scopes:
                        self.send_error(403)
                        return
                    if owner.leases and lease_id not in owner.leases:
                        self.send_error(409)
                        return
                    scratch = owner.root / lease_id
                    scratch.mkdir(exist_ok=True)
                    owner.leases[lease_id] = {
                        "endpoint": f"ws://127.0.0.1:{self.server.server_port}/devtools/browser/{lease_id}",
                        "scratch": str(scratch),
                        "slot": payload["slot"],
                    }
                elif action == "release":
                    owner.leases.pop(lease_id, None)
                elif lease_id not in owner.leases:
                    self.send_error(400)
                    return
                elif prompt := payload.get("prompt"):
                    entry = (lease_id, prompt)
                    if entry not in owner.login_prompts:
                        owner.login_prompts.append(entry)
                    decision = owner.login_decision(prompt)
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(
                    json.dumps(
                        {
                            "ok": True,
                            **(owner.leases.get(lease_id, {}) if action == "acquire" else {}),
                            **({"decision": decision} if decision else {}),
                        }
                    ).encode()
                )

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.environment = {
            "SCHOLARSEED_DOWNLOAD_CLIENT": json.dumps(
                {"port": self.server.server_port, "key": "b" * 64, "session": "embedded-contract"}
            ),
            "SCHOLARSEED_DOWNLOAD_BROWSER": json.dumps(
                {
                    "port": self.server.server_port,
                    "key": "a" * 64,
                    "workRoot": str(self.work_root),
                    "legacyRoot": str(self.legacy_root),
                }
            ),
        }

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()


def legacy_receipt(root, run, *, worker=None):
    root.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    root.mkdir(mode=0o700)
    directory = root / "slot-1"
    directory.mkdir(mode=0o700)
    (directory / "execution.lock").touch()
    reference = {
        "pool": str(root),
        "slot": 1,
        "lease_id": uuid4().hex,
        "protocol": "desktop-profile-v1",
    }
    state = {
        "version": 1,
        "slot": 1,
        "lease_id": reference["lease_id"],
        "pool_owner": uuid4().hex,
        "phase": "waiting_user",
        "run_dir": str(run),
        "download": worker,
    }
    (run / "downloads").mkdir(exist_ok=True)
    (run / "downloads" / "browser-lease.json").write_text(json.dumps(reference))
    state_path = directory / "state.json"
    state_path.write_text(json.dumps(state))
    return state_path
