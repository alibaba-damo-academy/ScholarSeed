"""Generate an evidence-based literature-version overview through the model gateway."""

from __future__ import annotations

import json
import logging
import re
from collections import Counter
from collections.abc import Mapping, Sequence
from textwrap import wrap
from time import perf_counter
from typing import Annotated, Literal, NotRequired, TypedDict
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from starlette.concurrency import run_in_threadpool

from scholarseed_runtime.contract import ModelThinking
from service.literature.service.comparison import (
    ANALYSIS_EVIDENCE,
    CROSS_REFERENCE,
    DIFF_SENTENCE_BREAK,
    REPRODUCIBILITY_EVIDENCE,
    SENTENCE_BREAK,
    Impact,
    Preview,
    VersionDifference,
    body_page_lines,
    normalize_pdf_text,
    reference_passages,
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
MAX_FINDINGS = 7
MAX_BATCH_DIFFERENCES = 16
MAX_FINDING_LENGTH = 70
ENGLISH_WORD = re.compile(r"[^\W_]+(?:['’\u2010\u2011-][^\W_]+)*")
HAN_CHARACTER = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af]")
MIN_PASSAGE_CHARS = 18
MAX_LOCATION_UNITS = 6
REVIEW_CONTEXT_CHARS = 650
REVIEW_RELATED_PASSAGES = 2
MIN_RELATED_TERM_LENGTH = 4
RELATED_TERM_PREFIX_CHARS = 5
SCOPE_CONTEXT_CHARS = 1_800
CASE_SCOPE = re.compile(
    r"(?:^|(?<=[.!?])\s+)(?:In (?:the|our|this) (?:(?:first|second|former|latter) )?"
    r"(?:case|experiment|study|comparison)|When|If|For (?:the|this|these|our) (?:experiment|case|study|dataset|data set))\b",
    re.IGNORECASE,
)
RESULT_CLAIM = re.compile(
    r"\b(?:performance|outperform\w*|errors?|results?|powerful|significant)\b", re.IGNORECASE
)
LINK_CLAIM = re.compile(r"\b(?:links?|urls?|websites?)\b|链接|网址", re.IGNORECASE)
REFERENCE = re.compile(r"(d[1-9]\d*)\.([on])\.([1-9]\d*)(?:-([1-9]\d*))?")
STATEMENT = r"(?:Definition|Theorem|Lemma|Proposition|Corollary)\s+\d+(?:\.\d+)*(?:\s+\([^)]*\))?\."
ALGORITHM = r"Algorithm\s+\d+\b"
BLOCK_START = re.compile(rf"\s+(?={STATEMENT}|{ALGORITHM})")
FORMAL_STATEMENT = re.compile(STATEMENT)
ALGORITHM_START = re.compile(ALGORITHM)
ALGORITHM_STEP = re.compile(r"\s+(?=\d{1,2}:\s+[A-Za-z])|(?<=:)\s+(?=[`ℓA-Za-z]\s*=)")
NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
COMPARISON_SCOPE = re.compile(
    r"\bonly (?:report|include|consider|evaluate|analy[sz]e|compare)\b|"
    r"\b(?:restricted|limited) to\b|(?:仅|只)(?:报告|纳入|分析|评估|比较)",
    re.IGNORECASE,
)
FIGURE_CAPTION = re.compile(r"\b(?:Figure|Fig\.)\s+\d+[a-z]?\s*:", re.IGNORECASE)
PSEUDOCODE_SOURCE = re.compile(r"\bend (?:if|for|while)\b", re.IGNORECASE)
NOVELTY_CLAIM = re.compile(
    r"新增|首次|正式定义|\b(?:introduc\w*|add(?:ed|s)?|newly)\b|\bnew (?:method|algorithm|definition)\b",
    re.IGNORECASE,
)
WITHDRAWAL_CLAIM = re.compile(
    r"(?:移除|删除|删去|撤回|撤销|回撤).{0,24}(?:结论|主张|判断|论断)|"
    r"(?:结论|主张|判断).{0,16}(?:撤回|失效|不再成立|收紧|缩小|缩减)|"
    r"新版(?:仅|只)(?:确认|证实|验证).{0,24}(?:有效|成立)|"
    r"\b(?:retract\w*|withdraw\w*|remov\w*|drop\w*).{0,45}\b(?:claim|conclusion|finding)s?\b",
    re.IGNORECASE,
)
EXPLICIT_DENIAL = re.compile(
    r"\b(?:not|never|cannot|invalid|incorrect|disprov\w*)\b|\b(?:no longer|only|limited to|restricted to)\b|"
    r"不成立|无效|不正确|否定|撤销|撤回|不再(?:适用|有效|支持)",
    re.IGNORECASE,
)
OLD_PLANNED_ONLY_CLAIM = re.compile(
    r"旧版.{0,12}(?:仅|只).{0,32}(?:待研究|展望|设想|未来|潜在)|"
    r"\b(?:old|previous|original) version.{0,35}\bonly (?:proposed|hypothesized|planned)\b",
    re.IGNORECASE,
)
OLD_ACTUAL_USE = re.compile(
    r"\bwe (?:set|use[ds]?|adopt(?:ed)?|implement(?:ed)?|perform(?:ed)?|conduct(?:ed)?)\b|"
    r"已(?:采用|实现|进行|验证)",
    re.IGNORECASE,
)
COMPLETION_CLAIM = re.compile(
    r"(?:由|从).{0,24}(?:展望|计划|未来|设想).{0,24}(?:变|转|实现)|\bfrom (?:a )?(?:future|planned|proposed|hypothetical).{0,80}\bto\b",
    re.IGNORECASE,
)
COMPLETION_EVIDENCE = re.compile(
    r"\b(?:implemented|performed|conducted|tested|evaluated|observed|proved|proven|confirmed|demonstrated|released|available)\b|完成|实现|验证|发布",
    re.IGNORECASE,
)
FORMALIZATION_CLAIM = re.compile(r"正式定义|形式定义|\bformal definition\b", re.IGNORECASE)
DEFINITION_EVIDENCE = re.compile(
    r"(?:^|[.!?]\s+)Definition\s+\d+|\b(?:defined as|we(?: may)? define|if and only if|iff)\b|定义为|当且仅当",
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
        "先给必要条件留出长度，再写新版的方法或结果；旧版对照由两侧原文呈现。"
        "条件较多时，不要再写一遍“旧版称……，新版改为……”。"
        "建议标题与概括合计控制在55字左右，给英文变量和标点留出余量。"
        "可用句式“在[必要条件]下，[对象][变化]。”；删除背景、重复的旧版说明和机制解释，保留条件。"
    ),
    "en": (
        "Write every finding title and summary in English, regardless of the language of the papers. "
        "Keep technical identifiers and abbreviations. "
        f"Use at most {MAX_FINDING_LENGTH} words across the title and summary together. "
        "Count contractions and hyphenated words as one word each. Exclude standalone punctuation. "
        "End the summary with a period."
    ),
}
INSTRUCTIONS = f"""你为读过旧版论文的研究者写更新前瞻。只比较正文与附录中的文字，跳过行间公式、图片、图内文字。正文用文字报告的方法、实验和结果可以采用。
先选证据，再写概括：
1. 对照编号片段及同主题上下文，确认两版讨论的对象、实验和配置。old_nearby、new_nearby、new_setup_context用于理解；引用只能从original_locations、updated_locations逐字复制。每条只陈述一项变化，选同主题的双边原文，优先选同时包含设定和结果的完整片段。
实验有明确的文字比较结果时，优先写得到了什么结果，不要只列重复次数、统计量或检验名称。若设定句与结果句分开，选择列表中覆盖两句的连续范围编号；概括说A比B更强时，选中的出处必须包含这个比较，不能只选报告平均值或重复次数的句子。
2. 方法、主要结果、结论或适用条件实际改变才入选。新实验验证、代码或材料从计划公开到实际可用属于更新。样本量与维数、训练时间与推理时间是不同变量，变量或方向的修正不能当成同义改写；概括要明确新版采用的变量。已有算法重述、公式等价改写、章节搬移、语气改变和术语命名变化不算新增；把数学对象称呼得更具体而没有改变计算、适用对象或结论，也不算更新。讨论不能写成正式定义。仅发现某句被删时，不能生成“删除某设定”“不再声明某做法”等条目；这只描述文字缺失，不能证明研究做法已变。回撤必须有新版明确否定。
同一观察在笼统指标与统计术语之间改写，若没有新实验、数值、方向或范围变化，不算新结果。例如仅将“差异不显著”改述为“表现相近或竞争力接近”，不能单列更新。
依赖或框架版本号更新本身不算方法变化，除非正文明确报告它引起了新的方法、行为或实验结果。不要把同一种方法附上新版本号后报成新方法。
3. 把每个结果限定到它自己的子实验：分布、组别、数据范围、年份、时间预算及比较对象中会改变解读的条件必须进入概括。一个算例有多种设置时，不能把某一设置的结果写成全部设置的结论。原文筛选同一对象同时满足多个条件时，必须保留交集关系。例如“仅比较同年同时完成A、B两档预算的框架”可概括为“同年均完成A、B评估的框架中……”，不能概括为“同年A、B预算对比中……”；后者也可能包含只参加一档预算的框架。原文同时限定均值与方差关系时，概括也必须写全两者，例如“异均值、等方差”，仅写“均值差异的高斯实验”仍缺少方差条件。年份、预算及数量用阿拉伯数字。保留可能性和趋势强度。
4. 概括只陈述新版已确认的正面事实，不概述旧版内容。新旧对照已经由双边引文呈现，不要再写“旧版仅/未/不再”、whereas the old version、previously only、instead of等旧版对照。真正新增的研究允许旧版引文作为同主题背景，但背景不能被说成旧版仅有的内容。当前实现的代码量、耗时或内存观察值不等于强制上限；除非原文有明确规范性要求，否则只能描述观察到的量级，不能写成必须或上限。
PDF抽取可能把页尾脚注拼在下一页正文前。工具、依赖版本和数值须有明确的归属；不能仅因版本脚注与下一段方法相邻，就声称该方法采用了这个版本。脚注编号或正文没有明确对应时，不作这种归属。
5. 两版都有同一种材料、只是地址变化时写链接更新；两边都引用实际含网址的句子，脚注也有效，不选附近版本表。
按重要性返回0–{MAX_FINDINGS}个独立变化。优先保留条件、方向或实证发生变化的发现，再考虑实现与链接细节。already_reported是已确认的条目，只补充独立变化；同一结论与支撑它的实验合为一点，不要换个出处再报一次。无可确认变化时返回空findings。
输出JSON：impact为core（核心方法、关键结果或主张变化）、extension（补充实验或实现）或uncertain；不要求core。每条包含title、sentences（仅一句完整概括）、category（method/result/conclusion）、locations（original和updated编号）。original只能取original_locations中的一个完整字符串，例如d3.o.2-4；updated只能取updated_locations中的一个完整字符串，例如d3.n.1。不要输出页码、行号、数组下标或自行拼接编号。按主要变化选择类别。输出前检查长度及双边编号。"""
REVIEW_INSTRUCTIONS = """核对drafts，纠正初稿并补回有充分证据的重要遗漏。先看original_context、original_related和updated_context，确认同一实验，找旧版反例。updated_scope若限定当前结果，摘要和新版出处都要包含对应条件，尤其年份、组别与预算；不要拿另一子实验的设定限制当前结果。优先缩短标题和旧版复述，保留条件及结果。
original_matches单列了旧版直接命中的原句，先逐句与新版方法和结果对照。正文可能被跨页、算法或图表插页分隔；只要这些旧句已说明相同流程、条件、参数或结果，就不能报为新增。不能只看选中的旧版背景句而忽略这些原句，也不要把跨页后续正文当作新版才有。
先区分方法重述与新实验结果：旧版介绍同一检验、理论性质或研究设想，不等于已实际报告同一数据、配置和对照下的实测结果。新增实验的实测比较可以入选；不要让重复次数、统计量或检验名称替代正文已明确给出的比较结果。出处同时覆盖设定与结果时，优先选完整范围。
删除摘要里对旧版内容的概述，只保留新版正面事实；双边原文承担版本对照。旧版已有方法的重述、搬移或语气变化不能报为新增；新实验对旧方法的验证可以入选。检查新旧变量和方向，不把样本量与维数等不同变量的修正当成术语变化。只保留双边原文可核对的变化，无有效条目则返回空findings。"""
REPAIR_INSTRUCTIONS = f"""drafts 中仅包含未通过定位或格式校验的条目。只修复这些条目，不要重复 retained 中已保留的更新。
结果涉及 updated_scope 时，概括和新版选中的出处都必须覆盖其中限定的年份、时间预算和组别。保留具体数值，不要仅写“更高预算”或“部分框架”。
位置必须逐字复制原文位置列表中的编号。简体中文标题和完整一句合计不得超过 {MAX_FINDING_LENGTH} 字符，出现适用范围时优先缩短标题及其他描述。
drafts中的length是当前标题与概括长度，length_unit标明字符数或单词数，max_length是硬上限。先把每条压缩到55字左右，再检查必要条件。保留条件和结果，删掉旧版复述、背景与解释；不能只略微缩短已经超限的长句。
无法同时满足原文、适用范围及格式要求时，省略该条。"""
VERIFICATION_INSTRUCTIONS = """核验唯一一条draft，只返回supported、substantive、scope_covered三个布尔值，不改写。
supported：概括是否只陈述新版引文明确支持的方法、结果及数值。摘要若概述旧版内容，返回false，交修复步骤改写为新版正面事实；尤其不能从旧版选中片段仅有某内容推出旧版全篇仅有该内容。original_context、original_related、updated_context帮助确认主题与反例。真正新增的实验可用旧版同主题背景作对照，但摘要不概述旧版。
概括只陈述新版引文逐字明确报告的比较结果时，旧版出处仅为同主题背景不能成为supported=false的理由。旧版是否已有同一实验由substantive独立判断，不能把这个判断混入supported。
跨页相邻不代表语义归属。若概括把页尾的依赖版本脚注用于限定下一页的方法，而正文或脚注编号没有明确对应，supported=false；即使抽取文本把两者连在一起也不成立。
substantive：两版是否有实际的方法、实验、结果、适用范围或可复现性变化。已有方法新增实验验证、实现从计划提供到实际可用可以为true。样本量与维数、训练与推理时间等是不同变量，变量或方向的修正也会改变含义。数学对象称呼更具体但计算、适用对象及结论未变时为false。重述、术语命名、同义改写、公式等价表示、章节搬移、语气改变及单纯删除为false。“删除某设定”“不再声明某做法”若仅由旧句在新版缺失得出，substantive=false，即使这句话准确描述了删文。回撤需要新版明确否定。
先逐句检查original_matches中的旧版原句。标题写“新增”而旧版原句已说明同一流程、操作条件及阈值时，substantive=false，即使摘要只写“推荐”而没有“新增”二字。算法插页导致旧版正文分隔在不相邻的页面，仍然属于旧版已有内容；新版连在一起或改成更清楚的文字不是新增算法。
对于实测结果，只有旧版也实际报告了同一数据、配置及对照下的实验结果，才按重复处理。旧版已有检验方法或理论描述而新版新增实证验证时，准确报告新实验及其结果仍可substantive=true。
同一观察只在笼统指标和统计术语间改写，没有新实验、数值、方向或范围变化时，substantive=false；例如“差异不显著”改为“表现相近或竞争力接近”，准确转述新版措辞仍不能证明新结果。
依赖或框架版本号变化但方法、行为及实验结果未变时，substantive=false。同一种方法只附上新的依赖版本号，不能算新方法。
scope_covered：概括是否保留当前结果的必要适用条件。逐一核对所选引文和updated_context中同一子实验的分布、组别、数据范围、比较对象、年份和预算。省略条件若会让结论被用于另一子实验或另一组数据，则为false。原文只比较“同年同时完成A、B两档评估的框架”时，摘要“同年A、B预算对比中”必须判false；必须明确“同年均完成A、B评估的框架中”这一对象交集。原文同时限定均值与方差关系时，摘要必须两者写全；“均值差异的高斯实验”没有说明方差关系，必须判false，即使另有样本量、维数等数字；“异均值、等方差的高斯实验”才覆盖这两个条件。不能用“在实验中”代替具体条件。其他子实验设定、不会改变结论含义的常规实现细节无需全部写入。
原文对当前实现代码量、耗时或内存的观察不能概括成强制上限、必须或不得超过；只有明确的规范性要求才支持这类概括。
一个判断成立不代表其他判断成立。准确描述措辞编辑可以supported=true但substantive=false。保留原文的可能性、趋势和比较方向，忽略图片与行间公式差异。"""


