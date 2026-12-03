"""Compare original PDF files and publish only independently locatable quotations."""

from __future__ import annotations

import base64
import json
import logging
import re
from time import perf_counter
from typing import Annotated, Any, Literal, TypeVar
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from starlette.concurrency import run_in_threadpool

from scholarseed_runtime.contract import ModelThinking
from service.literature.schema import PDF_MEDIA_TYPE
from service.literature.service.positions import position_preview
from service.platform.inference import (
    ModelAttachment,
    ModelInvocationLimits,
    ModelInvocationRequest,
    ModelInvocationStatus,
    OneShotModelProvider,
)
from service.platform.pdf import PdfDocumentError, pdf_document_info, pdf_document_lines

logger = logging.getLogger(__name__)
PREVIEW_PURPOSE = "literature_version_preview"
PREVIEW_MODEL = "qwen3.8-max"
EVIDENCE_AUDIT_MODEL = "deepseek-v4.1-flash"
PREVIEW_INPUT_FORMAT = "pdf"
PREVIEW_EVIDENCE_FORMAT = "native_lines"
MAX_FINDINGS = 7
TARGET_FINDING_LENGTH = 70
MAX_FINDING_LENGTH = 200
MAX_QUOTATION_LENGTH = 2400
MAX_SOURCE_SEGMENTS = 3
OVERVIEW_OUTPUT_TOKENS = 8000
ORIGINAL_FILE = "original.pdf"
UPDATED_FILE = "updated.pdf"
ENGLISH_WORD = re.compile(r"[^\W_]+(?:['’\u2010\u2011-][^\W_]+)*")
HAN_CHARACTER = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
EXPLICIT_TIME_SCOPE = re.compile(
    r"\b(?:in|during|as\s+of)\s+(?:[a-z]+\s+){0,3}((?:19|20)\d{2})\b|((?:19|20)\d{2})\s*年",
    re.IGNORECASE,
)
COHORT_CONDITION = re.compile(
    r"\b(?:for|among|only\s+(?:report|include|consider|compare)(?:\s+on)?)\b"
    r"[^.!?]{0,80}\b(?:frameworks?|models?|systems?|participants?|subjects?|samples?|tasks?)\b"
    r"[^.!?]{0,180}\b(?:evaluat\w*|assess\w*|test\w*)\b"
    r"|(?:仅|只|对于|针对)[^。；!?]{0,160}(?:评测|评估|测试)",
    re.IGNORECASE,
)
QUALIFIED_FEATURE_THRESHOLD = re.compile(
    r"\b(?P<size>small|large)\s+number\s+of\s+(?:instances|samples)\b"
    r"[^.;!?]{0,240}?\b(?:more\s+than|greater\s+than|over)\s+"
    r"(?P<threshold>\d[\d,]*)\s+(?:features|dimensions)\b",
    re.IGNORECASE,
)
NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
Impact = Literal["core", "extension", "uncertain"]

