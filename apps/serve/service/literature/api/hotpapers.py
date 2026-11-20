"""HTTP surface for the anonymous PaperHub hot-paper feed (discovery hot topics).

``GET /api/literature/hotpapers`` proxies the public PaperHub endpoint through the
literature domain's single egress leg (``service/hotpapers.py``). Two query shapes:

- list: optional ``cat`` (the raw bilingual category value); omit for all categories;
- detail: ``id`` (the upstream paper id) adds ``related_papers`` to the record.

The endpoint is anonymous like the papermeta title leg: it exchanges no credential and
gates no login of its own; access policy is owned by the identity middleware. Upstream
failures fold into stable codes so the renderer branches on ``code`` rather than HTTP
text. ``transport`` / ``environ`` are test-only injection points; the product path uses
the default resolver.
"""

from __future__ import annotations

import logging
import math
import os
from collections.abc import Mapping
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, Query

from service.literature.service.hotpapers import (
    HOTPAPERS_TIMEOUT_ENV,
    NETWORK_FAILED,
    NOT_FOUND,
    QUOTA_EXHAUSTED,
    UPSTREAM_FAILED,
    HotpapersError,
    fetch_hotpapers,
)
from service.literature.service.transport import PLAIN_TOTAL_TIMEOUT_SECONDS

LOGGER = logging.getLogger(__name__)

PREFIX = "/api/literature/hotpapers"
DEFAULT_TIMEOUT_SECONDS = PLAIN_TOTAL_TIMEOUT_SECONDS

ERROR_MESSAGES = {
    NETWORK_FAILED: "热门论文接口网络请求失败",
    UPSTREAM_FAILED: "热门论文接口请求失败或返回无效数据",
    NOT_FOUND: "没有匹配的热门论文",
    QUOTA_EXHAUSTED: "热门论文接口限流，请稍后重试",
}


def resolve_timeout_seconds(environ: Mapping[str, str] | None = None) -> float:
    """Total-budget override channel; an invalid value falls back to the default."""

    source = os.environ if environ is None else environ
    raw = str(source.get(HOTPAPERS_TIMEOUT_ENV, "") or "").strip()
    if not raw:
        return DEFAULT_TIMEOUT_SECONDS
    try:
        timeout = float(raw)
    except ValueError:
        LOGGER.warning("hotpapers timeout override is not a number; using default")
        return DEFAULT_TIMEOUT_SECONDS
    return timeout if timeout > 0 and math.isfinite(timeout) else DEFAULT_TIMEOUT_SECONDS


def register_hotpapers_routes(
    app: FastAPI,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
    environ: Mapping[str, str] | None = None,
) -> None:
    @app.get(PREFIX)
    async def hotpapers(
        cat: str = Query(default=""),
        id: str = Query(default=""),
    ) -> dict[str, Any]:
        try:
            return await fetch_hotpapers(
                category=cat,
                paper_id=id,
                timeout=resolve_timeout_seconds(environ),
                transport=transport,
            )
        except HotpapersError as error:
            raise HTTPException(
                error.status,
                {"code": error.code, "message": ERROR_MESSAGES[error.code]},
            ) from error


__all__ = [
    "ERROR_MESSAGES",
    "PREFIX",
    "register_hotpapers_routes",
    "resolve_timeout_seconds",
]
