"""Summarize the most important grounded change between two readable PDF versions."""

from __future__ import annotations

import re
import textwrap
import unicodedata
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from itertools import zip_longest
from typing import Literal, NotRequired, TypedDict

Impact = Literal["core", "extension", "uncertain"]
Change = Literal["core", "case_with_appendix", "case", "topic", "unclear"]

Preview = TypedDict(
    "Preview",
    {
        "state": Literal["unavailable", "unchanged", "changed"],
        "impact": Impact,
        "change": Change,
        "topic": str,
    },
)

NUMBERED_HEADING = re.compile(r"^(\d+(?:\.\d+)*)(?:[.)])?\s+([A-Z\u3400-\u9fff].+)$")
APPENDIX_HEADING = re.compile(r"^(?:Appendix\s+)?[A-Z](?:\.\d+)*\.\s+(.+)$")
INLINE_ABSTRACT = re.compile(r"^(?:Abstract|摘要)[.：:]\s*(.*)$", re.IGNORECASE)
NAMED_CLAIM = re.compile(
    r"^(Definition|Theorem|Lemma|Proposition|Corollary) \d+(?:\.\d+)*\s+\((.+?)\)[.]\s*(.*)$",
    re.IGNORECASE,
)
CROSS_REFERENCE = re.compile(
    r"\b(Definition|Theorem|Lemma|Proposition|Corollary|Remark|Section|Figure|Table|Eq\.)\s+\d+(?:\.\d+)*",
    re.IGNORECASE,
)
SENTENCE_BREAK = re.compile(r"(?<=[.!?。！？])\s+(?=[A-Z\u3400-\u9fff])")
BODY_KIND = "body"
CORE_SECTIONS = {
    "methods",
    "materials and methods",
    "methodology",
    "results",
    "main results",
    "main result",
    "conclusion",
    "conclusions",
    "方法",
    "研究方法",
    "结果",
    "主要结论",
    "结论",
}
CASE_SECTIONS = {
    "experiments",
    "evaluation",
    "experimental evaluation",
    "case study",
    "case studies",
    "applications",
    "examples",
    "vignettes",
    "实验",
    "评估",
    "应用",
    "案例",
}
FRAMING_SECTIONS = {
    "abstract",
    "introduction",
    "abstracts",
    "background",
    "related work",
    "discussion",
    "limitations",
    "摘要",
    "引言",
    "绪论",
    "背景",
    "相关工作",
    "讨论",
}
IGNORED_SECTIONS = {
    "references",
    "bibliography",
    "acknowledgements",
    "acknowledgments",
    "参考文献",
    "致谢",
}
REPEATED_PAGE_EDGE = 3
MAX_HEADING_LENGTH = 96
MIN_TOPIC_WORDS = 10
CORE_SIMILARITY = 0.88
STABLE_CLAIM_MINIMUM = 2
MAX_CORE_TOKENS = 1800
MAX_ABSTRACT_CHARS = 1800
CRITICAL_WORDS = {"no", "not", "never", "without", "cannot", "only", "except", "无", "不", "未"}
DIFF_CHARS = 36_000
DIFF_EXCERPT_CHARS = 750
DIFF_CONTEXT_CHARS = 180
REFERENCE_URL = re.compile(r"https?://[^\s]+")
REFERENCE_CONTINUATION = re.compile(r"^[A-Za-z0-9_~/?#&=%+.-]+$")
REFERENCE_MIN_LABEL_WORDS = 3
REFERENCE_DIFF_CHARS = 4_000
METHOD_OR_CONCLUSION = re.compile(
    r"\b(?:methods?|methodology|approach|frameworks?|configuration|design|setup|protocol|"
    r"algorithms?|definitions?|assumptions?|calibration|implementation|inference|"
    r"metrics?|conclusions?|limitations?|scope)\b|方法|算法|定义|假设|结论|局限|适用范围"
)
RESULTS_HEADING = re.compile(r"\b(?:results?|findings?)\b|结果")
DIFF_METHOD_HEADING = re.compile(r"\b(?:kernels?|hyper[- ]?parameters?|optimization)\b")
DIFF_SENTENCE_BREAK = re.compile(r"(?<=[.!?])\s+(?=[A-Z])|(?<=[。！？])\s*")
RESULT_EVIDENCE = re.compile(
    r"\b(?:experiment|evaluation|simulation|test|error|failure|benchmark|ranking)\w*\b",
    re.IGNORECASE,
)
REPRODUCIBILITY_EVIDENCE = re.compile(
    r"\b(?:code|software|implementation|package|artifacts?)\b.{0,120}"
    r"\b(?:available|released|published|provided)\b|\bimplemented (?:in|as part of)\b",
    re.IGNORECASE,
)
ANALYSIS_EVIDENCE = re.compile(
    r"\b(?:(?:one|two|[1-9])[- ]sample|goodness[- ]of[- ]fit|"
    r"statistically significant|confidence interval|"
    r"(?:test|experiment|simulation)s? (?:was|were) (?:performed|run|conducted)|"
    r"(?:observed|found|compared|evaluated) (?:that|at|under)|"
    r"(?:was|were) (?:evaluated|compared|assessed)|"
    r"(?:results|simulations|experiments) (?:show|indicate|demonstrate)|"
    r"we (?:find|found|note|observe)|(?:more|less) powerful|indistinguishable|"
    r"errors? (?:increase|decrease))\b",
    re.IGNORECASE,
)
DIRECTIONAL_RESULT = re.compile(
    r"\b(?:errors?|performance|accuracy|power|cost|time)\b.{0,60}"
    r"\b(?:increas\w*|decreas\w*|higher|lower|improv\w*|worse|better)\b",
    re.IGNORECASE,
)