INSTRUCTIONS = """比较附件original.pdf（旧版）与updated.pdf（新版），为读过旧版的研究者报告有证据的重要更新。两份PDF是完整证据，必须同时查阅；不要根据差异候选或被选中的旧版句子推断旧版全文没有相关内容。
比较正文、附录、脚注中的文字，忽略图片、图内文字和行间公式。先核对同一主题在旧版全文中的已有方法、结果及资源，再判断新版改变了什么。跨页、章节搬移、算法或图表插页分隔的旧版内容仍属于已有内容。
只报告方法、实验、结果、结论或适用范围的实质改变。新增实验验证及资源从计划公开到实际可用可以入选。仅重述、改名、版本号、地址更换不等于新方法或新资源；已有网站或产物换地址只能描述链接更新，并从两版实际脚注引用网址。原文删去某句不代表回撤，只有新版明确否定才可报告回撤。
结果概括必须保留会改变解读的实验条件：分布与均值/方差关系、比较对象、组别、年份及预算。每个“更好/更差/显著”等比较必须明确写出与谁比较，不能让读者从引文中自行补全基线。默认规则、例外和优先级关系必须保留：原文“除非另有指定”不能写成无条件默认，也不能只并列提到默认项与指定项而不说明何时采用哪项。只比较同时满足多个条件的同一批对象时，保留对象交集，不能改写成泛指两种条件的比较。概括只写新版已确认的事实，保留原文的可能性和趋势，不复述旧版，也不把观察值写成强制上限。
优先报告实测结果和结论变化，再考虑实现或链接细节；不要用实验流程、重复次数替代已报告的比较结果。全篇检查实验与附录后按重要性返回0至7条，允许没有实质变化、允许没有core。同一结论及支持它的实验合为一条；不同主题不要为凑条数合并，例如依赖升级与资源地址变更各自独立，低优先级内容可省略。
每条包括title、summary（一个完整句子的字符串，不是数组）、category（method/result/conclusion）、sources。original与updated各有segments，提供1至3段逐字引文：每段包含物理页码page（PDF第一张页面为1，不是论文印刷页码）与text。每段必须是连续引文；同页不连续的文字用不同segments，跨页也拆成不同segments。引文须完整包含当前概括所需条件和结果，不省略、不用省略号、不翻译。不要返回行号、坐标、片段编号。旧版引文可用同主题背景支持真正新增的研究，但先查清旧版已有的同一内容，不能把背景说成旧版仅有的内容。
根对象仅包含findings和impact；impact只能为core、extension或uncertain。不要输出JSON Schema、代码围栏或额外说明，只输出符合output_schema的结果JSON。"""
NATIVE_REVIEW_INSTRUCTIONS = """独立核验PDF发现的candidate_topics候选主题，给读过旧版的研究者返回有原文证据的实质更新。候选标题可能有错，只作为查阅线索；必须重新阅读两版原文后写摘要，不能据标题推断结论。documents包含两版完整原生文本的所有物理页和行号，不是差异候选、检索片段或模型转写。先在旧版全文主动寻找同一方法、实验和资源，不能把搬移、重述、改名或旧版已有内容写成新增。比较正文、附录及脚注；忽略图片、图内文字与行间公式。单纯删除不算回撤，只有新版明确否定才能写成回撤。
逐条依据两版原文核实是否存在实质更新及其完整适用条件。只写新版已确认的事实，不复述旧版，不根据框架介绍、表格名称或背景句推断旧版仅有某种实验配置。原版本框选必须落在相关实验配置、方法或结论的正文；真正新增的研究可引用同主题背景，但摘要不能据此断言旧版仅有或缺少某项能力。新增评测已有配置与新增配置能力要区分：只有评测覆盖增加时，标题和摘要均明确是新增评测，不得声称模式或配置本身首次出现。资源改地址只能称为链接更新，并核对两版实际脚注。
每条更新必须独立可读，不能依赖其他更新点提供实验年份或限制。概括必须保留影响解读的比较对象、方向、对象交集、年份、预算、默认规则和例外条件。每个“更好/更差/显著”必须明确与谁比较。原文“除非另有指定”不能写成无条件默认；只比较同时满足多个条件的对象时不能扩大范围。重要条件在前后句时需合并读取。保留原文的可能性与趋势，不把观察值写成强制上限。
优先报告重要的真实结果，补充候选主题遗漏的重要更新，删除候选中不成立或非实质的变化。返回0至7条，允许0条，允许没有core。每条只写一个主题；同一结论与支持它的实验合并，不把无关升级和链接凑成一条。
为每条提供sources.original和sources.updated，各包含1至3个segments。每段只返回已提供的物理页码page、起止行号line_start和line_end（均含端点），不要转写原句、返回text或计算坐标。同页不连续证据分段，跨页也分段。选择覆盖必要条件与结论的最小完整行范围；不能只框同关键词、标题、目录或仅列名称的表格行。每侧最直接支持摘要变化的片段必须放在首位；不要在直接证据之前附上泛泛背景，也不要选择无关的额外片段。行号由原生PDF解析器提供，不能自行重新编号或猜测。
每条包括title、summary（完整句子的字符串）、category（method/result/conclusion）和sources。根对象只包含findings和impact（core/extension/uncertain），网址可通过原文行号证据呈现，摘要可概括链接变更。只返回符合output_schema的JSON，不输出审阅过程或JSON Schema。"""
LANGUAGE_INSTRUCTIONS = {
    "zh": f"标题和概括使用简体中文，专业标识可保留。每条标题与概括合计以{TARGET_FINDING_LENGTH}字符为建议目标；保留必要事实和适用条件时可超过建议目标，但绝不能超过{MAX_FINDING_LENGTH}字符。英文字母、数字、标点和空格逐个计入。年份及数量用阿拉伯数字，概括以中文句号结束。事实和条件的完整性优先于建议字数。",
    "en": f"Write titles and summaries in English. Aim for about {TARGET_FINDING_LENGTH} words per title and summary combined. This is guidance: exceed it when needed to preserve facts and scientific conditions, but never exceed {MAX_FINDING_LENGTH} words combined. Describe updated-version facts; preserve comparison objects, defaults, exceptions, and conditional relationships. Do not infer original-version restrictions from background evidence. End the summary with a period.",
}
EVIDENCE_AUDIT_INSTRUCTIONS = """逐条核对draft中的结论与documents提供的两版原生原文。documents包含旧版完整原文，以及新版引用页和相邻页的完整文字，保留实际物理页码与行号。凡称新增、首次或旧版没有，必须主动在旧版全文寻找同一方法、结果、资源及已引用的相关文献；不能把重述或旧版已有引用说成新增，不能依据旧版被选片段判断旧版没有。这一轮同时核对每个分句的证据与完整适用范围。
重点找遗漏的父级条件与条件交集。结果可能只在上一句、上一个分支或上一页给定的人群、样本数、维度、年份、预算内成立；不能只保留其中一个条件。默认规则必须明确“未另行指定时”及指定后的例外。核对比较对象、方向和数值，作者的may/could/suspect不得写成确定因果。
逐句核对后返回修正后的完整findings和impact，不要只照抄或只换措辞。只写有证据的新版事实；省略不必要的分支细节，保留最重要的结论及其必要条件。无充分支持的发现可删除，允许0至7条且没有core。来源使用给定的物理页码、原生起止行号，范围必须存在并覆盖必要条件；可修正上一轮的行号、拆开同页不连续证据。每侧直接证据排首位。返回与output_schema一致的JSON。"""
EVIDENCE_COMPLETENESS_INSTRUCTIONS = """最后分别检查摘要范围与每一侧引用的语义：
1. 摘要若报告渐近速率、局部备择、收敛或检验能力，必须回查正文和脚注给出的样本增长及分布前提。尤其用总样本量表示速率时，不能遗漏各组样本量需以可比速度增长、比例远离零或无穷等前提；这些是结果的适用条件，不是可省略的推导细节。不能完整保留必要前提时，省略该细节而不要报告无条件的速率。
2. 两侧每个引用段都须与当前科学主题有实际关系。作者单位、邮箱、版权、编辑及出版信息不能充当方法、实验或资源的证据；资源网址脚注本身可以是有效证据。真正新增内容在旧版没有直接对应句时，选择旧版同一方法或实验的相关正文背景，不要随意选一个存在的行号充数。无法找到相关旧版背景则删除这一发现。核实首段是该侧最直接的相关证据，删除不相关的额外段。
3. 核对每个属性究竟修饰哪个对象。多个代码产物、模型或实现共用一个网址，不代表它们具有相同语言、用途或可用状态；分别保留原文归属，不要把算法实现与模拟模型代码合写成同一种语言。无法确定的属性不要写入摘要。
4. 因果归因须保留作者的认识程度。can only guess、assume、likely、hypothesize或类似表述是推测，不是已证实机制；即使原因名词正确，也不能改为无条件的“归因于/源于/is due to/are attributed to”。可明确写“作者推测可能与……有关”，或省略不影响更新的猜测性背景。相邻数字或错误计数的确定性不能转移给其推测原因。
5. 只报告正文明确说明的关系，不从行间公式推导额外结论。“可使用更简单的替代估计量”不能自行改写为代数等价或化简关系。不同估计量或算法变体的性质须分别保留其适用条件；省略解释本次更新不需要的未变更背景性质。
"""
SCOPE_AUDIT_INSTRUCTIONS = """只核对draft中已有发现的科学适用范围与指标，documents为两侧引用页及相邻页的原生正文。全篇新增性已由前一轮核验；不要添加新主题或凭当前窗口判断旧版全文缺少内容。
逐条把摘要中的比较或数值对应回原文，检查：指标是否按时间、梯度计算、样本或其他量归一化，单位、分母及比较对象是否写明；所述子分支是否继承了上一句、父节点或相邻页的人群、样本数、维度条件。树的叶节点必须保留从根到该叶的全部条件交集，不能只写最后一次划分的阈值。总体趋势或另一支的例外不能代替当前支路的条件。
保留比值与增幅的区别：原文factor of或times给出相对比值时，中文写“是对方的……倍”，不能改成“比对方高……倍”或增加百分比。归一化指标的比较必须在当前条目写出分母，不能只沿用未归一化的指标名。
只报告能写全必要条件的结论。可省略不重要的树节点、阈值或分支细节，不能省略条件而保留该支的具体结果。保留默认规则、例外、年份预算、单位、比较对象和原文不确定性；核对不同实现或资源的属性归属。超过70建议长度可接受，但每条标题和摘要合计不能超过200。
返回核对并修正后的完整findings与impact，使用已给物理页/行号，不输出核对过程。可删除无充分支持的发现，允许0至7条及没有core。"""