class PreviewModelUnavailable(RuntimeError):
    """Stop this preview when the provider cannot complete a model request."""


class SourceLocations(BaseModel):
    model_config = ConfigDict(extra="forbid")
    original: NonEmptyText = Field(pattern=r"^d[1-9]\d*\.o\.[1-9]\d*(?:-[1-9]\d*)?$")
    updated: NonEmptyText = Field(pattern=r"^d[1-9]\d*\.n\.[1-9]\d*(?:-[1-9]\d*)?$")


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


class VerificationVerdict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    supported: bool
    substantive: bool
    scope_covered: bool


class PreviewLineRange(TypedDict, total=False):
    line_start: int
    line_end: int


class PreviewSegment(PreviewLineRange):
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
    old_nearby: NotRequired[str]
    new_nearby: NotRequired[str]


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
    if context := change.get("old_context"):
        if numbered["old"]:
            numbered["old_nearby"] = context
        else:
            numbered["old_context"] = _numbered_units(context, old)
    if context := change.get("new_context"):
        if numbered["new"]:
            numbered["new_nearby"] = context
        else:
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


class PassageIndex:
    def __init__(self, pages: Sequence[str]) -> None:
        self.pages = [normalize_pdf_text(page) for page in pages]
        self.line_ranges: list[list[tuple[int, int, int]]] = []
        for page in pages:
            ranges, offset = [], 0
            for number, line in enumerate(page.split("\n"), 1):
                value = normalize_pdf_text(line)
                if value:
                    ranges.append((offset, offset + len(value), number))
                    offset += len(value) + 1
            self.line_ranges.append(ranges)
        body_pages = [" ".join(lines) for lines in body_page_lines(pages)]
        self.boundaries = [
            (number, len(first), f"{first} {second}")
            for number, (first, second) in enumerate(zip(body_pages, body_pages[1:]), 1)
            if first and second
        ]

    def _lines(self, page: int, start: int, end: int) -> PreviewLineRange:
        numbers = [
            number
            for left, right, number in self.line_ranges[page - 1]
            if left < end and right > start
        ]
        return {"line_start": min(numbers), "line_end": max(numbers)} if numbers else {}

    def find(self, fragment: str) -> PreviewPassage | None:
        passage = normalize_pdf_text(fragment)
        if len(passage) < MIN_PASSAGE_CHARS:
            return None
        pattern = re.compile(re.escape(passage), re.IGNORECASE)
        matches: list[PreviewPassage] = [
            {
                "page": number,
                "text": match.group(),
                **self._lines(number, match.start(), match.end()),
            }
            for number, full in enumerate(self.pages, 1)
            for match in pattern.finditer(full)
        ]
        for number, boundary, joined in self.boundaries:
            for match in pattern.finditer(joined):
                if not match.start() < boundary < match.end() - 1:
                    continue
                first = joined[match.start() : boundary]
                second = joined[boundary + 1 : match.end()]
                if (
                    min(len(first), len(second)) < MIN_PASSAGE_CHARS
                    or self.pages[number - 1].casefold().count(first.casefold()) != 1
                    or self.pages[number].casefold().count(second.casefold()) != 1
                ):
                    continue
                matches.append(
                    {
                        "page": number,
                        "text": match.group(),
                        "segments": [
                            {
                                "page": number,
                                "text": first,
                                **self._lines(
                                    number,
                                    self.pages[number - 1].find(first),
                                    self.pages[number - 1].find(first) + len(first),
                                ),
                            },
                            {
                                "page": number + 1,
                                "text": second,
                                **self._lines(
                                    number + 1,
                                    self.pages[number].find(second),
                                    self.pages[number].find(second) + len(second),
                                ),
                            },
                        ],
                    }
                )
        return matches[0] if len(matches) == 1 else None


