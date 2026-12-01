"""Anonymous PaperHub hot-paper feed retrieval (list and single-paper detail).

The discovery "hot topics" feed reads a public PaperHub endpoint through this single
egress leg. Like the OpenAlex title leg, the upstream is anonymous and recognizes no
account credential, so this proxy exchanges no token and attaches no Authorization
header; it only forwards the caller's category / paper-id selection as query params.

Two query shapes share one endpoint and one total budget:

- list: ``listid`` fixed, optional ``cat`` (the raw bilingual category value);
- detail: ``listid`` fixed plus ``id`` (the upstream paper id), which adds
  ``related_papers`` to the same record fields.

Transport phases and the total budget are owned by ``transport.py``; the response is
ordinary JSON data, so it uses the plain-data phases. Upstream ``success`` / ``data``
shape is validated here and folded into stable failure codes, so the renderer never
needs to recognize the upstream envelope.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import httpx

from service.literature.service.transport import (
    PLAIN_TOTAL_TIMEOUT_SECONDS,
    plain_data_timeout,
)

LOGGER = logging.getLogger(__name__)

HOTPAPERS_ENDPOINT = "https://scholarseed.damo.alibaba.com/paperhub/hotpapers"
HOTPAPERS_LIST_ID = 7
HOTPAPERS_MAX_PAGE_SIZE = 2000
HOTPAPERS_USER_AGENT = "ScholarSeed/1.0"
HOTPAPERS_TIMEOUT_ENV = "HOTPAPERS_TIMEOUT"

NETWORK_FAILED = "HOTPAPERS_NETWORK_FAILED"
UPSTREAM_FAILED = "HOTPAPERS_UPSTREAM_FAILED"
NOT_FOUND = "HOTPAPERS_NOT_FOUND"
QUOTA_EXHAUSTED = "HOTPAPERS_QUOTA_EXHAUSTED"

HTTP_OK = 200
HTTP_NOT_FOUND = 404
HTTP_RATE_LIMITED = 429
HTTP_BAD_GATEWAY = 502


class HotpapersError(ValueError):
    """A stable proxy failure: one code maps to one HTTP status for the caller."""

    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


async def fetch_hotpapers(
    *,
    category: str = "",
    paper_id: str = "",
    page: int | None = None,
    page_size: int | None = None,
    timeout: float = PLAIN_TOTAL_TIMEOUT_SECONDS,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Fetch the hot-paper list (``category`` optional) or one detail (``paper_id``).

    ``paper_id`` takes precedence over ``category`` when both are given, matching the
    upstream detail query. The returned mapping is the upstream ``data`` object verbatim;
    only the envelope is validated, so list and detail keep their distinct shapes.

    ``page`` / ``page_size`` paginate the list query (forwarded as ``page`` / ``pagesize``);
    omitted means the upstream default page. They are ignored for the single-record detail.
    """

    params: dict[str, str] = {"listid": str(HOTPAPERS_LIST_ID)}
    if paper_id.strip():
        params["id"] = paper_id.strip()
    else:
        if category.strip():
            params["cat"] = category.strip()
        if page is not None:
            params["page"] = str(page)
        if page_size is not None:
            params["pagesize"] = str(page_size)
    try:
        async with httpx.AsyncClient(
            timeout=plain_data_timeout(), follow_redirects=True, transport=transport
        ) as client:
            async with asyncio.timeout(timeout):
                response = await client.get(
                    HOTPAPERS_ENDPOINT,
                    params=params,
                    headers={"User-Agent": HOTPAPERS_USER_AGENT, "Accept": "application/json"},
                )
    except TimeoutError as error:
        raise HotpapersError(NETWORK_FAILED, HTTP_BAD_GATEWAY) from error
    except httpx.HTTPError as error:
        raise HotpapersError(NETWORK_FAILED, HTTP_BAD_GATEWAY) from error
    if response.status_code == HTTP_NOT_FOUND:
        raise HotpapersError(NOT_FOUND, HTTP_NOT_FOUND)
    if response.status_code == HTTP_RATE_LIMITED:
        raise HotpapersError(QUOTA_EXHAUSTED, HTTP_RATE_LIMITED)
    if response.status_code != HTTP_OK:
        raise HotpapersError(UPSTREAM_FAILED, HTTP_BAD_GATEWAY)
    try:
        payload = response.json()
    except ValueError as error:
        raise HotpapersError(UPSTREAM_FAILED, HTTP_BAD_GATEWAY) from error
    if not isinstance(payload, dict) or payload.get("success") is not True:
        raise HotpapersError(UPSTREAM_FAILED, HTTP_BAD_GATEWAY)
    data = payload.get("data")
    if not isinstance(data, dict):
        raise HotpapersError(UPSTREAM_FAILED, HTTP_BAD_GATEWAY)
    if paper_id.strip() and not data.get("id"):
        raise HotpapersError(NOT_FOUND, HTTP_NOT_FOUND)
    return data


__all__ = [
    "HOTPAPERS_ENDPOINT",
    "HOTPAPERS_LIST_ID",
    "HOTPAPERS_MAX_PAGE_SIZE",
    "HOTPAPERS_TIMEOUT_ENV",
    "HotpapersError",
    "NETWORK_FAILED",
    "NOT_FOUND",
    "QUOTA_EXHAUSTED",
    "UPSTREAM_FAILED",
    "fetch_hotpapers",
]