class VersionDifference(TypedDict):
    section: str
    old: str
    new: str
    old_context: NotRequired[str]
    new_context: NotRequired[str]


def normalize_pdf_text(raw: str) -> str:
    normalized = unicodedata.normalize("NFKC", raw).replace("\u00ad", "-")
    return " ".join(
        "".join(char for char in normalized if char.isprintable() or char.isspace()).split()
    )


def _key(title: str) -> str:
    return " ".join(re.findall(r"\w+", title.casefold()))


def _reflow(lines: Sequence[str]) -> str:
    return re.sub(r"(?<=[A-Za-z])- (?=[a-z])", "", " ".join(lines))


def _tokens(value: str) -> list[str]:
    return re.findall(
        r"[\u3400-\u9fff]|[^\W\d_]+|\d+(?:\.\d+)*|[<>≤≥=−+]",
        CROSS_REFERENCE.sub(r"\1", value).casefold(),
    )


def _topic_terms(title: str) -> set[str]:
    return {
        term.removesuffix("s") if len(term) > 3 else term
        for term in _tokens(title)
        if len(term) >= 3
    }


@dataclass
class Part:
    title: str
    kind: str
    level: int
    lines: list[str] = field(default_factory=list)
    scope: tuple[str, ...] = ()

    @property
    def key(self) -> str:
        return _key(self.title)

    @property
    def text(self) -> str:
        return _reflow(self.lines)


def body_page_lines(pages: Sequence[str]) -> list[list[str]]:
    lines = [list(filter(None, map(normalize_pdf_text, page.split("\n")))) for page in pages]
    edges = Counter(line for page in lines for line in {*page[:1], *page[-1:]})
    return [
        [
            line
            for index, line in enumerate(page)
            if index not in (0, len(page) - 1)
            or not (line.isdecimal() or edges[line] >= REPEATED_PAGE_EDGE)
        ]
        for page in lines
    ]