def _has_display_math(pages: Sequence[str], passage: PreviewPassage) -> bool:
    for segment in passage.get("segments") or [passage]:
        lines = [normalize_pdf_text(line) for line in pages[segment["page"] - 1].splitlines()]
        lines = [line for line in lines if line]
        start = " ".join(lines).find(segment["text"])
        if start < 0:
            continue
        end = start + len(segment["text"])
        offset = 0
        for line in lines:
            line_end = offset + len(line)
            if offset < end and line_end > start:
                if re.search(r"[=∑∫←]", line) and not re.search(
                    r"\b[A-Za-z]{3,}\b|[\u3400-\u9fff]{2}", line
                ):
                    return True
            offset = line_end + 1
    return False


def _available_locations(
    index: PassageIndex,
    changes: Mapping[str, NumberedDifference],
    identifier: str,
    side: Literal["o", "n"],
    units: Mapping[str, str],
    pages: Sequence[str],
) -> dict[str, PreviewPassage]:
    locations = {}
    for start in range(1, len(units) + 1):
        for end in range(start, min(start + MAX_LOCATION_UNITS, len(units) + 1)):
            label = f"{identifier}.{side}.{start}"
            if end > start:
                label = f"{label}-{end}"
            if passage := index.find(_location_excerpt(changes, label, side)):
                if (
                    not _has_display_math(pages, passage)
                    and not FIGURE_CAPTION.search(passage["text"])
                    and not PSEUDOCODE_SOURCE.search(passage["text"])
                ):
                    locations[label] = passage
    return locations


