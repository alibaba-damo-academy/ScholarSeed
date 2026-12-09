"""Anonymous DOI/arXiv BibTeX retrieval without provider fallback.

标识符腿只保证题录本身, 且**恒不切换来源**; 摘要另有一条**可选**补充腿
(``_resolve_abstract`` 逐个调用 ``_fetch_abstract``): arXiv 的公开 BibTeX 根本不带
abstract, doi.org 也只有部分出版商带, 所以缺摘要时按调用方给的身份链依次补打 Crossref
或 arXiv Atom API, 拿到第一段非空摘要就停。链由 ``service.identity.identity_chain``
生成, 顺序是「题录维度自己 → 该标识折叠出的 arXiv → 记录上其他已知标识」。

整条链共用题录腿的同一个总预算, 任何一环失败只降级 (没有摘要), 不会让已经拿到题录的
同步失败。
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections.abc import Sequence
from html import unescape
from typing import NamedTuple
from urllib.parse import quote
from xml.etree import ElementTree

import httpx

from service.literature.schema import PublicationType
from service.literature.service.metadata import parse_bibtex
from service.literature.service.transport import (
    PLAIN_TOTAL_TIMEOUT_SECONDS,
    deadline,
    expired,
    plain_data_timeout,
)

LOGGER = logging.getLogger(__name__)

DOI = "doi"
ARXIV = "arxiv"
ENDPOINTS = {DOI: "https://doi.org/", ARXIV: "https://arxiv.org/bibtex/"}
IDENTIFIER_PATTERNS = {
    DOI: re.compile(r"10\.\d{4,9}/\S+", re.IGNORECASE),
    ARXIV: re.compile(r"(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?/\d{7})(?:v\d+)?", re.IGNORECASE),
}
IDENTIFIER_PREFIXES = {
    DOI: ("https://doi.org/", "http://doi.org/", "https://dx.doi.org/", "doi:"),
    ARXIV: ("https://arxiv.org/abs/", "https://arxiv.org/pdf/", "arxiv:"),
}
#: Dimension detection order for free-text identifiers; DOI always precedes arXiv (see ``detect_kind``).
KIND_PRECEDENCE = (DOI, ARXIV)
BIBTEX_ACCEPT = "application/x-bibtex"
#: Upstream endpoints for abstract-supplement legs, all anonymous like the bibliography legs.
ABSTRACT_ENDPOINTS = {
    ARXIV: "https://export.arxiv.org/api/query",
    DOI: "https://api.crossref.org/works/",
}
#: Crossref's polite pool identifies callers by User-Agent, matching the openalex and arxiv owners.
ABSTRACT_USER_AGENT = "ScholarSeed/1.0"
ARXIV_QUERY_LIMIT = 1
ARXIV_ATOM_NAMESPACE = "http://www.w3.org/2005/Atom"
#: arXiv returns an entry even for unknown or malformed identifiers, marked with an errors-namespace id,
#: and that entry's summary is error text, not an abstract, so it must be recognized by prefix and dropped.
ARXIV_ERROR_ENTRY_PREFIX = "http://arxiv.org/api/errors"
CROSSREF_MESSAGE_FIELD = "message"
CROSSREF_ABSTRACT_FIELD = "abstract"
#: Crossref abstracts are JATS fragments; wrap a root element before XML parsing.
JATS_WRAPPER_OPEN = "<abstract>"
JATS_WRAPPER_CLOSE = "</abstract>"
JATS_TAG = re.compile(r"<[^>]+>")
#: Crossref JATS fragments often carry a ``<jats:title>Abstract</jats:title>`` section title, and the prefix
#: usually declares no namespace (so XML cannot parse it), so strip the whole block by tag name rather than by XML structure.
JATS_SECTION_TITLE = re.compile(
    r"<(?:[\w-]+:)?title\b[^>]*>.*?</(?:[\w-]+:)?title\s*>", re.IGNORECASE | re.DOTALL
)
#: Replacing inline elements with spaces leaves a space before punctuation (``1–4 , the``); remove whitespace only, never characters.
JATS_SPACE_BEFORE_PUNCTUATION = re.compile(r"\s+([,.;:])")
#: Skip the supplement leg when the source already has an abstract. BibTeX fields may start a line or follow "{" or ",",
#: so do not anchor to line starts — upstream routinely flattens a whole record onto one line.
BIBTEX_ABSTRACT_FIELD = re.compile(r"[{,]\s*abstract\s*=", re.IGNORECASE)
NETWORK_FAILED = "PAPER_META_NETWORK_FAILED"
NOT_FOUND = "PAPER_META_NOT_FOUND"
UPSTREAM_FAILED = "PAPER_META_UPSTREAM_FAILED"
INVALID_IDENTIFIER = "PAPER_META_IDENTIFIER_INVALID"
ABSTRACT_LOOKUP_READY = "ready"
ABSTRACT_LOOKUP_UNAVAILABLE = "unavailable"
ABSTRACT_BASIS_BIBTEX = "bibtex"
ABSTRACT_BASIS_ENDPOINT = "abstract_endpoint"
QUOTA_EXHAUSTED = "PAPER_META_QUOTA_EXHAUSTED"
HTTP_OK = 200
HTTP_FORBIDDEN = 403
HTTP_NOT_FOUND = 404
HTTP_GONE = 410
HTTP_RATE_LIMITED = 429
HTTP_BAD_GATEWAY = 502
HTTP_BAD_REQUEST = 400
SINGLE_RECORD = 1
ABSTRACT_FIELD = "abstract"
FIELD_MAPPING = {
    "title": "title",
    "authors": "authors",
    "journal": "publication",
    "year": "year",
    "doi": "doi",
    "arxiv": "arxiv",
    "abstract": ABSTRACT_FIELD,
    "url": "url",
    "citation_key": "citation_key",
    "publisher": "publisher",
    "address": "address",
    "volume": "volume",
    "number": "number",
    "pages": "pages",
    "isbn": "isbn",
}


class BibliographySource(NamedTuple):
    """一次标识符解析的产物: 上游 BibTeX 原文, 外加可选的补充摘要。

    摘要单独返回而不是拼回原文: 原文还要交给 ``parse_bibtex`` 与导入腿, 往 BibTeX 里
    注入字段等于自己再做一遍转义与花括号配对, 收益不抵风险。
    """

    text: str
    abstract: str | None = None


class BibliographyError(ValueError):
    def __init__(self, code: str, status: int) -> None:
        super().__init__(code)
        self.code = code
        self.status = status


def _identifier(kind: str, value: str) -> str:
    identifier = value.strip()
    for prefix in IDENTIFIER_PREFIXES[kind]:
        if identifier.lower().startswith(prefix):
            identifier = identifier[len(prefix) :].strip()
            break
    if kind == ARXIV:
        identifier = identifier.removesuffix(".pdf")
    if not IDENTIFIER_PATTERNS[kind].fullmatch(identifier):
        raise BibliographyError(INVALID_IDENTIFIER, HTTP_BAD_REQUEST)
    return identifier


async def fetch_bibliography(
    kind: str,
    value: str,
    *,
    timeout: float = PLAIN_TOTAL_TIMEOUT_SECONDS,
    transport: httpx.AsyncBaseTransport | None = None,
    abstract_chain: Sequence[tuple[str, str]] = (),
    abstract_diagnostics: dict[str, object] | None = None,
) -> dict:
    source = await _retrieve(
        kind,
        value,
        timeout=timeout,
        transport=transport,
        include_abstract=True,
        abstract_chain=abstract_chain,
        abstract_diagnostics=abstract_diagnostics,
    )
    try:
        records = parse_bibtex(source.text)
    except ValueError as error:
        raise BibliographyError(UPSTREAM_FAILED, HTTP_BAD_GATEWAY) from error
    if len(records) != SINGLE_RECORD or not records[0].title.strip():
        raise BibliographyError(UPSTREAM_FAILED, HTTP_BAD_GATEWAY)
    record = records[0]
    fields = {
        target: getattr(record, attribute)
        for attribute, target in FIELD_MAPPING.items()
        if getattr(record, attribute) not in ("", None)
    }
    if source.abstract:
        # When the source already has an abstract, _retrieve never supplements, so never overwrite the upstream value here.
        fields.setdefault(ABSTRACT_FIELD, source.abstract)
    result = {"success": True, "fields": fields}
    if record.bib_type in {value.value for value in PublicationType}:
        result["bib_type"] = record.bib_type
    return result


async def _retrieve(
    kind: str,
    value: str,
    *,
    timeout: float,
    transport: httpx.AsyncBaseTransport | None,
    include_abstract: bool = False,
    abstract_chain: Sequence[tuple[str, str]] = (),
    abstract_diagnostics: dict[str, object] | None = None,
) -> BibliographySource:
    """取回上游 BibTeX 原文; 传输与状态码在这里一次性折算成稳定失败码。

    ``timeout`` 是这一次外呼的 **总** 预算, 由公开入口传入 (默认
    ``PLAIN_TOTAL_TIMEOUT_SECONDS``, ``PAPER_META_TIMEOUT`` 可覆盖);
    connect / read 两个相位固定由 ``plain_data_timeout()`` 给, 因为 BibTeX 是普通数据。
    ``include_abstract`` 打开时, 同一个预算还要覆盖补打的那一次摘要腿 —— 截止点在进门
    时算好, 题录腿与整条摘要链合计不超支, 不给 ``PAPER_META_TIMEOUT`` 偷偷翻倍。

    ``abstract_chain`` 是摘要腿按序尝试的规范身份链, 由调用方用
    ``service.identity.identity_chain`` 生成, **链首必须就是题录维度自己**: 这里不再自己
    拼一个主维度候选, 否则同一个 DOI 会因为两处归一化口径不同 (大小写) 被打两次上游。
    传空则退回只打题录维度那一次, 与既有调用方行为一致。

    摘要腿只对「题录要读出来给人看」的调用方打开: 导入腿要的是原文整条, 字段准入与
    人工确认由 importer 负责, 多打一次上游换不回什么, 所以不打开。
    """

    identifier = _identifier(kind, value)
    deadline_at = deadline(timeout)
    url = ENDPOINTS[kind] + quote(identifier, safe="/")
    try:
        async with httpx.AsyncClient(
            timeout=plain_data_timeout(), follow_redirects=True, transport=transport
        ) as client:
            # httpx enforces connect/read; only the caller can enforce total — httpx has no total clock.
            async with asyncio.timeout(timeout):
                response = await client.get(url, headers={"Accept": BIBTEX_ACCEPT})
    except TimeoutError as error:
        # Timeout behaves like "no response": the user's possible actions are the same, so fold into the existing network-failure code.
        raise BibliographyError(NETWORK_FAILED, HTTP_BAD_GATEWAY) from error
    except httpx.HTTPError as error:
        raise BibliographyError(NETWORK_FAILED, HTTP_BAD_GATEWAY) from error
    if response.status_code in (HTTP_NOT_FOUND, HTTP_GONE) or (
        response.status_code == HTTP_OK and not response.text.strip()
    ):
        raise BibliographyError(NOT_FOUND, HTTP_NOT_FOUND)
    if response.status_code == HTTP_RATE_LIMITED:
        raise BibliographyError(QUOTA_EXHAUSTED, HTTP_RATE_LIMITED)
    if response.status_code != HTTP_OK:
        raise BibliographyError(UPSTREAM_FAILED, HTTP_BAD_GATEWAY)
    text = response.text
    has_abstract = False
    if include_abstract and BIBTEX_ABSTRACT_FIELD.search(text):
        try:
            has_abstract = any(record.abstract.strip() for record in parse_bibtex(text))
        except ValueError:
            # The public bibliography reader reports the invalid source itself.
            return BibliographySource(text=text)
    if not include_abstract or has_abstract:
        if include_abstract and abstract_diagnostics is not None:
            abstract_diagnostics.update(
                status=ABSTRACT_LOOKUP_READY,
                source=kind,
                query=identifier,
                basis=ABSTRACT_BASIS_BIBTEX,
            )
        return BibliographySource(text=text)
    return BibliographySource(
        text=text,
        abstract=await _resolve_abstract(
            abstract_chain or ((kind, identifier),),
            deadline_at=deadline_at,
            transport=transport,
            **({"diagnostics": abstract_diagnostics} if abstract_diagnostics is not None else {}),
        ),
    )


async def _resolve_abstract(
    candidates: Sequence[tuple[str, str]],
    *,
    deadline_at: float,
    transport: httpx.AsyncBaseTransport | None,
    diagnostics: dict[str, object] | None = None,
) -> str | None:
    """按序尝试身份链上的摘要来源, 拿到第一段非空摘要就停。

    三环防护, 缺一就会让「可选增强」反过来打死主操作:

    * **预算**: 整条链共用题录腿进门时算好的 ``deadline_at``, 耗尽就放弃剩下的候选,
      不给总超时偷偷翻倍;
    * **不抛**: 链上的非法标识只是「这一环没有」, 记日志跳过 —— ``_identifier`` 对脏值
      是抛 ``BibliographyError`` 的, 直接冒出去会把一次已经拿到题录的同步打成 400;
    * **不重复**: 去重后才发请求, 同一维度同一标识不会因为链上出现两次而打两次上游。
    """

    tried: set[tuple[str, str]] = set()
    attempts: list[dict[str, object]] = []
    if diagnostics is not None:
        diagnostics.update(status=ABSTRACT_LOOKUP_UNAVAILABLE, attempts=attempts)
    for kind, value in candidates:
        if expired(deadline_at):
            if diagnostics is not None:
                diagnostics["reason"] = "budget_exhausted"
            break
        if kind not in ABSTRACT_ENDPOINTS:
            continue
        try:
            identifier = _identifier(kind, value)
        except BibliographyError:
            LOGGER.info("abstract leg skipped an invalid identifier: kind=%s", kind)
            continue
        if (kind, identifier) in tried:
            continue
        tried.add((kind, identifier))
        attempt: dict[str, object] = {"source": kind, "query": identifier}
        abstract = await _fetch_abstract(
            kind,
            identifier,
            deadline_at=deadline_at,
            transport=transport,
            **({"diagnostics": attempt} if diagnostics is not None else {}),
        )
        attempts.append(attempt)
        if abstract:
            if diagnostics is not None:
                diagnostics.update(
                    status=ABSTRACT_LOOKUP_READY,
                    source=kind,
                    query=identifier,
                    basis=ABSTRACT_BASIS_ENDPOINT,
                )
                diagnostics.pop("reason", None)
            if len(tried) > 1:
                LOGGER.info("abstract leg resolved by fallback: kind=%s", kind)
            return abstract
    if diagnostics is not None and "reason" not in diagnostics:
        diagnostics["reason"] = next(
            (
                attempt["reason"]
                for attempt in attempts
                if attempt.get("reason")
                in (NETWORK_FAILED, QUOTA_EXHAUSTED, UPSTREAM_FAILED, "timeout")
            ),
            NOT_FOUND,
        )
    return None


def _abstract_request(kind: str, identifier: str) -> tuple[str, dict[str, str]]:
    """按维度拼出摘要腿的 URL 与查询参数; 标识符已在 ``_identifier`` 里归一化过。"""

    if kind == ARXIV:
        return ABSTRACT_ENDPOINTS[ARXIV], {
            "id_list": identifier,
            "max_results": str(ARXIV_QUERY_LIMIT),
        }
    return ABSTRACT_ENDPOINTS[DOI] + quote(identifier, safe="/"), {}


async def _fetch_abstract(
    kind: str,
    identifier: str,
    *,
    deadline_at: float,
    transport: httpx.AsyncBaseTransport | None,
    diagnostics: dict[str, object] | None = None,
) -> str | None:
    """按维度补一条摘要: arXiv 取 Atom 的 summary, DOI 取 Crossref 的 abstract。

    拿不到就返回 None, 而且**只有 str 与 None 两种返回形态, 不抛异常**: 超时、非 200、
    形状不对、编码解不开、XML/JSON 解析不了, 一律只记日志再返回 None。题录腿此时已经
    把 BibTeX 原文取到手了, 让一次可选增强把整次同步打成失败, 用户看到的是「同步元数据
    失败」却没有可行动的下一步 —— 所以这一腿的任何意外都不允许冒到 ``_retrieve`` 外面。
    调用方可通过 diagnostics 保留失败分类和实际来源, 返回值仍沿用 str/None 契约。
    """

    if kind not in ABSTRACT_ENDPOINTS or expired(deadline_at):
        if diagnostics is not None:
            diagnostics["reason"] = (
                "budget_exhausted" if expired(deadline_at) else INVALID_IDENTIFIER
            )
        return None
    url, params = _abstract_request(kind, identifier)
    try:
        async with httpx.AsyncClient(
            timeout=plain_data_timeout(), follow_redirects=True, transport=transport
        ) as client:
            # Same basis as bibliography legs: hand connect/read to httpx and let total cover the remaining budget.
            async with asyncio.timeout(max(0.0, deadline_at - time.monotonic())):
                response = await client.get(
                    url, params=params, headers={"User-Agent": ABSTRACT_USER_AGENT}
                )
    except TimeoutError:
        if diagnostics is not None:
            diagnostics["reason"] = "timeout"
        LOGGER.info("abstract leg timed out: kind=%s", kind)
        return None
    except httpx.HTTPError as error:
        if diagnostics is not None:
            diagnostics["reason"] = NETWORK_FAILED
        LOGGER.info("abstract leg unreachable: kind=%s error=%s", kind, type(error).__name__)
        return None
    if diagnostics is not None:
        diagnostics["http_status"] = response.status_code
    if response.status_code != HTTP_OK:
        if diagnostics is not None:
            diagnostics["reason"] = (
                QUOTA_EXHAUSTED
                if response.status_code == HTTP_RATE_LIMITED
                else (
                    NOT_FOUND
                    if response.status_code in (HTTP_NOT_FOUND, HTTP_GONE)
                    else UPSTREAM_FAILED
                )
            )
        LOGGER.info("abstract leg status=%s kind=%s", response.status_code, kind)
        return None
    try:
        # Hand XML legs to the parser as bytes so the upstream XML declaration decides encoding; JSON legs use text. Reading the body itself
        # is also protected — a decode failure likewise means only "no abstract" and must not undo an already successful bibliography leg.
        if kind == ARXIV:
            return _arxiv_abstract(response.content)
        return _crossref_abstract(response.text)
    except (ElementTree.ParseError, ValueError) as error:
        if diagnostics is not None:
            diagnostics["reason"] = UPSTREAM_FAILED
        # ParseError subclasses SyntaxError; JSONDecodeError and UnicodeDecodeError both
        # subclass ValueError, so this single except covers both upstream-shape and encoding surprises.
        LOGGER.info("abstract leg unparsable: kind=%s error=%s", kind, type(error).__name__)
        return None


def _arxiv_abstract(body: bytes) -> str | None:
    """从 arXiv Atom feed 取第一条 entry 的 summary; 错误 entry 的 summary 不是摘要。"""

    for entry in ElementTree.fromstring(body).findall(f"{{{ARXIV_ATOM_NAMESPACE}}}entry"):
        entry_id = entry.findtext(f"{{{ARXIV_ATOM_NAMESPACE}}}id") or ""
        if entry_id.startswith(ARXIV_ERROR_ENTRY_PREFIX):
            return None
        summary = entry.findtext(f"{{{ARXIV_ATOM_NAMESPACE}}}summary") or ""
        text = " ".join(summary.split())
        if text:
            return text
    return None


def _crossref_abstract(body: str) -> str | None:
    """取 Crossref work 记录里的 abstract; 多数出版商不存摘要, 没有就是 None。"""

    payload = json.loads(body)
    message = payload.get(CROSSREF_MESSAGE_FIELD) if isinstance(payload, dict) else None
    raw = message.get(CROSSREF_ABSTRACT_FIELD) if isinstance(message, dict) else None
    if not isinstance(raw, str) or not raw.strip():
        return None
    return _jats_text(raw)


def _jats_text(markup: str) -> str | None:
    """JATS 摘要片段 → 纯文本: 先按 XML 取文本, 不良构 (常见) 才退到剥标签 + 解实体。

    ``<title>`` 是 JATS 的小节标题 (出版商常写成 "Abstract"), 不属于摘要正文, 整段丢掉 ——
    与 OpenAlex 腿剥掉 ``Abstract.`` 前缀同一口径, 否则库里会存下 "Abstract Proteins are
    essential..." 这种自带标签的摘要。
    """

    body = JATS_SECTION_TITLE.sub(" ", markup)
    try:
        root = ElementTree.fromstring(f"{JATS_WRAPPER_OPEN}{body}{JATS_WRAPPER_CLOSE}")
        chunks = (chunk.strip() for chunk in root.itertext())
        text = " ".join(chunk for chunk in chunks if chunk)
    except ElementTree.ParseError:
        # Strip tags before decoding entities; otherwise "&lt;p&gt;" becomes a real tag and is stripped too.
        text = unescape(JATS_TAG.sub(" ", body))
    text = " ".join(text.split())
    return JATS_SPACE_BEFORE_PUNCTUATION.sub(r"\1", text) or None


def detect_kind(value: str) -> str:
    """判定一行自由文本是 DOI 还是 arXiv 编号: 显式前缀优先, 其次按形态。

    两个维度的先后不能反 —— arXiv 自己也发 DOI (``10.48550/arXiv.2401.12345``),
    先看 arXiv 形态就会把一个 DOI 认成 arXiv 号, 打到 arxiv.org 只换回 404。
    """

    text = (value or "").strip()
    if not text:
        raise BibliographyError(INVALID_IDENTIFIER, HTTP_BAD_REQUEST)
    lowered = text.lower()
    for kind in KIND_PRECEDENCE:
        if any(lowered.startswith(prefix) for prefix in IDENTIFIER_PREFIXES[kind]):
            return kind
    for kind in KIND_PRECEDENCE:
        if IDENTIFIER_PATTERNS[kind].fullmatch(text):
            return kind
    raise BibliographyError(INVALID_IDENTIFIER, HTTP_BAD_REQUEST)


async def fetch_identifier_bibliography(
    value: str,
    *,
    timeout: float = PLAIN_TOTAL_TIMEOUT_SECONDS,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str:
    """按用户输入的一行标识符取回 BibTeX 原文。

    导入腿要的是整条题录, 所以不在这里裁字段: 原文交给
    ``service.importer.parse_import``, 与 bib/ris 文件导入走同一套准入与归一化。
    """

    source = await _retrieve(detect_kind(value), value, timeout=timeout, transport=transport)
    return source.text