def _sections(pages: Sequence[str]) -> list[Part]:
    sections = [Part("", BODY_KIND, 0)]
    for page in body_page_lines(pages):
        for line in page:
            numbered = NUMBERED_HEADING.fullmatch(line)
            title = numbered[2] if numbered else line
            key = _key(title)
            level = numbered[1].count(".") + 1 if numbered else 1
            kind = BODY_KIND
            body = ""
            if match := INLINE_ABSTRACT.fullmatch(line):
                kind, title, body = "framing", "Abstract", match[1]
            elif key in IGNORED_SECTIONS:
                kind = "ignore"
            elif key in CORE_SECTIONS:
                kind = "core"
            elif key in CASE_SECTIONS:
                kind = "case_group"
            elif key in FRAMING_SECTIONS:
                kind = "framing"
            elif (appendix := APPENDIX_HEADING.fullmatch(line)) and (
                line.startswith("Appendix ")
                or _key(appendix[1]).startswith("proof")
                or (
                    sections[-1].kind == "appendix"
                    and len(appendix[1]) <= MAX_HEADING_LENGTH
                    and not appendix[1].endswith((".", ",", ";", ":"))
                )
            ):
                kind, title = "appendix", appendix[1]
            elif (
                numbered
                and sections[-1].kind != "ignore"
                and not REFERENCE_URL.search(line)
                and 3 <= len(title) <= MAX_HEADING_LENGTH
                and not CROSS_REFERENCE.match(title)
                and not title.endswith((".", ",", ";", ":"))
            ):
                parent = next((part for part in reversed(sections) if part.level < level), None)
                if parent and parent.kind in {"case_group", "case"}:
                    kind = "case"
                elif parent and parent.kind in {"ignore", "appendix"}:
                    kind = parent.kind
                else:
                    kind = "topic"
            if kind != BODY_KIND:
                parent = next((part for part in reversed(sections) if part.level < level), None)
                scope: tuple[str, ...] = ()
                if kind == "case" and parent:
                    # Studies often rename the experiments section while retaining its cases.
                    scope = (
                        (parent.kind,)
                        if parent.kind == "case_group"
                        else (*parent.scope, parent.key)
                    )
                sections.append(Part(title, kind, level, [body] if body else [], scope))
            else:
                sections[-1].lines.append(line)
    return [section for section in sections if section.kind != "ignore"]


def _claims(parts: Sequence[Part]) -> dict[str, Part]:
    claims = {}
    for section in parts:
        if section.kind in {"appendix", "case", "case_group", "framing"}:
            continue
        current = None
        for line in section.lines:
            if match := NAMED_CLAIM.match(line):
                current = Part(match[2], "core", 0, [match[3]])
                claims[_key(match[1] + " " + match[2])] = current
            elif current and not re.match(r"^(?:Remark|Example|Proof)\b", line):
                current.lines.append(line)
            else:
                current = None
    for claim in claims.values():
        # Compare the formal statement before the adjoining discussion.
        claim.lines = [" ".join(SENTENCE_BREAK.split(claim.text, maxsplit=2)[:2])]
    return claims


def _core_evidence(before: Sequence[Part], after: Sequence[Part]) -> tuple[str, bool]:
    old_core = {**_claims(before), **{part.key: part for part in before if part.kind == "core"}}
    new_core = {**_claims(after), **{part.key: part for part in after if part.kind == "core"}}
    stable = 0
    for key, part in new_core.items():
        former = old_core.get(key)
        if not former or not former.text or not part.text:
            continue
        first, second = _tokens(former.text), _tokens(part.text)
        if first == second and first:
            stable += 1
        elif first and second and max(len(first), len(second)) <= MAX_CORE_TOKENS:
            comparison = SequenceMatcher(None, first, second, autojunk=False)
            critical = any(
                token in CRITICAL_WORDS or token[0].isdigit()
                for operation, a, b, c, d in comparison.get_opcodes()
                if operation != "equal"
                for token in (*first[a:b], *second[c:d])
            )
            if comparison.ratio() < CORE_SIMILARITY or critical:
                return part.title, False
            stable += 1
    return "", stable >= STABLE_CLAIM_MINIMUM and old_core.keys() <= new_core.keys()