def _visible_units(
    units: Mapping[str, str], locations: Mapping[str, PreviewPassage]
) -> dict[str, str]:
    covered: set[str] = set()
    for label in locations:
        if match := REFERENCE.fullmatch(label):
            identifier, side, first, last = match.groups()
            covered.update(
                f"{identifier}.{side}.{index}"
                for index in range(int(first), int(last or first) + 1)
            )
    return {label: text for label, text in units.items() if label in covered}


def _result_excerpt(index: PassageIndex, passage: PreviewPassage) -> PreviewPassage | None:
    if passage.get("segments") or ANALYSIS_EVIDENCE.search(passage["text"]):
        return None
    full = index.pages[passage["page"] - 1]
    start = full.find(passage["text"])
    if start < 0:
        return None
    following = DIFF_SENTENCE_BREAK.split(full[start + len(passage["text"]) :].strip())[0]
    if len(following) > REVIEW_CONTEXT_CHARS or not ANALYSIS_EVIDENCE.search(following):
        return None
    return index.find(passage["text"] + " " + following)


def _scope_excerpt(index: PassageIndex, passage: PreviewPassage) -> PreviewPassage | None:
    if passage.get("segments") or not RESULT_CLAIM.search(passage["text"]):
        return None
    full = index.pages[passage["page"] - 1]
    start = full.find(passage["text"])
    if start < 0:
        return None
    before = full[max(0, start - SCOPE_CONTEXT_CHARS) : start]
    matches = list(CASE_SCOPE.finditer(before))
    if not matches:
        return None
    prefix = before[matches[0].start() :].lstrip()
    return index.find(
        prefix + passage["text"] if prefix.endswith(" ") else prefix + " " + passage["text"]
    )


def _grounding(
    previous: Sequence[str], updated: Sequence[str], changes: Mapping[str, NumberedDifference]
) -> tuple[list[dict], dict[str, PreviewPassage], dict[str, PreviewPassage]]:
    original_index, updated_index = PassageIndex(previous), PassageIndex(updated)
    model_changes: list[dict] = []
    original: dict[str, PreviewPassage] = {}
    revised: dict[str, PreviewPassage] = {}
    for identifier, change in changes.items():
        old = _available_locations(
            original_index,
            changes,
            identifier,
            "o",
            change["old"] or change.get("old_context", {}),
            previous,
        )
        new = _available_locations(
            updated_index,
            changes,
            identifier,
            "n",
            change["new"] or change.get("new_context", {}),
            updated,
        )
        # A separate complete unit makes unchanged experimental setup citable as well.
        contexts = {
            scoped["text"]: scoped
            for passage in new.values()
            if (scoped := _scope_excerpt(updated_index, passage)) is not None
            and not _has_display_math(updated, scoped)
        }
        scoped = max(contexts.values(), key=lambda passage: len(passage["text"]), default=None)
        if scoped and scoped["text"] not in change["new"].values():
            label = f"{identifier}.n.{len(change['new']) + 1}"
            change["new"][label] = scoped["text"]
            new[label] = scoped
        # Keep one-sided contexts available so the model can compare related excerpts across IDs.
        if old or new:
            model_changes.append(
                {
                    "id": identifier,
                    **change,
                    "old": _visible_units(change["old"], old),
                    "new": _visible_units(change["new"], new),
                    "old_context": _visible_units(change.get("old_context", {}), old),
                    "new_context": _visible_units(change.get("new_context", {}), new),
                    "new_setup_context": (
                        _review_context(updated, next(iter(new.values()), None))
                        if not change["old"]
                        else ""
                    ),
                    "original_locations": list(old),
                    "updated_locations": list(new),
                }
            )
            original.update(old)
            revised.update(new)
    return model_changes, original, revised


