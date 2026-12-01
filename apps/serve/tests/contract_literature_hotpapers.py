"""Anonymous PaperHub hot-paper proxy contract — query shapes, envelope, failure folding.

Proves:
1. List passthrough: ``GET /api/literature/hotpapers`` forwards ``listid=7`` and returns
   the upstream ``data`` object verbatim (papers / category_list / last_updated).
2. Category filter: ``cat`` is forwarded as the raw bilingual value; detail ``id`` takes
   precedence over ``cat`` when both are present.
2b. Pagination: ``page`` / ``pagesize`` are forwarded for the list query, omitted by
   default, ignored for detail, and out-of-range values are rejected before egress.
3. Detail: ``id`` is forwarded and ``related_papers`` survives the passthrough.
4. Envelope validation: ``success != true`` / non-dict ``data`` / non-JSON body → 502;
   a detail record without ``id`` → 404.
5. Failure folding: upstream 404 → 404, 429 → 429 (quota kept faithful), other non-200
   → 502; transport error / total-budget timeout → 502 NETWORK_FAILED.
6. Anonymous: no Authorization header is attached and no credential service is assembled.
7. Override channel: an invalid ``HOTPAPERS_TIMEOUT`` falls back to the default.

Run: cd apps/serve && ../../.venv/bin/python -m unittest tests.contract_literature_hotpapers
"""

# Isolation must land before first-party imports — path constants evaluate at import time.
# pylint: disable=wrong-import-position

from __future__ import annotations

import os
import tempfile

os.environ["SCHOLARSEED_HOME"] = tempfile.mkdtemp(prefix="hotpapers-home-")

import unittest  # noqa: E402
from types import SimpleNamespace  # noqa: E402

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from service.literature.api.hotpapers import (  # noqa: E402
    DEFAULT_TIMEOUT_SECONDS,
    PREFIX,
    register_hotpapers_bridge,
    register_hotpapers_routes,
    resolve_timeout_seconds,
)
from service.literature.service.hotpapers import (  # noqa: E402
    HOTPAPERS_LIST_ID,
    NETWORK_FAILED,
    NOT_FOUND,
    QUOTA_EXHAUSTED,
    UPSTREAM_FAILED,
)
from service.platform.activity import Activities, ActivityDomain  # noqa: E402
from service.platform.bridge import DISCOVERY_ROUTE_PREFIX  # noqa: E402
from service.platform.vocabulary import BRIDGE_SESSION_HEADER, BRIDGE_TOKEN_HEADER  # noqa: E402

CATEGORY = "计算机科学/学习与推理|Computer Science/Learning and reasoning"
PAPER_ID = "arxiv:2611.24274v1"
LIST_DATA = {
    "list": HOTPAPERS_LIST_ID,
    "last_updated": "2026-11-20",
    "category": "all",
    "category_list": {"all": 1, CATEGORY: 1},
    "papers": [
        {
            "id": PAPER_ID,
            "title": "Element-Wise Femoral Stress Prediction",
            "authors": ["Sikha O K"],
            "abstract": "Hip fractures represent a significant clinical challenge.",
            "category": [CATEGORY],
            "doi": "10.48550/arXiv.2611.24274",
            "pubdate": "2026-11-18 11:52:10",
            "score": 0.77,
            "url": "https://arxiv.org/abs/2611.24274v1",
            "venue_name": "arXiv",
            "venue_id": "arxiv",
        }
    ],
}
DETAIL_DATA = {
    **LIST_DATA["papers"][0],
    "related_papers": [
        {
            "title": "Physics-Informed Graph Neural Networks",
            "abstract": "We propose a physics-informed machine learning framework.",
            "authors": ["Manuel Ricardo Guevara Garban"],
            "citations": 6,
            "url": "https://doi.org/10.1000/example",
            "venue_name": "Example",
            "pubdate": "2024-01-01",
        }
    ],
}


class RecordingTransport:
    """Record each upstream request; reply may be a JSON body, a response, or an exception."""

    def __init__(self, reply: object) -> None:
        self.reply = reply
        self.requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if isinstance(self.reply, Exception):
            raise self.reply
        if isinstance(self.reply, httpx.Response):
            return self.reply
        return httpx.Response(200, json=self.reply)

    @property
    def sent_params(self) -> dict[str, str]:
        return dict(self.requests[-1].url.params)