def content_changes(previous: Sequence[str], updated: Sequence[str]) -> Preview:
    before, after = _sections(previous), _sections(updated)

    # Discard front matter if the file exposes its abstract or numbered body.
    def body(parts: Sequence[Part]) -> list[Part]:
        return list(parts[1:] if len(parts) > 1 and parts[0].kind == BODY_KIND else parts)

    before, after = body(before), body(after)
    prior_text, next_text = (
        _tokens(" ".join(part.text for part in parts)) for parts in (before, after)
    )
    neutral: Preview = {"state": "changed", "impact": "uncertain", "change": "unclear", "topic": ""}
    if not prior_text or not next_text:
        return {**neutral, "state": "unavailable"}
    if prior_text == next_text:
        return {**neutral, "state": "unchanged"}

    core_change, core_stable = _core_evidence(before, after)
    if core_change:
        return {"state": "changed", "impact": "core", "change": "core", "topic": core_change}

    prior_topics = {part.key for part in before}
    added = [part for part in after if part.key not in prior_topics and part.title]
    if case := max(
        (
            part
            for part in added
            if part.kind == "case" and len(_tokens(part.text)) >= MIN_TOPIC_WORDS
        ),
        key=lambda part: len(part.text),
        default=None,
    ):
        case_terms = _topic_terms(case.title)
        appendix = any(
            part.kind == "appendix" and len(case_terms & _topic_terms(part.title)) >= 2
            for part in added
        )
        return {
            "state": "changed",
            "impact": "extension" if core_stable else "uncertain",
            "change": "case_with_appendix" if appendix else "case",
            "topic": case.title,
        }

    if topic := next(
        (
            part
            for part in added
            if part.kind in {"topic", "core"} and len(_tokens(part.text)) >= MIN_TOPIC_WORDS
        ),
        None,
    ):
        return {**neutral, "change": "topic", "topic": topic.title}
    return neutral


def version_abstract(pages: Sequence[str]) -> str:
    return next(
        (
            part.text[:MAX_ABSTRACT_CHARS]
            for part in _sections(pages)
            if part.key in {"abstract", "摘要"}
        ),
        "",
    )


SectionKey = tuple[tuple[str, ...], str, int]


def _difference_parts(
    parts: Sequence[Part], counterparts: Sequence[Part]
) -> dict[SectionKey, Part]:
    headings = {part.key: part.title for part in counterparts if part.title}
    counts: Counter[tuple[tuple[str, ...], str]] = Counter()
    indexed = {}
    for original in parts:
        part = original
        if (
            part.kind == "framing"
            and not METHOD_OR_CONCLUSION.search(part.key)
            and not REPRODUCIBILITY_EVIDENCE.search(part.text)
        ):
            continue
        if part.kind == BODY_KIND and len(parts) > 1:
            continue
        if (
            part.kind == "appendix"
            and part.key not in headings
            and not METHOD_OR_CONCLUSION.search(part.key)
            and (part.key.startswith("proof") or not RESULT_EVIDENCE.search(part.text))
        ):
            continue
        if part.title and part.lines and part.key not in headings:
            expanded = _key(f"{part.title} {part.lines[0]}")
            if expanded in headings:
                part = Part(headings[expanded], part.kind, part.level, part.lines[1:], part.scope)
        identity = (part.scope, part.key)
        counts[identity] += 1
        indexed[*identity, counts[identity]] = part
    return indexed


def _excerpt_chunks(sentences: Sequence[str]) -> list[str]:
    chunks: list[str] = []
    current = ""
    for sentence in sentences:
        if current and len(current) + len(sentence) + 1 > DIFF_EXCERPT_CHARS:
            chunks.append(current)
            current = ""
        if len(sentence) > DIFF_EXCERPT_CHARS:
            chunks.extend(textwrap.wrap(sentence, DIFF_EXCERPT_CHARS, break_on_hyphens=False))
        else:
            current = f"{current} {sentence}" if current else sentence
    if current:
        chunks.append(current)
    return chunks