class PdfQuotation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    page: int = Field(ge=1)
    text: NonEmptyText = Field(max_length=MAX_QUOTATION_LENGTH)


class PdfEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")
    segments: list[PdfQuotation] = Field(min_length=1, max_length=MAX_SOURCE_SEGMENTS)


class PdfSources(BaseModel):
    model_config = ConfigDict(extra="forbid")
    original: PdfEvidence
    updated: PdfEvidence


class PdfFinding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: NonEmptyText
    summary: NonEmptyText
    category: Literal["method", "result", "conclusion"]
    sources: PdfSources


class VersionOverview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    findings: list[PdfFinding] = Field(max_length=MAX_FINDINGS)
    impact: Impact


class NativeReference(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    page: int = Field(ge=1)
    line_start: int = Field(ge=1)
    line_end: int = Field(ge=1)


class NativeEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")
    segments: list[NativeReference] = Field(min_length=1, max_length=MAX_SOURCE_SEGMENTS)


class NativeSources(BaseModel):
    model_config = ConfigDict(extra="forbid")
    original: NativeEvidence = Field(
        description="Cite the actual related original experiment, method or result; a framework description does not establish its evaluated configuration."
    )
    updated: NativeEvidence


class ReviewedFinding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: NonEmptyText
    summary: NonEmptyText = Field(
        description="Updated-version facts only. Name every comparator and preserve default/exception conditions and object intersections. Do not infer an original restriction from background evidence."
    )
    category: Literal["method", "result", "conclusion"]
    sources: NativeSources


class ReviewedOverview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    findings: list[ReviewedFinding] = Field(max_length=MAX_FINDINGS)
    impact: Impact


class SingleFindingRepair(ReviewedOverview):
    findings: list[ReviewedFinding] = Field(max_length=1)


def _repair_index(errors: list[dict[str, Any]], count: int) -> int | None:
    indices = set()
    for error in errors:
        index = error.get("finding")
        if type(index) is not int and error.get("code") == "invalid_evidence":
            match = re.search(r"\bfinding=(\d+):", str(error.get("detail", "")))
            index = int(match[1]) if match else None
        if type(index) is not int or not 0 <= index < count:
            return None
        indices.add(index)
    return next(iter(indices)) if len(indices) == 1 else None


def _audit_documents(
    documents: list[dict], answer: ReviewedOverview, *, complete_original: bool = True
) -> list[dict]:
    windows = []
    for side, document in zip(("original", "updated"), documents, strict=True):
        if side == "original" and complete_original:
            windows.append(document)
            continue
        requested = {
            reference.page + offset
            for finding in answer.findings
            for reference in getattr(finding.sources, side).segments
            for offset in (-1, 0, 1)
        }
        pages = [page for page in document["pages"] if page["page"] in requested]
        windows.append({**document, "pages": pages or document["pages"]})
    return windows


Output = TypeVar("Output", bound=BaseModel)


def _decode(schema: type[Output], raw: str) -> tuple[Output | None, list[dict[str, Any]]]:
    try:
        return schema.model_validate_json(raw), []
    except ValidationError as error:
        return None, [
            {"code": "invalid_output_schema", "field": list(item["loc"]), "reason": item["type"]}
            for item in error.errors(include_input=False, include_context=False, include_url=False)
        ]


def _missing_branch_scopes(summary: str, evidence: str) -> list[dict[str, str]]:
    """Check sample-count scope on explicitly qualified feature-threshold claims."""
    claims = re.split(r"[;；。！？]|\.(?=\s+[A-Z])", summary)
    missing = []
    for source in QUALIFIED_FEATURE_THRESHOLD.finditer(evidence):
        threshold = source["threshold"].replace(",", "")
        number = r"(?<!\d)" + r"[, ]?".join(threshold) + r"(?!\d)"
        size = source["size"].lower()
        size_word = r"(?:small|few)" if size == "small" else r"(?:large|many)"
        chinese_size = r"(?:小|少)" if size == "small" else r"(?:大|多)"
        for claim in claims:
            if not re.search(number, claim) or not re.search(
                r"features?|dimension|特征|维度", claim, re.IGNORECASE
            ):
                continue
            qualitative = re.search(
                rf"\b{size_word}\b.{{0,40}}\b(?:instances?|samples?|data\s*sets?)\b"
                rf"|{chinese_size}.{{0,6}}(?:样本|实例|数据集)"
                rf"|(?:样本|实例)(?:数量|数|量)?.{{0,6}}{chinese_size}",
                claim,
                re.IGNORECASE,
            )
            explicit_count = re.search(
                r"\b\d[\d,]*\s+(?:instances?|samples?)\b"
                r"|\b(?:instances?|samples?)\b.{0,18}\d"
                r"|(?:样本|实例)(?:数量|数|量)?.{0,10}\d"
                r"|\bn\s*(?:[<>]=?|[≤≥])\s*\d",
                claim,
                re.IGNORECASE,
            )
            if not qualitative and not explicit_count:
                missing.append(
                    {
                        "sample_scope": size,
                        "source_condition": source[0],
                        "feature_threshold": threshold,
                        "claim": claim.strip(),
                    }
                )
    return missing


def _project(answer: ReviewedOverview, previous: bytes, updated: bytes, language: str) -> dict:
    sections: list[dict[str, Any]] = []
    for index, finding in enumerate(answer.findings):
        text = f"{finding.title} {finding.summary}"
        size = (
            len(finding.title) + len(finding.summary)
            if language == "zh"
            else len(ENGLISH_WORD.findall(text))
        )
        if size > MAX_FINDING_LENGTH:
            title_size = (
                len(finding.title) if language == "zh" else len(ENGLISH_WORD.findall(finding.title))
            )
            raise ValueError(
                {
                    "code": "finding_too_long",
                    "finding": index,
                    "finding_title": finding.title,
                    "unit": "characters" if language == "zh" else "words",
                    "title_length": title_size,
                    "summary_length": size - title_size,
                    "total_length": size,
                    "maximum_total": MAX_FINDING_LENGTH,
                    "maximum_summary_with_current_title": max(0, MAX_FINDING_LENGTH - title_size),
                    "instruction": "Shorten this title/summary below the exact budget while retaining comparison objects, scope, defaults and exceptions. Count Latin letters, digits, spaces and punctuation individually in Chinese. The 70-unit target is guidance only; the stated maximum_total is the hard cap.",
                }
            )
        if language == "en" and HAN_CHARACTER.search(text):
            raise ValueError(
                {"code": "wrong_language", "finding": index, "required_language": language}
            )
        sources = {}
        for side in ("original", "updated"):
            evidence = getattr(finding.sources, side)
            parts = [segment.model_dump() for segment in evidence.segments]
            source = dict(parts[0])
            if len(parts) > 1:
                source["segments"] = parts
            sources[side] = source
        sections.append(
            {
                "title": finding.title,
                "sentences": [finding.summary],
                "category": finding.category,
                "sources": sources,
            }
        )
    result = {
        "state": "changed" if sections else "unchanged",
        "sections": sections,
        "impact": answer.impact if sections else "uncertain",
        "preview": "\n\n".join(f"{s['title']}\n{s['sentences'][0]}" for s in sections),
        "input_format": PREVIEW_INPUT_FORMAT,
        "evidence_format": PREVIEW_EVIDENCE_FORMAT,
    }
    grounded = position_preview(result, previous, updated)
    for index, section in enumerate(grounded["sections"]):
        native_text = section["sources"]["updated"]["text"]
        years = {
            next(value for value in match.groups() if value)
            for sentence in re.split(r"[;；。！？]|\.(?=\s+[A-Z])", native_text)
            if COHORT_CONDITION.search(sentence)
            for match in EXPLICIT_TIME_SCOPE.finditer(sentence)
        }
        description = section["title"] + " " + section["sentences"][0]
        missing = sorted(
            year for year in years if not re.search(r"(?<!\d)" + year + r"(?!\d)", description)
        )
        if missing:
            raise ValueError(
                {
                    "code": "missing_explicit_time_scope",
                    "finding": index,
                    "finding_title": section["title"],
                    "required_values": missing,
                    "instruction": "This finding must state its own explicit time scope from the updated evidence. Do not rely on the year being mentioned in another finding. Preserve the population intersection, budgets and comparison object as well.",
                }
            )
        branch_scopes = _missing_branch_scopes(section["sentences"][0], native_text)
        if branch_scopes:
            raise ValueError(
                {
                    "code": "missing_conjunctive_scope",
                    "finding": index,
                    "finding_title": section["title"],
                    "claims": branch_scopes,
                    "instruction": "Rewrite this whole finding using only supported updated evidence. Each sentence naming the feature threshold must retain the sample-count condition of that same branch, or an explicit supported instance-count bound. A small/large condition in another sentence or another branch does not supply this scope. Do not transfer conditions from the original tree or invent conditions for an incomplete passage; drop optional unsupported branch detail instead. Keep other valid findings.",
                }
            )
    return grounded


async def _request(
    model: OneShotModelProvider,
    *,
    owner: str,
    user: str,
    language: str,
    attachments: tuple[ModelAttachment, ...],
    data: dict,
    phase: str,
    schema: type[BaseModel],
) -> str:
    model_key = PREVIEW_MODEL if phase in ("generate", "scope", "repair") else EVIDENCE_AUDIT_MODEL
    instructions = f"{LANGUAGE_INSTRUCTIONS[language]}\n" + {
        "generate": INSTRUCTIONS,
        "audit": EVIDENCE_AUDIT_INSTRUCTIONS,
        "scope": SCOPE_AUDIT_INSTRUCTIONS,
    }.get(phase, NATIVE_REVIEW_INSTRUCTIONS)
    if phase == "repair":
        instructions += "\nvalidation_errors列出上一版输出的事实范围、措辞、格式、长度或原生行号错误。按错误所指标题及数组索引逐项修正，返回完整结果并保留正确的独立发现，不要直接重发上一版。"
    instructions += "\n" + EVIDENCE_COMPLETENESS_INSTRUCTIONS
    if phase == "repair" and "repair_target" in data:
        instructions += "\n本次仅纠正draft中的一条发现，其他已验证条目由服务端保留。只能返回0或1条，不添加其他主题。validation_errors中的source_condition为真实原文条件，必须明确应用到所指claim和阈值，不能用其他句子或分支的条件代替。无法支持该条时可返回空findings，但不要重写未提供的其他条目。"
    input_data = {
        **data,
        "phase": phase,
        "output_schema": schema.model_json_schema(),
        "final_check": "Write each summary as updated-version facts only; do not retell what the original version said, omitted, measured or preferred. The original sources are for counterevidence and navigation, not an extra old-version summary. State every interpretation-changing year, budget, comparison object, population intersection, default and exception in that finding itself. Preserve may/could/suspect as uncertainty, never an established cause. A deleted sentence or shortened list alone is not a substantive change or a retraction. Keep each finding on one topic. For native review, use supplied page/line IDs and choose direct supporting evidence first; do not transcribe quotations. Check every clause against its supporting text before returning JSON.",
    }
    if phase in ("scope", "repair"):
        input_data["final_check"] = (
            "Independently correct each finding's scientific scope using the provided native pages. "
            "Keep metric denominators/normalization in the finding itself, not only in the sources. "
            "Distinguish a ratio from an increase; retain all inherited branch conditions and uncertainty. "
            "Every comparative claim must explicitly name its comparator; comparisons against baselines "
            "must not be mixed with comparisons among evaluated systems. Drop an optional comparison "
            "rather than leaving its object implicit. "
            "Do not derive extra relationships from displayed equations: permission to use a simpler "
            "alternative does not establish algebraic equivalence or reduction. State only relationships "
            "explicitly supported by the body text. Keep each property attached to its estimator or "
            "algorithm variant and its conditions; omit unchanged background properties that are not "
            "needed to explain the update. "
            "Do not add topics or infer global novelty from these windows. Return the complete corrected JSON."
        )
    if phase == "repair":
        input_data["validation_errors"] = input_data.pop("validation_errors", [])
    input_text = json.dumps(input_data, ensure_ascii=False)
    started = perf_counter()
    result = await model.invoke(
        ModelInvocationRequest(
            invocation_id=uuid4().hex,
            owner_id=owner,
            user_id=user,
            project_id="",
            purpose=PREVIEW_PURPOSE,
            model_key=model_key,
            instructions=instructions,
            input_text=input_text,
            attachments=attachments,
            limits=ModelInvocationLimits(
                len(input_text) + len(instructions), OVERVIEW_OUTPUT_TOKENS
            ),
            json_output=True,
            # The domain owns validation and bounded repair of complete JSON responses.
            require_tool_free=True,
            exact_model=True,
            thinking=ModelThinking(enabled=False),
        )
    )
    logger.info(
        "%s phase=%s model=%s status=%s attachments=%d elapsed_ms=%d input_tokens=%d output_tokens=%d error_code=%s",
        PREVIEW_PURPOSE,
        phase,
        model_key,
        result.status.value,
        len(attachments),
        (perf_counter() - started) * 1000,
        result.usage.input_tokens,
        result.usage.output_tokens,
        result.error_code,
    )
    if result.status != ModelInvocationStatus.COMPLETED:
        raise RuntimeError(result.error_code or result.status.value)
    return result.output_text


async def generate_preview(
    previous: bytes,
    updated: bytes,
    model: OneShotModelProvider,
    *,
    owner: str,
    user: str,
    language: str,
) -> dict | None:
    attachments = (
        ModelAttachment(PDF_MEDIA_TYPE, base64.b64encode(previous).decode("ascii"), ORIGINAL_FILE),
        ModelAttachment(PDF_MEDIA_TYPE, base64.b64encode(updated).decode("ascii"), UPDATED_FILE),
    )
    try:
        documents = await run_in_threadpool(
            lambda: tuple(
                pdf_document_lines(payload, range(1, pdf_document_info(payload).page_count + 1))
                for payload in (previous, updated)
            )
        )
    except PdfDocumentError as error:
        logger.warning("%s pdf_unavailable error=%s", PREVIEW_PURPOSE, error)
        return None
    metadata = [
        {"name": name, "role": side, "physical_pages": len(pages)}
        for name, side, pages in zip(
            (ORIGINAL_FILE, UPDATED_FILE), ("original", "updated"), documents, strict=True
        )
    ]
    native_documents = [
        {
            **metadata[index],
            "pages": [
                {
                    "page": page.page,
                    "line_count": len(page.lines),
                    "lines": [{"line": line.number, "text": line.text} for line in page.lines],
                }
                for page in pages
            ],
        }
        for index, pages in enumerate(documents)
    ]
    try:
        raw = await _request(
            model,
            owner=owner,
            user=user,
            language=language,
            attachments=attachments,
            data={"language": language, "documents": metadata},
            phase="generate",
            schema=VersionOverview,
        )
        draft, errors = _decode(VersionOverview, raw)
        data: dict[str, Any] = {
            "language": language,
            "documents": native_documents,
            "candidate_topics": (
                [
                    {"title": finding.title, "category": finding.category}
                    for finding in draft.findings
                ]
                if draft
                else []
            ),
            "validation_errors": errors,
        }
        reviewed = None
        repair_base: ReviewedOverview | None = None
        repair_index: int | None = None
        for phase in ("review", "audit", "scope", "repair"):
            response_schema: type[ReviewedOverview] = ReviewedOverview
            if phase in ("audit", "scope") and reviewed is not None:
                data["documents"] = _audit_documents(
                    native_documents, reviewed, complete_original=phase == "audit"
                )
            elif phase == "repair":
                data["documents"] = native_documents
                if reviewed is not None:
                    repair_index = _repair_index(errors, len(reviewed.findings))
                    if repair_index is not None:
                        repair_base = reviewed
                        target = ReviewedOverview(
                            findings=[reviewed.findings[repair_index]], impact=reviewed.impact
                        )
                        data["draft"] = target.model_dump()
                        data["candidate_topics"] = [
                            {
                                "title": target.findings[0].title,
                                "category": target.findings[0].category,
                            }
                        ]
                        data["documents"] = _audit_documents(
                            native_documents, target, complete_original=False
                        )
                        data["validation_errors"] = [
                            {**error, "finding": 0, "original_finding_index": repair_index}
                            for error in errors
                        ]
                        data["repair_target"] = {"original_finding_index": repair_index}
                        response_schema = SingleFindingRepair
                        logger.info("%s focused_repair finding=%d", PREVIEW_PURPOSE, repair_index)
            raw = await _request(
                model,
                owner=owner,
                user=user,
                language=language,
                attachments=(),
                data=data,
                phase=phase,
                schema=response_schema,
            )
            reviewed, errors = _decode(response_schema, raw)
            if (
                phase == "repair"
                and reviewed is not None
                and repair_base is not None
                and repair_index is not None
            ):
                combined = repair_base.findings.copy()
                combined[repair_index : repair_index + 1] = reviewed.findings
                logger.info(
                    "%s focused_repair_merged finding=%d replacements=%d retained=%d",
                    PREVIEW_PURPOSE,
                    repair_index,
                    len(reviewed.findings),
                    len(repair_base.findings) - 1,
                )
                reviewed = ReviewedOverview(
                    findings=combined,
                    impact=repair_base.impact if reviewed.findings else "uncertain",
                )
            data["draft"] = reviewed.model_dump() if reviewed else raw
            if phase in ("review", "audit") and (reviewed is None or reviewed.findings):
                data["validation_errors"] = errors
                continue
            if reviewed is not None:
                try:
                    return await run_in_threadpool(_project, reviewed, previous, updated, language)
                except (ValueError, PdfDocumentError) as error:
                    errors = [
                        (
                            error.args[0]
                            if error.args and isinstance(error.args[0], dict)
                            else {"code": "invalid_evidence", "detail": str(error)}
                        )
                    ]
            data["validation_errors"] = errors
            logger.info("%s validation_failed phase=%s errors=%s", PREVIEW_PURPOSE, phase, errors)
        logger.warning("%s validation_failed errors=%s", PREVIEW_PURPOSE, errors)
    except RuntimeError as error:
        logger.warning("%s model_unavailable error=%s", PREVIEW_PURPOSE, error)
    return None
