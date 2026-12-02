"""Contract coverage for durable defaults used by newly created sessions."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from service.chat.api.settings import mount_setting_routes
from service.chat.constants import BYPASS_PERMISSION_MODE, RUNTIME_PERMISSION_MODE_UNSUPPORTED
from service.chat.service import settings as settings_module
from service.chat.service.settings import SettingsService


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="permission-settings-") as temporary:
        original = settings_module.SERVE_SETTINGS_FILE
        settings_module.SERVE_SETTINGS_FILE = Path(temporary) / "settings.json"
        try:
            settings = SettingsService(environ={})
            assert settings.permission_mode() == "safe_auto"

            for mode in ("safe_auto", "bypassPermissions", "ask"):
                assert settings.set_permission_mode(mode) == mode
                assert SettingsService(environ={}).permission_mode() == mode

            document = json.loads(settings_module.SERVE_SETTINGS_FILE.read_text(encoding="utf-8"))
            assert document["default_permission_mode"] == "ask"

            settings.set_permission_mode(BYPASS_PERMISSION_MODE)
            app = FastAPI()
            mount_setting_routes(
                app,
                models=SimpleNamespace(),
                settings=settings,
                runtime=SimpleNamespace(
                    permission_modes=lambda modes: tuple(
                        mode for mode in modes if mode != BYPASS_PERMISSION_MODE
                    )
                ),
            )
            with TestClient(app) as client:
                setting = "/api/serve/settings/permission-mode"
                assert client.get(setting).json() == {
                    "mode": BYPASS_PERMISSION_MODE,
                    "modes": ["ask", "safe_auto"],
                }
                rejected = client.post(setting, json={"mode": BYPASS_PERMISSION_MODE})
                assert rejected.status_code == 409
                assert rejected.json()["error"] == RUNTIME_PERMISSION_MODE_UNSUPPORTED
                assert settings.permission_mode() == BYPASS_PERMISSION_MODE
                assert client.post(setting, json={"mode": "ask"}).status_code == 200

            assert settings.follow_up()["mode"] == "queue"
            assert settings.follow_up()["revision"] == 0
            assert settings.set_follow_up("steer", expected_revision=0) == {
                "mode": "steer",
                "revision": 1,
            }
            assert SettingsService(environ={}).follow_up()["mode"] == "steer"
            assert settings.set_follow_up("queue", expected_revision=1)["revision"] == 2
            document = json.loads(settings_module.SERVE_SETTINGS_FILE.read_text(encoding="utf-8"))
            assert document["default_permission_mode"] == "ask"
            for mode in ("unknown", True, None):
                try:
                    settings.set_follow_up(mode, expected_revision=2)
                except ValueError:
                    pass
                else:
                    raise AssertionError("unsupported follow-up mode was accepted")
            try:
                settings.set_follow_up("steer", expected_revision=0)
            except ValueError:
                pass
            else:
                raise AssertionError("stale follow-up preference was accepted")
            assert settings.follow_up() == {"mode": "queue", "revision": 2}

            try:
                settings.set_permission_mode("unknown")
            except ValueError:
                pass
            else:
                raise AssertionError("unsupported permission default was accepted")
        finally:
            settings_module.SERVE_SETTINGS_FILE = original
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