def _sentence_differences(old: Part, new: Part) -> list[VersionDifference]:
    before = DIFF_SENTENCE_BREAK.split(" ".join(old.lines)) if old.lines else []
    after = DIFF_SENTENCE_BREAK.split(" ".join(new.lines)) if new.lines else []
    matcher = SequenceMatcher(
        None,
        [tuple(_tokens(_reflow(sentence.split()))) for sentence in before],
        [tuple(_tokens(_reflow(sentence.split()))) for sentence in after],
    )
    excerpts = []
    for operation, a, b, c, d in matcher.get_opcodes():
        if operation == "equal":
            continue
        left = _excerpt_chunks(before[a:b])
        right = _excerpt_chunks(after[c:d])
        for former, revised in zip_longest(left, right, fillvalue=""):
            excerpt = VersionDifference(section=new.title or old.title, old=former, new=revised)
            if before:
                excerpt["old_context"] = _nearby_sentence(before, a)
            if after:
                excerpt["new_context"] = _nearby_sentence(after, c)
            excerpts.append(excerpt)
    return excerpts


def _nearby_sentence(sentences: list[str], position: int) -> str:
    index = min(position, len(sentences) - 1)
    context = " ".join(sentences[index : index + 2])
    return textwrap.shorten(context, width=DIFF_CONTEXT_CHARS, placeholder="")


def _neighbor_context(
    key: SectionKey,
    sections: dict[SectionKey, Part],
    counterparts: dict[SectionKey, Part],
    excerpt: str,
) -> str:
    terms = _topic_terms(excerpt)
    if REPRODUCIBILITY_EVIDENCE.search(excerpt):
        statements = [
            sentence
            for part in counterparts.values()
            for sentence in DIFF_SENTENCE_BREAK.split(" ".join(part.lines))
            if len(sentence) <= DIFF_EXCERPT_CHARS and REPRODUCIBILITY_EVIDENCE.search(sentence)
        ]
        related = max(statements, key=lambda value: len(terms & _topic_terms(value)), default="")
        if related and terms & _topic_terms(related):
            return related
    if key not in counterparts:
        generic = {
            "method",
            "setting",
            "result",
            "experiment",
            "evaluation",
            "simulation",
            "validation",
            "discussion",
            "proof",
            "overview",
            "analysis",
        }
        topic = _topic_terms(key[1]) - generic
        statements = [
            sentence
            for part in counterparts.values()
            for sentence in DIFF_SENTENCE_BREAK.split(" ".join(part.lines))
            if len(sentence) <= DIFF_EXCERPT_CHARS
        ]
        frequency = Counter(word for sentence in statements for word in _topic_terms(sentence))
        # A rare topic in body prose outranks generic headings such as kernel methods.
        related = max(
            statements,
            key=lambda value: (
                sum(1 / frequency[word] for word in topic & _topic_terms(value)),
                len(terms & _topic_terms(value)),
            ),
            default="",
        )
        if related and len(topic & _topic_terms(related)) >= 2:
            return related
    scope = key[0]
    if scope and excerpt:
        terms = {word for word in _tokens(excerpt) if len(word) > 3}
        comparisons = (
            sentence
            for part in counterparts.values()
            if part.scope == scope
            for sentence in DIFF_SENTENCE_BREAK.split(" ".join(part.lines))
            if len(sentence) <= DIFF_EXCERPT_CHARS and ANALYSIS_EVIDENCE.search(sentence)
        )
        related = max(
            comparisons,
            key=lambda sentence: len(terms.intersection(_tokens(sentence))),
            default="",
        )
        if related and terms.intersection(_tokens(related)):
            return textwrap.shorten(related, width=DIFF_CONTEXT_CHARS, placeholder="")
    ordered = list(sections)
    position = ordered.index(key)
    neighbors = sorted(enumerate(ordered), key=lambda item: abs(item[0] - position))
    nearby = (counterparts.get(item) for _, item in neighbors)
    for neighbor in (*nearby, *counterparts.values()):
        if neighbor and neighbor.lines:
            context = textwrap.shorten(
                " ".join(neighbor.lines), width=DIFF_CONTEXT_CHARS, placeholder=""
            )
            if context:
                return context
    return ""


