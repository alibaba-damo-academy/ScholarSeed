"""Generate an evidence-based literature-version overview through the model gateway."""

from __future__ import annotations

import json
import logging
import re
import unicodedata
from collections.abc import Mapping, Sequence
from time import perf_counter
from typing import Annotated, Literal, NotRequired, TypedDict
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from starlette.concurrency import run_in_threadpool

from scholarseed_runtime.contract import ModelThinking
from service.literature.service.comparison import (
    DIFF_SENTENCE_BREAK,
    SENTENCE_BREAK,
    Impact,
    Preview,
    VersionDifference,
    body_page_lines,
    version_abstract,
    version_differences,
)
from service.platform.inference import (
    ModelInvocationLimits,
    ModelInvocationRequest,
    ModelInvocationStatus,
    OneShotModelProvider,
)

logger = logging.getLogger(__name__)
OVERVIEW_OUTPUT_TOKENS = 1_600
TARGET_MIN_FINDINGS = 3
MAX_FINDINGS = 7
MAX_FINDING_LENGTH = 70
ENGLISH_WORD = re.compile(r"[^\W_]+(?:['’\u2010\u2011-][^\W_]+)*")
HAN_CHARACTER = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af]")
MIN_PASSAGE_CHARS = 18
MAX_LOCATION_UNITS = 3
REFERENCE = re.compile(r"(d[1-9]\d*)\.([on])\.([1-9]\d*)(?:-([1-9]\d*))?")
STATEMENT = r"(?:Definition|Theorem|Lemma|Proposition|Corollary)\s+\d+(?:\.\d+)*(?:\s+\([^)]*\))?\."
ALGORITHM = r"Algorithm\s+\d+\b"
BLOCK_START = re.compile(rf"\s+(?={STATEMENT}|{ALGORITHM})")
FORMAL_STATEMENT = re.compile(STATEMENT)
ALGORITHM_START = re.compile(ALGORITHM)
ALGORITHM_STEP = re.compile(r"\s+(?=\d{1,2}:\s+[A-Za-z])|(?<=:)\s+(?=[`ℓA-Za-z]\s*=)")
NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
EDITORIAL_CHANGE = re.compile(
    r"作者(?:名单|排序|署名)|(?:新增|加入|增列|添加).{0,24}为作者|"
    r"章节(?:改名|重命名|更名|重排)|(?:将|把).{0,28}(?:章节|标题).{0,15}(?:改为|重命名|更名)|"
    r"(?:摘要|结论|讨论)(?:部分|章节)?(?:主要|更)?(?:强调|侧重|简化为)|"
    r"\bauthor(?:ship| list)\b|\brenam\w+ (?:the )?(?:chapter|section|heading)\b",
    re.IGNORECASE,
)
PREVIEW_PURPOSE = "literature_version_preview"
PREVIEW_MODEL = "qwen3.8-max"
FindingCategory = Literal["method", "result", "conclusion"]
OUTPUT_LANGUAGE_INSTRUCTIONS = {
    "zh": (
        "以简体中文撰写每一点的标题和概括，即使论文是英文。专业缩写、算法名和变量可保留原样。"
        f"标题以 6–12 字为宜，概括尽量控制在 50 字内，两者合计最多 {MAX_FINDING_LENGTH} 个字符，"
        "含标点、字母、数字和空格。概括用中文句号「。」结束。"
    ),
    "en": (
        "Write every finding title and summary in English, regardless of the language of the papers. "
        "Keep technical identifiers and abbreviations. "
        f"Use at most {MAX_FINDING_LENGTH} words across the title and summary together. "
        "Count contractions and hyphenated words as one word each. Exclude standalone punctuation. "
        "End the summary with a period."
    ),
}
INSTRUCTIONS = f"""你在为读过旧版论文的研究者写更新前瞻。
结合两版摘要理解研究目标，逐条核对有编号的 diff，分别检查三类重要更新：
1. 方法或算法怎样改变，例如研究设计、算法流程、关键假设或评估方法。
2. 主要结果怎样变化，例如指标趋势、模型排名或统计显著性。
3. 结论怎样改变，例如主要主张被修正，或适用范围扩大、缩小。
先为每点选出两版中讨论同一对象、指标或实验设置的最小证据，再写概括。每点只陈述一项变化。
结论涉及排名或统计检验时，逐一核对谁排名靠前、谁是比较对象、检验比较的是哪一组；保留原文的强度和范围。
对照全部相关片段核实数字、实验条件和机制。选择实际增加的实验、改变的结论和算法，跳过搬移和同义改写。
同一算法由伪代码改成文字、同一结论措辞更强、或某项内容在一个片段里未出现，都不足以判断做法或结论变了。
对「仅确认」「不再有效」「取消」等判断，必须找到新版明确排除原主张的证据；新版改写或省略一句话时，查看同一实验、算法或结论的其他片段。
如果新版给出收益和代价，概括这一权衡；旧版已验证的性质，不因为新版在结论中重述就算新增验证。
按对理解和复现的影响从高到低排列，证据充足时选 {TARGET_MIN_FINDINGS}–{MAX_FINDINGS} 个独立变化。
证据较少时列出能确认的变化。忽略排版、同义改写和原文搬移。没有可确认的更新时返回空 findings。
写简短标题和一句完整概括，写清两版的具体变化，保留适用条件。提交前检查每点的长度和两个位置编号。
输出 JSON，包含 impact 和已排序的 findings。影响核心方法、关键结果或主要结论时，impact 取 core。
每点只输出 title、sentences、category 和 locations。sentences 是只含一句概括的数组。
按该点的主要变化填写一个 category：研究设计、方法或算法为 method，实验发现或统计结果为 result，解释、适用范围或研究主张为 conclusion。
locations.original 复制 old 或 old_context 中标有 .o. 的完整编号；locations.updated 复制 new 或 new_context 中标有 .n. 的完整编号。
例如旧位置 d24.o.2，新位置 d24.n.1，两个编号必须来自各自一侧。算法变化选具体步骤。只在单段不够时选连续范围，如 d24.n.1-2，最多 {MAX_LOCATION_UNITS} 段。
对真正新增或删除的内容，另一版位置可用同主题的落点作为对照。只输出具体编号。"""