def _review_context(pages: Sequence[str], passage: PreviewPassage | None) -> str:
    if passage is None:
        return ""
    contexts = []
    for segment in passage.get("segments") or [passage]:
        page_index = segment["page"] - 1
        preceding = normalize_pdf_text(pages[page_index - 1]) if page_index else ""
        current = normalize_pdf_text(pages[page_index])
        following = normalize_pdf_text(pages[page_index + 1]) if page_index + 1 < len(pages) else ""
        text = " ".join((preceding, current, following))
        excerpt = segment["text"]
        offset = current.find(excerpt)
        start = len(preceding) + 1 + offset
        if offset >= 0:
            before = max(0, start - REVIEW_CONTEXT_CHARS)
            after = start + len(excerpt) + REVIEW_CONTEXT_CHARS
            contexts.append(text[before:after].strip())
    return "\n".join(contexts)


def _related_original_passages(
    pages: Sequence[str], passage: PreviewPassage | None
) -> list[tuple[str, str]]:
    if passage is None:
        return []

    def terms(text: str) -> set[str]:
        # Approximate morphology is for retrieval only; the model still checks exact prose.
        return {
            word[:RELATED_TERM_PREFIX_CHARS]
            for word in re.findall(r"[^\W\d_]+", text.casefold())
            if len(word) >= MIN_RELATED_TERM_LENGTH
        }

    words = terms(passage["text"])
    excerpts = [
        excerpt
        for page in pages
        for sentence in DIFF_SENTENCE_BREAK.split(normalize_pdf_text(page))
        for excerpt in wrap(
            sentence, REVIEW_CONTEXT_CHARS, break_long_words=False, break_on_hyphens=False
        )
        if len(excerpt) >= MIN_PASSAGE_CHARS
    ]
    frequency = Counter(word for excerpt in excerpts for word in terms(excerpt))
    remaining = set(words)
    related: list[str] = []
    available = list(dict.fromkeys(excerpts))
    for _ in range(REVIEW_RELATED_PASSAGES):
        selected = max(
            available,
            key=lambda excerpt: sum(1 / frequency[word] for word in remaining & terms(excerpt)),
            default="",
        )
        if not selected or not remaining & terms(selected):
            break
        related.append(selected)
        available.remove(selected)
        remaining -= terms(selected)
    index = PassageIndex(pages)
    return [
        (excerpt, _review_context(pages, index.find(excerpt)) or excerpt) for excerpt in related
    ]


def _related_original_text(pages: Sequence[str], passage: PreviewPassage | None) -> list[str]:
    return [context for _, context in _related_original_passages(pages, passage)]


def _review_draft(
    finding: PreviewFinding,
    previous: Sequence[str],
    updated: Sequence[str],
    original_locations: Mapping[str, PreviewPassage],
    updated_locations: Mapping[str, PreviewPassage],
) -> dict:
    updated_passage = updated_locations.get(finding.locations.updated)
    updated_context = _review_context(updated, updated_passage)
    related = _related_original_passages(previous, updated_passage)
    return {
        **finding.model_dump(),
        "length": (
            len(finding.title) + len(finding.sentences[0])
            if HAN_CHARACTER.search(finding.title)
            else len(ENGLISH_WORD.findall(f"{finding.title} {finding.sentences[0]}"))
        ),
        "length_unit": "characters" if HAN_CHARACTER.search(finding.title) else "words",
        "max_length": MAX_FINDING_LENGTH,
        "original_matches": [text for text, _ in related],
        "original_context": _review_context(
            previous, original_locations.get(finding.locations.original)
        ),
        "original_related": [context for _, context in related],
        "updated_context": updated_context,
        "updated_scope": [
            sentence
            for sentence in DIFF_SENTENCE_BREAK.split(updated_context)
            if COMPARISON_SCOPE.search(sentence)
        ],
    }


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
            logger.info(
                "%s finding_format_rejected title=%s length=%d", PREVIEW_PURPOSE, item.title, length
            )
            continue
        old = _location_excerpt(changes, item.locations.original, "o")
        new = _location_excerpt(changes, item.locations.updated, "n")
        old_prose = " ".join(_prose_identity(old))
        new_prose = " ".join(_prose_identity(new))
        if (
            not old
            or not new
            or normalize_pdf_text(old).casefold() == normalize_pdf_text(new).casefold()
            or FIGURE_CAPTION.search(old)
            or FIGURE_CAPTION.search(new)
            or PSEUDOCODE_SOURCE.search(old)
            or PSEUDOCODE_SOURCE.search(new)
            or (
                WITHDRAWAL_CLAIM.search(f"{item.title} {sentence}")
                and not EXPLICIT_DENIAL.search(new)
            )
            or f" {new_prose} " in f" {old_prose} "
            or (
                COMPLETION_CLAIM.search(f"{item.title} {sentence}")
                and not COMPLETION_EVIDENCE.search(new)
            )
            or (
                FORMALIZATION_CLAIM.search(f"{item.title} {sentence}")
                and not DEFINITION_EVIDENCE.search(new)
            )
        ):
            logger.info(
                "%s finding_evidence_rejected title=%s old_chars=%d new_chars=%d",
                PREVIEW_PURPOSE,
                item.title,
                len(old),
                len(new),
            )
            continue
        findings.setdefault(item.title.casefold(), item)
    return list(findings.values())


def _prose_identity(text: str) -> tuple[str, ...]:
    """Ignore punctuation and modal-only wording changes in otherwise identical prose."""
    text = re.sub(r"(?<=[a-z])[-\u2010\u2011](?=[a-z])", "", normalize_pdf_text(text).casefold())
    text = re.sub(CROSS_REFERENCE.pattern, "", text, flags=re.IGNORECASE)
    text = re.sub(r"\balgorithm\s+\d+(?:\.\d+)*", "", text)
    verbs = {"permits": "permit", "defines": "define"}
    return tuple(
        verbs.get(word, word)
        for word in re.findall(r"\w+", text)
        if word not in {"can", "could", "would"}
    )