def reference_passages(pages: Sequence[str]) -> dict[str, tuple[str, str]]:
    """Keep a reference's purpose and URL together, independently of footnote numbering."""
    references: dict[str, tuple[str, str]] = {}
    ambiguous: set[str] = set()
    for page in pages:
        lines = page.splitlines()
        for index, raw in enumerate(lines):
            line = normalize_pdf_text(raw)
            match = REFERENCE_URL.search(line)
            if not match:
                continue
            prefix = re.sub(r"^\d+[.)]?\s+", "", line[: match.start()]).strip()
            key = _key(prefix)
            if len(key.split()) < REFERENCE_MIN_LABEL_WORDS:
                continue
            text = prefix + " " + match.group()
            if match.group().endswith("/") and index + 1 < len(lines):
                following = normalize_pdf_text(lines[index + 1])
                if (
                    following
                    and not following.isdecimal()
                    and REFERENCE_CONTINUATION.fullmatch(following)
                ):
                    text += " " + following
            url = text[len(prefix) :].replace(" ", "").rstrip(".,;)")
            if key in references and references[key] != (text, url):
                ambiguous.add(key)
            references[key] = (text, url)
    return {key: value for key, value in references.items() if key not in ambiguous}


def version_differences(previous: Sequence[str], updated: Sequence[str]) -> list[VersionDifference]:
    """Find changed excerpts locally and reserve the input budget for likely research changes."""
    before, after = _sections(previous), _sections(updated)
    old = _difference_parts(before, after)
    new = _difference_parts(after, before)
    groups = []
    for key in dict.fromkeys((*new, *old)):
        empty = Part("", BODY_KIND, 0)
        former, revised = old.get(key, empty), new.get(key, empty)
        if excerpts := _sentence_differences(former, revised):
            if not former.lines and key in new:
                for excerpt in excerpts:
                    excerpt["old_context"] = _neighbor_context(key, new, old, excerpt["new"])
            if not revised.lines and key in old:
                for excerpt in excerpts:
                    excerpt["new_context"] = _neighbor_context(key, old, new, excerpt["old"])
            title = key[1]
            priority = (
                METHOD_OR_CONCLUSION.search(title)
                or RESULTS_HEADING.search(title)
                or DIFF_METHOD_HEADING.search(title)
                or former.kind in {"case", "case_group"}
                or revised.kind in {"case", "case_group"}
                or any(
                    REPRODUCIBILITY_EVIDENCE.search(excerpt["old"])
                    or REPRODUCIBILITY_EVIDENCE.search(excerpt["new"])
                    for excerpt in excerpts
                )
            )
            excerpts.sort(
                key=lambda excerpt: (
                    -len(DIRECTIONAL_RESULT.findall(excerpt["new"])),
                    -len(ANALYSIS_EVIDENCE.findall(excerpt["new"])),
                    -len(RESULT_EVIDENCE.findall(excerpt["new"])),
                    -len(REPRODUCIBILITY_EVIDENCE.findall(excerpt["new"])),
                )
            )
            groups.append((bool(priority), excerpts))

    old_references, new_references = reference_passages(previous), reference_passages(updated)
    changes: list[VersionDifference] = []
    reference_budget = REFERENCE_DIFF_CHARS
    for reference_key, value in new_references.items():
        if reference_key in old_references and old_references[reference_key][1] != value[1]:
            reference: VersionDifference = {
                "section": "Reproducibility links",
                "old": old_references[reference_key][0],
                "new": value[0],
            }
            size = len(reference["section"]) + len(reference["old"]) + len(reference["new"])
            if size <= reference_budget:
                changes.append(reference)
                reference_budget -= size
    remaining = DIFF_CHARS - (REFERENCE_DIFF_CHARS - reference_budget)
    for priority in (True, False):
        matching = [excerpts for relevant, excerpts in groups if relevant == priority]
        for row in zip_longest(*matching):
            for excerpt in row:
                if excerpt is None:
                    continue
                size = sum(map(len, excerpt.values()))
                if size > remaining:
                    continue
                changes.append(excerpt)
                remaining -= size
    return changes
