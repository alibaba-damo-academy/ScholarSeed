"""Contract coverage for durable defaults used by newly created sessions."""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from service.chat.api.settings import mount_setting_routes
from service.chat.constants import (
    BYPASS_PERMISSION_MODE,
    RUNTIME_PERMISSION_MODE_UNSUPPORTED,
    WORKSPACE_ROOT_IN_INSTALLATION_ERROR,
    WORKSPACE_ROOT_NOT_FOUND_ERROR,
    WORKSPACE_ROOT_PERMISSION_DENIED_ERROR,
)
from service.chat.service import settings as settings_module
from service.chat.service.settings import SettingsService
from service.platform import storage as storage_module
from service.platform.storage import verify_workspace_root_access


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
            install_root = Path(temporary).resolve() / "install"
            install_projects = install_root / "projects"
            install_projects.mkdir(parents=True)
            writable_root = Path(temporary).resolve() / "projects"
            writable_root.mkdir()
            app = FastAPI()
            app.state.workspace = str(Path(temporary).resolve() / "initial")
            mount_setting_routes(
                app,
                models=SimpleNamespace(),
                settings=settings,
                runtime=SimpleNamespace(
                    permission_modes=lambda modes: tuple(
                        mode for mode in modes if mode != BYPASS_PERMISSION_MODE
                    )
                ),
                workspace_root_validator=lambda candidate: verify_workspace_root_access(
                    candidate, forbidden_roots=(install_root,)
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

                workspace_endpoint = "/api/serve/workspace-root"
                missing_resp = client.put(
                    workspace_endpoint, json={"root": str(Path(temporary) / "missing")}
                )
                assert missing_resp.status_code == 422
                assert missing_resp.json()["detail"] == WORKSPACE_ROOT_NOT_FOUND_ERROR
                assert settings.workspace_root() == ""

                install_resp = client.put(workspace_endpoint, json={"root": str(install_projects)})
                assert install_resp.status_code == 422
                assert install_resp.json()["detail"] == WORKSPACE_ROOT_IN_INSTALLATION_ERROR
                assert settings.workspace_root() == ""

                with patch.object(
                    storage_module,
                    "grant_current_user_directory_access",
                    side_effect=PermissionError(None, "Windows filesystem error 5", None, 5),
                ):
                    acl_resp = client.put(workspace_endpoint, json={"root": str(writable_root)})
                assert acl_resp.status_code == 422
                assert acl_resp.json()["detail"] == WORKSPACE_ROOT_PERMISSION_DENIED_ERROR
                assert settings.workspace_root() == ""
                assert list(writable_root.iterdir()) == []

                if os.name != storage_module.WINDOWS_PLATFORM and (
                    not hasattr(os, "geteuid") or os.geteuid() != 0
                ):
                    readonly_root = Path(temporary).resolve() / "readonly"
                    readonly_root.mkdir()
                    os.chmod(readonly_root, 0o555)
                    try:
                        ro_resp = client.put(workspace_endpoint, json={"root": str(readonly_root)})
                        assert ro_resp.status_code == 422
                        assert ro_resp.json()["detail"] == WORKSPACE_ROOT_PERMISSION_DENIED_ERROR
                        assert settings.workspace_root() == ""
                    finally:
                        os.chmod(readonly_root, 0o700)

                ok_resp = client.put(workspace_endpoint, json={"root": str(writable_root)})
                assert ok_resp.status_code == 200
                assert ok_resp.json()["configured"] == str(writable_root)
                assert ok_resp.json()["restartRequired"] is True
                assert settings.workspace_root() == str(writable_root)
                assert list(writable_root.iterdir()) == []

                clear_resp = client.put(workspace_endpoint, json={"root": ""})
                assert clear_resp.status_code == 200
                assert clear_resp.json()["configured"] == ""
                assert settings.workspace_root() == ""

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