class SourceLocations(BaseModel):
    model_config = ConfigDict(extra="forbid")
    original: NonEmptyText
    updated: NonEmptyText


class PreviewFinding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: NonEmptyText
    sentences: list[NonEmptyText] = Field(min_length=1, max_length=1)
    category: FindingCategory
    locations: SourceLocations


class VersionOverview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    findings: list[PreviewFinding] = Field(max_length=MAX_FINDINGS)
    impact: Impact


class PreviewSegment(TypedDict):
    page: int
    text: str


class PreviewPassage(PreviewSegment):
    segments: NotRequired[list[PreviewSegment]]


class PreviewSources(TypedDict):
    original: PreviewPassage | None
    updated: PreviewPassage | None


class PreviewSection(TypedDict):
    title: str
    sentences: list[str]
    category: FindingCategory
    sources: PreviewSources


class GeneratedPreview(TypedDict):
    sections: list[PreviewSection]
    preview: str
    impact: Impact
    state: NotRequired[Literal["unchanged"]]


class NumberedDifference(TypedDict):
    section: str
    old: dict[str, str]
    new: dict[str, str]
    old_context: NotRequired[dict[str, str]]
    new_context: NotRequired[dict[str, str]]


def _numbered_units(fragment: str, prefix: str) -> dict[str, str]:
    units: list[str] = []
    for block in BLOCK_START.split(fragment.strip()):
        if ALGORITHM_START.match(block):
            parts = ALGORITHM_STEP.split(block)
        elif FORMAL_STATEMENT.match(block):
            parts = [block]
        else:
            parts = DIFF_SENTENCE_BREAK.split(block)
        units.extend(part.strip() for part in parts if part.strip())
    return {f"{prefix}.{index}": unit for index, unit in enumerate(units, 1)}


def _numbered_difference(identifier: str, change: VersionDifference) -> NumberedDifference:
    old, new = f"{identifier}.o", f"{identifier}.n"
    numbered: NumberedDifference = {
        "section": change["section"],
        "old": _numbered_units(change["old"], old),
        "new": _numbered_units(change["new"], new),
    }
    if not numbered["old"] and (context := change.get("old_context")):
        numbered["old_context"] = _numbered_units(context, old)
    if not numbered["new"] and (context := change.get("new_context")):
        numbered["new_context"] = _numbered_units(context, new)
    return numbered