class HotpapersProxyTests(unittest.TestCase):
    def client(self, reply: object) -> tuple[TestClient, RecordingTransport]:
        transport = RecordingTransport(reply)
        app = FastAPI()
        register_hotpapers_routes(app, transport=httpx.MockTransport(transport.handler))
        return TestClient(app), transport

    def get(self, reply: object, query: str = "") -> tuple[httpx.Response, RecordingTransport]:
        client, transport = self.client(reply)
        return client.get(f"{PREFIX}{query}"), transport

    def test_bridge_uses_same_feed_and_validates_active_scope_before_egress(self) -> None:
        app = FastAPI()
        activities = Activities()
        turn = activities.enter(ActivityDomain.TURN)
        self.addCleanup(turn.close)
        live = SimpleNamespace(
            id="session",
            bridge_token="test-token",
            turn_activity=turn,
            ledger=SimpleNamespace(active_turn_id="turn"),
        )
        sessions = SimpleNamespace(bridge_caller=lambda key: live if key == live.id else None)
        recorder = RecordingTransport({"success": True, "data": LIST_DATA})
        register_hotpapers_bridge(
            app, sessions, activities=activities, transport=httpx.MockTransport(recorder.handler)
        )
        prefix = DISCOVERY_ROUTE_PREFIX
        headers = {BRIDGE_SESSION_HEADER: live.id, BRIDGE_TOKEN_HEADER: live.bridge_token}
        with TestClient(app) as client:
            denied = client.post(prefix + "list", json={"cat": CATEGORY})
            self.assertEqual(denied.status_code, 403)
            invalid = client.post(prefix + "list", json={"id": PAPER_ID}, headers=headers)
            self.assertEqual(invalid.status_code, 400)
            self.assertEqual(recorder.requests, [])
            listed = client.post(prefix + "list", json={"cat": CATEGORY}, headers=headers)
            self.assertEqual(listed.json(), {"ok": True, **LIST_DATA})
            self.assertEqual(
                recorder.sent_params, {"listid": str(HOTPAPERS_LIST_ID), "cat": CATEGORY}
            )
            self.assertNotIn("authorization", recorder.requests[-1].headers)

            recorder.reply = {"success": True, "data": DETAIL_DATA}
            detail = client.post(prefix + "detail", json={"id": PAPER_ID}, headers=headers)
            self.assertEqual(detail.json(), {"ok": True, **DETAIL_DATA})
            recorder.reply = httpx.Response(429)
            limited = client.post(prefix + "detail", json={"id": PAPER_ID}, headers=headers)
            self.assertEqual(limited.status_code, 429)
            self.assertEqual(limited.json()["error"], QUOTA_EXHAUSTED)

    def test_list_passthrough_and_fixed_listid(self) -> None:
        response, transport = self.get({"success": True, "data": LIST_DATA})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), LIST_DATA)
        self.assertEqual(transport.sent_params, {"listid": str(HOTPAPERS_LIST_ID)})

    def test_category_forwarded_raw(self) -> None:
        response, transport = self.get(
            {"success": True, "data": LIST_DATA}, f"?{httpx.QueryParams(cat=CATEGORY)}"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(transport.sent_params["cat"], CATEGORY)
        self.assertEqual(transport.sent_params["listid"], str(HOTPAPERS_LIST_ID))

    def test_list_pagination_forwarded(self) -> None:
        response, transport = self.get({"success": True, "data": LIST_DATA}, "?page=2&pagesize=100")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            transport.sent_params,
            {"listid": str(HOTPAPERS_LIST_ID), "page": "2", "pagesize": "100"},
        )

    def test_list_pagination_omitted_by_default(self) -> None:
        _, transport = self.get({"success": True, "data": LIST_DATA})
        self.assertEqual(transport.sent_params, {"listid": str(HOTPAPERS_LIST_ID)})

    def test_detail_ignores_pagination(self) -> None:
        response, transport = self.get(
            {"success": True, "data": DETAIL_DATA}, f"?id={PAPER_ID}&page=2&pagesize=100"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(transport.sent_params, {"listid": str(HOTPAPERS_LIST_ID), "id": PAPER_ID})

    def test_pagination_bounds_rejected(self) -> None:
        for query in ("?page=0", "?pagesize=0", "?pagesize=2001"):
            response, transport = self.get({"success": True, "data": LIST_DATA}, query)
            self.assertEqual(response.status_code, 422)
            self.assertEqual(transport.requests, [])

    def test_detail_id_precedence_and_related_papers(self) -> None:
        response, transport = self.get(
            {"success": True, "data": DETAIL_DATA}, f"?id={PAPER_ID}&cat={CATEGORY}"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["related_papers"], DETAIL_DATA["related_papers"])
        self.assertEqual(transport.sent_params["id"], PAPER_ID)
        self.assertNotIn("cat", transport.sent_params)

    def test_anonymous_no_authorization(self) -> None:
        _, transport = self.get({"success": True, "data": LIST_DATA})
        self.assertNotIn("authorization", transport.requests[-1].headers)

    def test_envelope_failures_fold_to_502(self) -> None:
        for reply in (
            {"success": False, "data": LIST_DATA},
            {"success": True, "data": []},
            {"data": LIST_DATA},
        ):
            response, _ = self.get(reply)
            self.assertEqual(response.status_code, 502)
            self.assertEqual(response.json()["detail"]["code"], UPSTREAM_FAILED)

    def test_non_json_body_folds_to_502(self) -> None:
        response, _ = self.get(httpx.Response(200, text="not json"))
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["detail"]["code"], UPSTREAM_FAILED)

    def test_detail_without_id_is_404(self) -> None:
        response, _ = self.get({"success": True, "data": {"title": "x"}}, f"?id={PAPER_ID}")
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["detail"]["code"], NOT_FOUND)

    def test_upstream_status_folding(self) -> None:
        cases = {404: (404, NOT_FOUND), 429: (429, QUOTA_EXHAUSTED), 500: (502, UPSTREAM_FAILED)}
        for upstream, (status, code) in cases.items():
            response, _ = self.get(httpx.Response(upstream, json={}))
            self.assertEqual(response.status_code, status)
            self.assertEqual(response.json()["detail"]["code"], code)

    def test_transport_error_folds_to_network_failed(self) -> None:
        response, _ = self.get(httpx.ConnectError("boom"))
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["detail"]["code"], NETWORK_FAILED)

    def test_timeout_override_falls_back(self) -> None:
        self.assertEqual(resolve_timeout_seconds({}), DEFAULT_TIMEOUT_SECONDS)
        self.assertEqual(
            resolve_timeout_seconds({"HOTPAPERS_TIMEOUT": "abc"}), DEFAULT_TIMEOUT_SECONDS
        )
        self.assertEqual(
            resolve_timeout_seconds({"HOTPAPERS_TIMEOUT": "-1"}), DEFAULT_TIMEOUT_SECONDS
        )
        self.assertEqual(resolve_timeout_seconds({"HOTPAPERS_TIMEOUT": "2.5"}), 2.5)


if __name__ == "__main__":
    unittest.main()