def _reference_span(index: PassageIndex, excerpts: Sequence[str]) -> PreviewPassage | None:
    located = [passage for text in excerpts if (passage := index.find(text)) is not None]
    if len(located) != len(excerpts) or len({p["page"] for p in located}) != 1:
        return None
    full = index.pages[located[0]["page"] - 1]
    start = min(full.find(p["text"]) for p in located)
    end = max(full.find(p["text"]) + len(p["text"]) for p in located)
    return index.find(full[start:end])


def reference_sources(
    previous: Sequence[str],
    updated: Sequence[str],
    description: str,
    original: PreviewPassage | None,
    revised: PreviewPassage | None,
) -> PreviewSources | None:
    if not LINK_CLAIM.search(description) or not original or not revised:
        return None
    old_links, new_links = reference_passages(previous), reference_passages(updated)
    pairs = [
        (old_links[key][0], reference[0])
        for key, reference in new_links.items()
        if key in old_links and reference[1] in revised["text"].replace(" ", "")
    ]
    if not pairs:
        return None
    old_span = _reference_span(PassageIndex(previous), [pair[0] for pair in pairs])
    new_span = _reference_span(PassageIndex(updated), [pair[1] for pair in pairs])
    if old_span is None or new_span is None:
        return None
    return {"original": old_span, "updated": new_span}


def _grounded_sections(
    answer: VersionOverview,
    changes: Mapping[str, NumberedDifference],
    language: str,
    original_locations: Mapping[str, PreviewPassage],
    updated_locations: Mapping[str, PreviewPassage],
    updated_pages: Sequence[str] = (),
    previous_pages: Sequence[str] = (),
) -> list[PreviewSection]:
    sections: list[PreviewSection] = []
    previous_prose = f" {' '.join(_prose_identity(' '.join(previous_pages)))} "
    for finding in _supported_findings(answer, changes, language):
        original = original_locations.get(finding.locations.original)
        updated = updated_locations.get(finding.locations.updated)
        if original and updated:
            if finding.category == "result" and updated_pages:
                index = PassageIndex(updated_pages)
                complete = _result_excerpt(index, updated)
                if complete and not _has_display_math(updated_pages, complete):
                    updated = complete
                scoped = _scope_excerpt(index, updated)
                if scoped and not _has_display_math(updated_pages, scoped):
                    updated = scoped
            aligned = reference_sources(
                previous_pages,
                updated_pages,
                f"{finding.title} {finding.sentences[0]}",
                original,
                updated,
            )
            if aligned is not None:
                original, updated = aligned["original"], aligned["updated"]
                if not original or not updated:
                    continue
            updated_prose = " ".join(_prose_identity(updated["text"]))
            if previous_pages and f" {updated_prose} " in previous_prose:
                logger.info("%s repeated_evidence title=%s", PREVIEW_PURPOSE, finding.title)
                continue
            if previous_pages and NOVELTY_CLAIM.search(f"{finding.title} {finding.sentences[0]}"):
                related = _related_original_text(previous_pages, updated)
                terms = set(_prose_identity(updated["text"])) - {
                    "a",
                    "an",
                    "the",
                    "this",
                    "that",
                    "these",
                    "those",
                    "in",
                    "on",
                    "at",
                    "to",
                    "of",
                    "for",
                    "from",
                    "by",
                    "with",
                    "as",
                }
                numbers = re.findall(r"\d+(?:\.\d+)?", updated_prose)
                if any(
                    terms.issubset(_prose_identity(prior))
                    and _ordered_values_present(
                        numbers, re.findall(r"\d+(?:\.\d+)?", " ".join(_prose_identity(prior)))
                    )
                    for prior in [*related, " ".join(related)]
                ):
                    continue
            scopes = (
                [
                    sentence
                    for sentence in DIFF_SENTENCE_BREAK.split(
                        _review_context(updated_pages, updated)
                    )
                    if COMPARISON_SCOPE.search(sentence)
                ]
                if updated_pages and finding.category == "result"
                else []
            )
            required = _scope_numbers(" ".join(scopes))
            if not required.issubset(_scope_numbers(finding.sentences[0])):
                logger.info(
                    "%s missing_summary_scope title=%s required=%s",
                    PREVIEW_PURPOSE,
                    finding.title,
                    sorted(required),
                )
                continue
            if not required.issubset(_scope_numbers(updated["text"])):
                logger.info(
                    "%s missing_evidence_scope title=%s required=%s",
                    PREVIEW_PURPOSE,
                    finding.title,
                    sorted(required),
                )
                continue
            sections.append(
                {
                    "title": finding.title,
                    "sentences": finding.sentences,
                    "category": finding.category,
                    "sources": {"original": original, "updated": updated},
                }
            )
    return sections


def _scope_numbers(text: str) -> set[str]:
    """Compare numeric scope qualifiers across English and Chinese summaries."""
    number_words = ("one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten")
    normalized = text.casefold()
    for number, word in enumerate(number_words, 1):
        normalized = re.sub(rf"\b{word}\b", str(number), normalized)
    return set(re.findall(r"\d+(?:\.\d+)?", normalized))


def _ordered_values_present(values: Sequence[str], prior: Sequence[str]) -> bool:
    position = 0
    for value in prior:
        if position < len(values) and value == values[position]:
            position += 1
    return position == len(values)