def _location_excerpt(
    changes: Mapping[str, NumberedDifference], location: str, side: Literal["o", "n"]
) -> str:
    match = REFERENCE.fullmatch(location)
    if not match:
        return ""
    identifier, referenced_side, first, last = match.groups()
    change = changes.get(identifier)
    if referenced_side != side or change is None:
        return ""
    start, end = int(first), int(last or first)
    units = (
        change["old"] or change.get("old_context", {})
        if side == "o"
        else (change["new"] or change.get("new_context", {}))
    )
    if end < start or end - start >= MAX_LOCATION_UNITS:
        return ""
    excerpts = [units.get(f"{identifier}.{side}.{index}", "") for index in range(start, end + 1)]
    return " ".join(excerpts) if all(excerpts) else ""


def _normalized_passage(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).replace("\u00ad", "-").split())


def _find_passage(pages: Sequence[str], fragment: str) -> PreviewPassage | None:
    passage = _normalized_passage(fragment)
    if len(passage) < MIN_PASSAGE_CHARS:
        return None
    full_pages = [_normalized_passage(page) for page in pages]
    body_pages = [" ".join(lines) for lines in body_page_lines(pages)]
    joined_pages = [
        (number, len(first), f"{first} {second}")
        for number, (first, second) in enumerate(zip(body_pages, body_pages[1:]), 1)
        if first and second
    ]
    pattern = re.compile(re.escape(passage), re.IGNORECASE)
    matches: list[PreviewPassage] = []
    for number, (full, body) in enumerate(zip(full_pages, body_pages, strict=True), 1):
        located = list(pattern.finditer(full)) or list(pattern.finditer(body))
        matches.extend({"page": number, "text": match.group()} for match in located)
    for number, boundary, joined in joined_pages:
        for match in pattern.finditer(joined):
            if match.start() < boundary < match.end() - 1:
                matches.append(
                    {
                        "page": number,
                        "text": match.group(),
                        "segments": [
                            {"page": number, "text": joined[match.start() : boundary]},
                            {"page": number + 1, "text": joined[boundary + 1 : match.end()]},
                        ],
                    }
                )
    return matches[0] if len(matches) == 1 else None


def comparison_sources(
    previous: Sequence[str],
    updated: Sequence[str],
    changes: Mapping[str, NumberedDifference],
    locations: SourceLocations,
) -> PreviewSources:
    old = _location_excerpt(changes, locations.original, "o")
    new = _location_excerpt(changes, locations.updated, "n")
    original_diff = locations.original.partition(".")[0]
    updated_diff = locations.updated.partition(".")[0]
    if old and new and original_diff == updated_diff:
        difference = changes[original_diff]
        if ALGORITHM_START.match(old) and (statement := FORMAL_STATEMENT.match(new)):
            old = _matching_statement(difference["old"], statement.group()) or old
        elif ALGORITHM_START.match(new) and (statement := FORMAL_STATEMENT.match(old)):
            new = _matching_statement(difference["new"], statement.group()) or new
    return {
        "original": _find_passage(previous, old),
        "updated": _find_passage(updated, new),
    }


def _matching_statement(units: Mapping[str, str], label: str) -> str:
    matches = [unit for unit in units.values() if unit.startswith(label)]
    return matches[0] if len(matches) == 1 else ""


def _supported_findings(
    answer: VersionOverview, changes: Mapping[str, NumberedDifference], language: str
) -> list[PreviewFinding]:
    chinese = language == "zh"
    period = "。" if chinese else "."
    findings: dict[str, PreviewFinding] = {}
    for item in answer.findings:
        sentence = item.sentences[0]
        length = (
            len(item.title) + len(sentence)
            if chinese
            else len(ENGLISH_WORD.findall(f"{item.title} {sentence}"))
        )
        body = sentence[:-1].rstrip()
        if (
            length > MAX_FINDING_LENGTH
            or not sentence.endswith(period)
            or bool(HAN_CHARACTER.search(item.title)) != chinese
            or bool(HAN_CHARACTER.search(body)) != chinese
            or not any(char.isalpha() for char in body)
            or body.endswith((".", "…"))
            or any(mark in body for mark in "。！？!?\r\n")
            or SENTENCE_BREAK.search(sentence)
        ):
            continue
        old = _location_excerpt(changes, item.locations.original, "o")
        new = _location_excerpt(changes, item.locations.updated, "n")
        if (
            not old
            or not new
            or _normalized_passage(old).casefold() == _normalized_passage(new).casefold()
            or EDITORIAL_CHANGE.search(f"{item.title} {sentence}")
        ):
            continue
        findings.setdefault(item.title.casefold(), item)
    return list(findings.values())


