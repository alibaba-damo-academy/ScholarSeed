"""Stateless identity transport helpers."""

from __future__ import annotations

import os
import secrets

from fastapi import HTTPException, Request
from starlette.status import HTTP_401_UNAUTHORIZED

LOCAL_USER_ID = "local"
AUTHENTICATION_REQUIRED_ERROR = "authentication required"

#: 受信宿主（Electron 主进程）标识头与其取值来源的环境变量。密钥由桌面端启动 serve 时
#: 注入、**不**下发给渲染层；未注入时要求该头的端点整条关闭（fail closed）。
#: 形制从 content 域移入本模块：运行期 auth-mode 切换面与废纸篓兑换共用同一道门。
HOST_PROCESS_HEADER = "X-ScholarSeed-Host-Key"
HOST_PROCESS_KEY_ENV = "SCHOLARSEED_HOST_PROCESS_KEY"


def is_host_process(request: Request) -> bool:
    """Check the same host capability used by guarded device-local routes."""
    expected = os.environ.get(HOST_PROCESS_KEY_ENV, "").strip()
    provided = request.headers.get(HOST_PROCESS_HEADER, "").strip()
    return bool(expected) and secrets.compare_digest(expected, provided)


def require_host_process(request: Request) -> None:
    """仅受信宿主可达；缺 key / 不匹配一律 403（compare_digest 恒定时间比较）。"""
    if not is_host_process(request):
        raise HTTPException(status_code=403, detail="host_process_only")


def bearer_or_cookie(request: Request) -> str:
    """Return a bearer credential from the standard HTTP locations."""

    authorization = request.headers.get("authorization") or ""
    if authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    return request.cookies.get("scholarseed_token") or ""


def request_user_id(request: Request) -> str:
    """Project the middleware identity, or the stable local no-auth principal.

    已登录时优先取中间件投影的真实账号 sub —— 免鉴权模式（桌面端恒 auth-off）下也是如此，
    否则网关用量归属会恒记到不存在的 ``local`` 账号，内置模型据此取凭据只能落空。缺投影
    身份时才按 auth_enabled 回落：免鉴权取 ``local`` 保持可用，强制鉴权则要求登录。
    """

    user_id = str(getattr(request.state, "user_id", "") or "").strip()
    if user_id:
        return user_id
    if not bool(getattr(request.app.state, "auth_enabled", False)):
        return LOCAL_USER_ID
    raise HTTPException(HTTP_401_UNAUTHORIZED, AUTHENTICATION_REQUIRED_ERROR)


def request_owner_id(_request: Request) -> str:
    """Return the local data owner, independent of the model account."""

    return LOCAL_USER_ID
