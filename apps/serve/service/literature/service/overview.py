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
REFERENCE = re.compile(r"(d[1-9]\d*)\.([on])\.([1-9]\d*)(?:-([1-9]\d*))?")
STATEMENT = r"(?:Definition|Theorem|Lemma|Proposition|Corollary)\s+\d+(?:\.\d+)*(?:\s+\([^)]*\))?\."
ALGORITHM = r"Algorithm\s+\d+\b"
BLOCK_START = re.compile(rf"\s+(?={STATEMENT}|{ALGORITHM})")
FORMAL_STATEMENT = re.compile(STATEMENT)
ALGORITHM_START = re.compile(ALGORITHM)
ALGORITHM_STEP = re.compile(r"\s+(?=\d{1,2}:\s+[A-Za-z])|(?<=:)\s+(?=[`ℓA-Za-z]\s*=)")
NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
EDITORIAL_CHANGE = re.compile(
    r"措辞|表述|术语|改名|更名|重命名|\brenam\w*\b|改述|不再强调|作者(?:名单|排序|署名)|(?:新增|加入|增列|添加).{0,24}为作者|"
    r"章节(?:改名|重命名|更名|重排)|(?:将|把).{0,28}(?:章节|标题).{0,15}(?:改为|重命名|更名)|"
    r"(?:搬|移|挪)(?:入|至|到)(?:了)?(?:正文|附录)|"
    r"(?:摘要|结论|讨论)(?:部分|章节)?(?:主要|更)?(?:强调|侧重|简化为)|"
    r"\bauthor(?:ship| list)\b|\brenam\w+ (?:the )?(?:chapter|section|heading)\b|"
    r"\bmov\w+ (?:from|to|into) (?:the )?(?:appendix|main text)\b",
    re.IGNORECASE,
)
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
本次只比较正文文字，包括附录中的文字叙述。跳过行间公式、图片和图内文字。
输入来自 PDF 文本层，可能混有以上内容；不得依据这些内容本身的增删、重排或符号差异提出更新。
正文中对方法、实验与结果的描述仍参与比较，行内术语和变量可保留。每个更新的两版证据必须是正文叙述。
正文即使引用 Figure、Table 或公式编号，只要用文字明确报告方法或结果，仍是有效证据。不要因结果另有配图而删掉正文中的实证发现。
旧版仅提出思路或说明需要进一步研究，新版正文新增模拟或实验验证时，应报告新增的实证方法和结果，并说明比较对象；这与重述旧版已经验证的结论不同。
结合两版摘要理解研究目标，逐条核对有编号的 diff，分别检查三类重要更新：
1. 方法或算法怎样改变，例如研究设计、算法流程、关键假设或评估方法。
2. 主要结果怎样变化，例如指标趋势、模型排名或统计显著性。
3. 结论怎样改变，例如主要主张被修正，或适用范围扩大、缩小。
概括优先直接陈述新版已确认的变化，两版对照通过引文呈现。只有旧版引文明确说明的正面事实才写入概括，避免“旧版未”“旧版仅”等全局缺失或降格判断。旧版已采用某方法，即使它称最优参数仍待研究，也不能说该方法仅是展望。
先为每点选出两版中讨论同一对象、指标或实验设置的最小证据，再写概括。每点只陈述一项变化。概括中分别归于旧版、新版的事实必须由所选编号本身支持；不能只选章节标题、图例标签或背景句，让未被选中的上下文代替证据。
结论涉及排名或统计检验时，逐一核对谁排名靠前、谁是比较对象、检验比较的是哪一组；保留原文的强度和范围。
对照全部相关片段核实数字、实验条件和机制，尤其是同名配置、同一算法步骤、同一算例以及该算例使用的检验。
实验趋势必须同时保留人群或数据子集、评估时间、预算和对照组等会改变解释的条件。
变量的大小写及含义、总样本量与子样本量、离散取值与连续范围必须忠于原文。保留“可能”“倾向于”等结论强度，不把几个试验取值扩写为连续区间。
涉及实验范围的年份、时间预算和组别数量统一使用阿拉伯数字，便于逐项核对。
现有实现的观察值不能写成上限；讨论不能写成形式定义；只有新版明确撤回才可说撤回。
先分别找出方法变化和结果变化，再按重要性排序，避免只概述研究主题或只选容易定位的条目。
可复现性本身改善时也可以入选方法类，例如旧版只计划提供实现，新版实际提供了复现实验所需的代码。
必须引用两版分别说明可用性的句子，不要把实现的发布描述为算法新增。
同一算法由伪代码改成文字、同一结论措辞更强、或某项内容在一个片段里未出现，都不足以判断做法或结论变了。
could、would、may 改成 can、permits 或一般现在时，本身只是语气变化。即使新版改称 define，也须核对旧版后续正文是否已有该概念、定义或量化说明；已有则不得报成新定义或从展望变为实现。
不要把实验章节、案例数量或标题的变化单列为更新，应分别说明独立算例中实际采用的方法及得到的新结果。
对「仅确认」「不再有效」「取消」等判断，必须找到新版明确排除原主张的证据；新版改写或省略一句话时，查看同一实验、算法或结论的其他片段。
单纯删除或省略文字不算回撤。只有新版明确否定、撤销或声明旧结论不成立时，才可报告回撤；不能从缺失文字推断旧结论已失效。
如果新版给出收益和代价，概括这一权衡；旧版已验证的性质，不因为新版在结论中重述就算新增验证。
按对理解和复现的影响从高到低排列，返回 0–{MAX_FINDINGS} 个独立变化，只列能确认的重要变化。
忽略排版、同义改写和原文搬移。没有可确认的更新时返回空 findings。
already_reported 是本次已确认的更新。不要用另一引文、标题或表达重复同一变化，只补充独立的方法、实验或结果。
写简短标题和一句完整概括，写清两版的具体变化，保留适用条件。提交前检查每点的长度和两个位置编号。
输出 JSON，包含 impact 和已排序的 findings。影响核心方法、关键结果或主要结论时，impact 取 core。
仅补充实验或实现细节时取 extension，无法确认核心影响时取 uncertain；无需出现 core。
每点只输出 title、sentences、category 和 locations。sentences 是只含一句概括的数组。
按该点的主要变化填写一个 category：研究设计、方法或算法为 method，实验发现或统计结果为 result，解释、适用范围或研究主张为 conclusion。
locations.original 复制 old 或 old_context 中标有 .o. 的完整编号；locations.updated 复制 new 或 new_context 中标有 .n. 的完整编号。
每个位置必须从 original_locations 或 updated_locations 列表逐字复制。算法变化选具体步骤，只在单段不够时选连续范围。
old_nearby、new_nearby 和 new_setup_context 帮助解释实验条件和识别重述，不是可引用的编号。
对真正新增或删除的内容，另一版位置可用同主题的落点作为对照。只输出具体编号。"""
REVIEW_INSTRUCTIONS = """审阅 drafts 中的初稿，逐点按原文重新验证主张。先阅读各自的 original_context 和 updated_context，再检查同一章节的其他 diff，找旧版反例和新版限定条件。
单纯删除或省略文字不算回撤。报告回撤时，必须找到新版明确否定、撤销或声明旧结论不成立的原文。检查实验设置和适用条件是否相同，不能仅凭新版未重述旧结论下判断。
逐条确认变化依据为正文文字。忽略行间公式、图像和图内文字；不要因它们的变化认定正文方法新增。
original_related 是旧版中与新版引文术语重叠的其他句子。找其中同一对象的反例，也要核对这些句子是否属于不同算例。
原版附近已存在同一配置、步骤或方法时，删除「新增」主张，即使它在 diff 中被拆到了另一处。
旧版正文已称使用某方法、估计量或定义时，新版增加公式或解释不能写成首次给出；应只报告正文明确支持的实际改变。
讨论某概念或检验其性质不能概括为正式定义。分别检查每个算例的正文方法和结果，不要让一处模拟结果替代其他算例的独立更新。
删除仅由 could/would 改为 can/permits 引出的“由展望到实现”或“正式定义”判断。旧版跨页的后续正文也属于旧版已有内容。
删除单纯从附录移入正文、把同一数学量换一种方式描述、或仅调整术语的初稿。
新版原文明确限制了实验比较的人群、年份或预算时，概括必须写明这些条件。只有同时覆盖限定与结果的出处才支持趋势变化。
updated_scope 列出引文附近明确限定范围的句子。若其限定当前结果，选择同时覆盖该范围与结果的编号，并在概括中写出限定的年份、组别和数值。
如果长度有限，先保留这些限制，再缩短标题和旧版描述。必要时把一项结果改写成带明确适用范围的句子。
修正或删掉证据不足的初稿，检查变化是否来自同一配置、实验、算法或结论。只保留双边可定位的实质变化。
再检查是否遗漏了证据充分的方法、实验或结果，尤其是正文与附录、不同算例中各自的变化。
对于真正新增的算例或实证研究，旧版引文可以是相关的通用框架、启发式或研究展望；不要求旧版存在相同实验或明确声称尚未做该实验。应使用 original_related 检查旧版是否已经实际报告同一验证。不能仅因旧版引文是背景、新版是实证而否定准确的“新增实验验证”条目。
无可证实的变化时返回空 findings。"""
REPAIR_INSTRUCTIONS = f"""drafts 中仅包含未通过定位或格式校验的条目。只修复这些条目，不要重复 retained 中已保留的更新。
结果涉及 updated_scope 时，概括和新版选中的出处都必须覆盖其中限定的年份、时间预算和组别。保留具体数值，不要仅写“更高预算”或“部分框架”。
位置必须逐字复制原文位置列表中的编号。简体中文标题和完整一句合计不得超过 {MAX_FINDING_LENGTH} 字符，出现适用范围时优先缩短标题及其他描述。
无法同时满足原文、适用范围及格式要求时，省略该条。"""
VERIFICATION_INSTRUCTIONS = """只核验 drafts 中唯一一条更新，判断它是否得到两版正文的支持，并构成实质的方法、结果或结论变化。
代码、软件和实验材料从计划提供变为实际可获得，属于有效的可复现性更新。逐项核对同一实现或材料的状态。
changes 中 old 和 new 是实际选中、将向用户展示的引文。概括中归于各版本的事实必须分别得到这两处引文支持。
original_context、original_related、updated_context 帮助消歧、确认章节和寻找反例。章节名称和编号可由上下文确认；方法、结果、数值、条件等研究事实必须由所选引文支持，上下文不能代替这些缺失的证据。若原稿称旧版得到某结果，但 old 仅有章节标题、图例标签、设置或背景，即使 original_context 提到该结果，也返回 false。
真正新增的研究允许旧版引文只作同主题对照，但此时原稿只能陈述新版新增了什么，不能将该背景句描述为旧版的具体结果。核对同一对象、实验及设置。
旧版已详细描述的方案或流程，即使用将来时，也属于旧版已有内容。新版重述或明确说明不能写成新增方法或由展望变为实现。
旧版已有方法而新版新增实验验证时，只有准确陈述新增验证或结果的条目才成立。
对于真正新增的算例或实证研究，旧版引文可以是相关的通用框架、启发式或研究展望；不要求旧版存在相同实验或明确声称尚未做该实验。应使用 original_related 检查旧版是否已经实际报告同一验证。不能仅因旧版引文是背景、新版是实证而否定准确的“新增实验验证”条目。
忽略术语改名、改写、参考编号、正文与附录搬移。用等价表示重新推导同一数学量、补充解释或更换参考文献，不算方法改变。仅称为算子、嵌入或距离的差别不能证明算法变化；必须有正文支持计算过程、假设、研究设计或实证结果的实际改变。单纯删除或省略文字不算实质更新，也不算回撤。回撤必须有新版明确否定、撤销或声明旧结论不成立的原文。
行间公式、图片和图内文字的差异不作为更新依据。正文明确报告的实验结果可采用，保留其年份、组别、预算及比较对象。
核对变量大小写及含义、总样本量与子样本量、离散取值与连续范围。原文的可能性或趋势不能概括成确定事实。
不要修正或另写条目。分别输出两个独立布尔值：supported 表示所选引文是否完整支持概括，substantive 表示研究事实本身是否发生实质变化。
准确描述文字编辑也可能 supported=true，但 substantive=false；不能因文字确实不同就把 substantive 设为 true。
同一建议或观察仅将笼统指标改成更具体的统计术语，若没有新实验、新数值或方向、范围的改变，属于措辞澄清，substantive=false。
旧内容、等价表示、改写、删除未重述内容均取 substantive=false。准确的新实证、新方法改变、新结果或可复现性改善可以取 substantive=true。
任何一项主张不成立或所选引文缺失依据时 supported=false。只输出 supported 和 substantive 两个布尔字段的 JSON。"""


class PreviewModelUnavailable(RuntimeError):
    """Stop this preview when the provider cannot complete a model request."""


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


class VerificationVerdict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    supported: bool
    substantive: bool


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


def _related_original_text(pages: Sequence[str], passage: PreviewPassage | None) -> list[str]:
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
    return [_review_context(pages, index.find(excerpt)) or excerpt for excerpt in related]


def _review_draft(
    finding: PreviewFinding,
    previous: Sequence[str],
    updated: Sequence[str],
    original_locations: Mapping[str, PreviewPassage],
    updated_locations: Mapping[str, PreviewPassage],
) -> dict:
    updated_passage = updated_locations.get(finding.locations.updated)
    updated_context = _review_context(updated, updated_passage)
    return {
        **finding.model_dump(),
        "original_context": _review_context(
            previous, original_locations.get(finding.locations.original)
        ),
        "original_related": _related_original_text(previous, updated_passage),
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
            continue
        old = _location_excerpt(changes, item.locations.original, "o")
        new = _location_excerpt(changes, item.locations.updated, "n")
        old_prose = " ".join(_prose_identity(old))
        new_prose = " ".join(_prose_identity(new))
        if (
            not old
            or not new
            or normalize_pdf_text(old).casefold() == normalize_pdf_text(new).casefold()
            or EDITORIAL_CHANGE.search(f"{item.title} {sentence}")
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
            updated_prose = " ".join(_prose_identity(updated["text"]))
            if previous_pages and f" {updated_prose} " in previous_prose:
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
                continue
            if not required.issubset(_scope_numbers(updated["text"])):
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
        instructions += "\n该唯一初稿已被判断涉及实质变化，但概括未完全得到所选引文支持。只根据 changes 中给出的这一对实际引文，修正标题与一句概括，位置固定为 d1.o.1 和 d1.n.1。修正后的概括只正面陈述新版已确认的变化，不再概括旧版，也不使用“旧版未/仅”等判断。不得从上下文补入所选引文缺失的数字、结果或条件。不要另找主题，只返回这一条或空 findings。"
    if data.get("verification_only"):
        instructions = VERIFICATION_INSTRUCTIONS
    response_model = VerificationVerdict if data.get("verification_only") else VersionOverview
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
            output_schema=response_model.model_json_schema(),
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
        if not isinstance(verdict, VerificationVerdict):
            unavailable = True
        elif verdict.supported and verdict.substantive:
            accepted.append(section)
        else:
            logger.info(
                "%s statement_rejected supported=%s substantive=%s original_page=%d updated_page=%d",
                PREVIEW_PURPOSE,
                verdict.supported,
                verdict.substantive,
                original["page"],
                revised["page"],
            )
            if allow_repair and verdict.substantive and not verdict.supported:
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
            and not EDITORIAL_CHANGE.search(f"{finding.title} {finding.sentences[0]}")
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