async def _request(
    model: OneShotModelProvider,
    *,
    owner: str,
    user: str,
    language: str,
    data: dict,
) -> VersionOverview | None:
    input_text = json.dumps(data, ensure_ascii=False)
    instructions = f"{OUTPUT_LANGUAGE_INSTRUCTIONS[language]}\n\n{INSTRUCTIONS}"
    started = perf_counter()
    result = await model.invoke(
        ModelInvocationRequest(
            invocation_id=uuid4().hex,
            owner_id=owner,
            user_id=user,
            project_id="",
            purpose=PREVIEW_PURPOSE,
            model_key=PREVIEW_MODEL,
            instructions=instructions,
            input_text=input_text,
            limits=ModelInvocationLimits(
                len(input_text) + len(instructions), OVERVIEW_OUTPUT_TOKENS
            ),
            json_output=True,
            output_schema=VersionOverview.model_json_schema(),
            require_tool_free=True,
            exact_model=True,
            thinking=ModelThinking(enabled=False),
        )
    )
    logger.info(
        "%s model=%s status=%s elapsed_ms=%d input_tokens=%d output_tokens=%d error_code=%s",
        PREVIEW_PURPOSE,
        PREVIEW_MODEL,
        result.status.value,
        (perf_counter() - started) * 1000,
        result.usage.input_tokens,
        result.usage.output_tokens,
        result.error_code,
    )
    if result.status != ModelInvocationStatus.COMPLETED:
        return None
    try:
        return VersionOverview.model_validate_json(result.output_text)
    except ValidationError:
        logger.info("%s invalid_model_output", PREVIEW_PURPOSE)
        return None


async def generate_preview(
    previous: Sequence[str],
    updated: Sequence[str],
    local: Preview,
    model: OneShotModelProvider,
    *,
    owner: str,
    user: str,
    language: str,
) -> GeneratedPreview | None:
    if local["state"] != "changed":
        return None
    started = perf_counter()
    candidates = await run_in_threadpool(version_differences, previous, updated)
    logger.info(
        "literature_version_diff_local elapsed_ms=%d candidates=%d",
        (perf_counter() - started) * 1000,
        len(candidates),
    )
    if not candidates:
        return {"state": "unchanged", "sections": [], "preview": "", "impact": "uncertain"}

    changes: dict[str, NumberedDifference] = {}
    for index, change in enumerate(candidates, 1):
        identifier = f"d{index}"
        changes[identifier] = _numbered_difference(identifier, change)
    evidence = {
        "language": language,
        "old_abstract": version_abstract(previous),
        "new_abstract": version_abstract(updated),
        "changes": [{"id": identifier, **change} for identifier, change in changes.items()],
    }
    overview = await _request(model, owner=owner, user=user, language=language, data=evidence)
    if not overview:
        return None
    if not overview.findings:
        return {"state": "unchanged", "sections": [], "preview": "", "impact": "uncertain"}

    findings = _supported_findings(overview, changes, language)
    sections: list[PreviewSection] = []
    for finding in findings:
        sources = comparison_sources(previous, updated, changes, finding.locations)
        if sources["original"] and sources["updated"]:
            sections.append(
                {
                    "title": finding.title,
                    "sentences": finding.sentences,
                    "category": finding.category,
                    "sources": sources,
                }
            )
    if len(sections) != len(overview.findings):
        logger.info(
            "literature_version_preview insufficient_grounded_findings returned=%d grounded=%d",
            len(overview.findings),
            len(sections),
        )
    if not sections:
        return None
    separator = "" if language == "zh" else " "
    return {
        "sections": sections,
        "preview": "\n\n".join(
            f"{section['title']}\n{separator.join(section['sentences'])}" for section in sections
        ),
        "impact": overview.impact,
    }