async def _request(
    model: OneShotModelProvider,
    *,
    owner: str,
    user: str,
    language: str,
    data: dict,
    review: bool = False,
) -> VersionOverview | VerificationVerdict | None:
    input_text = json.dumps(data, ensure_ascii=False)
    instructions = f"{OUTPUT_LANGUAGE_INSTRUCTIONS[language]}\n\n{INSTRUCTIONS}"
    if review:
        instructions = f"{instructions}\n\n{REVIEW_INSTRUCTIONS}"
    if "retained" in data:
        instructions = f"{instructions}\n\n{REPAIR_INSTRUCTIONS}"
    if data.get("focus") == "evidence_recall":
        instructions += "\n前几批可能遗漏了这些证据。请独立核对这组明确报告实验检验或实现发布的正文，优先查找旧版仅提出思路、新版实际报告的验证方法、比较结果或可复现性改善。只列有双边原文支持的发现，允许空结果。"
    if data.get("claim_repair"):
        instructions += "\n该唯一初稿涉及实质变化，review_verdict指出未通过的维度。只根据changes中的这一对实际引文修正标题与一句概括，位置固定为d1.o.1和d1.n.1。scope_covered=false时，先找出新版引文中限定结果的子实验、组别、年份与预算，将会改变结论解读的条件写进句首，再写结果；不能仅换标题或重复原概括。supported=false时核对事实和方向。只正面陈述新版已确认的变化，不再复述旧版，不使用“旧版未/仅”等判断。条件与结果均须在所选引文内。不要另找主题，只返回这一条或空findings。"
    if data.get("verification_only"):
        instructions = VERIFICATION_INSTRUCTIONS
    response_model = VerificationVerdict if data.get("verification_only") else VersionOverview
    output_schema = response_model.model_json_schema()
    if response_model is VersionOverview:
        properties = output_schema["$defs"]["SourceLocations"]["properties"]
        for side, key in (("original", "original_locations"), ("updated", "updated_locations")):
            locations = list(
                dict.fromkeys(
                    location
                    for change in data.get("changes", [])
                    for location in change.get(key, [])
                )
            )
            if locations:
                properties[side]["enum"] = locations
    output_tokens = 128 if data.get("verification_only") else OVERVIEW_OUTPUT_TOKENS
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
            limits=ModelInvocationLimits(len(input_text) + len(instructions), output_tokens),
            json_output=True,
            output_schema=output_schema,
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
        raise PreviewModelUnavailable(result.error_code or result.status.value)
    try:
        return response_model.model_validate_json(result.output_text)
    except ValidationError:
        logger.info("%s invalid_model_output", PREVIEW_PURPOSE)
        return None


async def _verify_sections(
    sections: Sequence[PreviewSection],
    previous: Sequence[str],
    updated: Sequence[str],
    model: OneShotModelProvider,
    *,
    owner: str,
    user: str,
    language: str,
    allow_repair: bool = True,
) -> list[PreviewSection] | None:
    accepted: list[PreviewSection] = []
    unavailable = False
    for section in sections:
        original, revised = section["sources"]["original"], section["sources"]["updated"]
        if original is None or revised is None:
            unavailable = True
            continue
        finding = PreviewFinding(
            title=section["title"],
            sentences=section["sentences"],
            category=section["category"],
            locations=SourceLocations(original="d1.o.1", updated="d1.n.1"),
        )
        verdict = await _request(
            model,
            owner=owner,
            user=user,
            language=language,
            data={
                "language": language,
                "verification_only": True,
                "changes": [
                    {
                        "id": "d1",
                        "section": "",
                        "old": {"d1.o.1": original["text"]},
                        "new": {"d1.n.1": revised["text"]},
                        "original_locations": ["d1.o.1"],
                        "updated_locations": ["d1.n.1"],
                    }
                ],
                "drafts": [
                    _review_draft(
                        finding, previous, updated, {"d1.o.1": original}, {"d1.n.1": revised}
                    )
                ],
            },
        )
        if (
            isinstance(verdict, VerificationVerdict)
            and OLD_PLANNED_ONLY_CLAIM.search(f"{section['title']} {section['sentences'][0]}")
            and OLD_ACTUAL_USE.search(original["text"])
        ):
            verdict.supported = False
        if isinstance(verdict, VerificationVerdict) and not verdict.scope_covered:
            verdict.supported = False
        if not isinstance(verdict, VerificationVerdict):
            unavailable = True
        elif verdict.supported and verdict.substantive:
            accepted.append(section)
        else:
            logger.info(
                "%s statement_rejected supported=%s substantive=%s scope_covered=%s title=%s summary=%s original_page=%d updated_page=%d updated_lines=%d-%d updated_chars=%d",
                PREVIEW_PURPOSE,
                verdict.supported,
                verdict.substantive,
                verdict.scope_covered,
                section["title"],
                section["sentences"][0],
                original["page"],
                revised["page"],
                revised.get("line_start", 0),
                revised.get("line_end", 0),
                len(revised["text"]),
            )
            if (
                allow_repair
                and not verdict.supported
                and (verdict.substantive or not verdict.scope_covered)
            ):
                change: NumberedDifference = {
                    "section": "",
                    "old": {"d1.o.1": original["text"]},
                    "new": {"d1.n.1": revised["text"]},
                }
                repaired = await _request(
                    model,
                    owner=owner,
                    user=user,
                    language=language,
                    data={
                        "language": language,
                        "claim_repair": True,
                        "review_verdict": verdict.model_dump(),
                        "changes": [
                            {
                                "id": "d1",
                                **change,
                                "original_locations": ["d1.o.1"],
                                "updated_locations": ["d1.n.1"],
                            }
                        ],
                        "drafts": [
                            _review_draft(
                                finding,
                                previous,
                                updated,
                                {"d1.o.1": original},
                                {"d1.n.1": revised},
                            )
                        ],
                    },
                    review=True,
                )
                if isinstance(repaired, VersionOverview):
                    corrected = _grounded_sections(
                        repaired,
                        {"d1": change},
                        language,
                        {"d1.o.1": original},
                        {"d1.n.1": revised},
                        updated,
                        previous,
                    )[:1]
                    if corrected:
                        checked = await _verify_sections(
                            corrected,
                            previous,
                            updated,
                            model,
                            owner=owner,
                            user=user,
                            language=language,
                            allow_repair=False,
                        )
                        if checked is None:
                            unavailable = True
                        else:
                            accepted.extend(checked)
                else:
                    unavailable = True
    logger.info(
        "%s statement_review checked=%d accepted=%d", PREVIEW_PURPOSE, len(sections), len(accepted)
    )
    return None if unavailable and not accepted else accepted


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

    sections: list[PreviewSection] = []
    impacts: set[Impact] = set()
    seen_sources: set[str] = set()
    failed_batch = False
    model_unavailable = False
    for start in range(0, len(candidates), MAX_BATCH_DIFFERENCES):
        try:
            batch = await _generate_batch(
                candidates[start : start + MAX_BATCH_DIFFERENCES],
                previous,
                updated,
                model,
                owner=owner,
                user=user,
                language=language,
                already_reported=sections,
            )
        except PreviewModelUnavailable:
            failed_batch = model_unavailable = True
            logger.warning("%s model_unavailable; stopped remaining preview calls", PREVIEW_PURPOSE)
            break
        if batch is None:
            failed_batch = True
            logger.info("%s batch_unverified start=%d", PREVIEW_PURPOSE, start)
            continue
        impacts.add(batch["impact"])
        for section in batch["sections"]:
            identity = json.dumps(section["sources"], sort_keys=True, ensure_ascii=False)
            if identity not in seen_sources:
                seen_sources.add(identity)
                sections.append(section)
    # Check explicit evidence omitted from the broad batches even when other findings survived.
    recovery = (
        []
        if model_unavailable
        else [
            candidate
            for candidate in candidates
            if (
                ANALYSIS_EVIDENCE.search(candidate["new"])
                or REPRODUCIBILITY_EVIDENCE.search(candidate["new"])
            )
            and not any(
                source is not None
                and normalize_pdf_text(source["text"]).casefold()
                in normalize_pdf_text(candidate["new"]).casefold()
                for section in sections
                for source in [section["sources"]["updated"]]
            )
        ]
    )
    # Keep an experiment's setup and findings together, including chunks without result cues.
    recovery_groups: dict[str, list[VersionDifference]] = {}
    for anchor in recovery:
        if anchor["section"] not in recovery_groups:
            recovery_groups[anchor["section"]] = [
                candidate for candidate in candidates if candidate["section"] == anchor["section"]
            ]
    for group in recovery_groups.values():
        if model_unavailable or len(sections) >= MAX_FINDINGS:
            break
        logger.info("%s evidence_recall candidates=%d", PREVIEW_PURPOSE, len(group))
        for start in range(0, len(group), MAX_BATCH_DIFFERENCES):
            try:
                recovered = await _generate_batch(
                    group[start : start + MAX_BATCH_DIFFERENCES],
                    previous,
                    updated,
                    model,
                    owner=owner,
                    user=user,
                    language=language,
                    focus="evidence_recall",
                    already_reported=sections,
                )
            except PreviewModelUnavailable:
                failed_batch = model_unavailable = True
                logger.warning(
                    "%s model_unavailable; stopped remaining preview calls", PREVIEW_PURPOSE
                )
                break
            if recovered:
                impacts.add(recovered["impact"])
                for section in recovered["sections"]:
                    identity = json.dumps(section["sources"], sort_keys=True, ensure_ascii=False)
                    if identity not in seen_sources:
                        seen_sources.add(identity)
                        sections.append(section)
    sections = sections[:MAX_FINDINGS]
    if not sections and failed_batch:
        return None
    if not sections:
        return {"state": "unchanged", "sections": [], "preview": "", "impact": "uncertain"}
    separator = "" if language == "zh" else " "
    impact: Impact = (
        "core" if "core" in impacts else ("extension" if "extension" in impacts else "uncertain")
    )
    return {
        "sections": sections,
        "preview": "\n\n".join(
            f"{section['title']}\n{separator.join(section['sentences'])}" for section in sections
        ),
        "impact": impact,
    }


async def _generate_batch(
    candidates: Sequence[VersionDifference],
    previous: Sequence[str],
    updated: Sequence[str],
    model: OneShotModelProvider,
    *,
    owner: str,
    user: str,
    language: str,
    focus: str = "",
    already_reported: Sequence[PreviewSection] = (),
) -> GeneratedPreview | None:
    changes: dict[str, NumberedDifference] = {}
    for index, change in enumerate(candidates, 1):
        identifier = f"d{index}"
        changes[identifier] = _numbered_difference(identifier, change)
    model_changes, original_locations, updated_locations = await run_in_threadpool(
        _grounding, previous, updated, changes
    )
    if not model_changes:
        return {"state": "unchanged", "sections": [], "preview": "", "impact": "uncertain"}
    if not original_locations or not updated_locations:
        logger.info("%s no_locatable_evidence", PREVIEW_PURPOSE)
        return None
    evidence = {
        "language": language,
        "focus": focus,
        "already_reported": [
            {"title": section["title"], "summary": section["sentences"][0]}
            for section in already_reported
        ],
        "old_abstract": version_abstract(previous),
        "new_abstract": version_abstract(updated),
        "changes": model_changes,
    }
    overview = await _request(model, owner=owner, user=user, language=language, data=evidence)
    if not isinstance(overview, VersionOverview):
        return None
    if focus == "evidence_recall":
        reviewed: VersionOverview | VerificationVerdict | None = overview
    else:
        reviewed = await _request(
            model,
            owner=owner,
            user=user,
            language=language,
            data={
                **evidence,
                "drafts": [
                    _review_draft(finding, previous, updated, original_locations, updated_locations)
                    for finding in overview.findings
                ],
            },
            review=True,
        )
    if not isinstance(reviewed, VersionOverview):
        return None
    if not reviewed.findings:
        return {"state": "unchanged", "sections": [], "preview": "", "impact": "uncertain"}

    sections = _grounded_sections(
        reviewed, changes, language, original_locations, updated_locations, updated, previous
    )
    if len(sections) != len(reviewed.findings):
        logger.info(
            "literature_version_preview insufficient_grounded_findings returned=%d grounded=%d",
            len(reviewed.findings),
            len(sections),
        )
        retained = {section["title"].casefold() for section in sections}
        rejected = [
            _review_draft(finding, previous, updated, original_locations, updated_locations)
            for finding in reviewed.findings
            if finding.title.casefold() not in retained
        ]
        if rejected:
            repaired = await _request(
                model,
                owner=owner,
                user=user,
                language=language,
                data={
                    **evidence,
                    "drafts": rejected,
                    "retained": [
                        {"title": section["title"], "summary": section["sentences"][0]}
                        for section in sections
                    ],
                },
                review=True,
            )
            if isinstance(repaired, VersionOverview):
                additions = _grounded_sections(
                    repaired,
                    changes,
                    language,
                    original_locations,
                    updated_locations,
                    updated,
                    previous,
                )
                sections.extend(
                    section for section in additions if section["title"].casefold() not in retained
                )
                sections = sections[:MAX_FINDINGS]
    if not sections:
        return None
    verified = await _verify_sections(
        sections, previous, updated, model, owner=owner, user=user, language=language
    )
    if verified is None:
        return None
    sections = verified
    if not sections:
        return {"state": "unchanged", "sections": [], "preview": "", "impact": "uncertain"}
    separator = "" if language == "zh" else " "
    return {
        "sections": sections,
        "preview": "\n\n".join(
            f"{section['title']}\n{separator.join(section['sentences'])}" for section in sections
        ),
        "impact": reviewed.impact,
    }
