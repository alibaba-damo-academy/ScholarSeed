"""BM25 adapted from Infini-Memory (Apache-2.0), Copyright 2025 contributors.

Only tokenize/bm25_rank retained; document/frontmatter adapters removed.
Upstream license: ../licenses/Infini-Memory.txt; attribution in SOURCES.md.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Iterable

_TOKEN_RE = re.compile(r"[A-Za-z0-9_]+|[\u3400-\u9fff]")


def tokenize(value: str) -> list[str]:
    return [token.lower() for token in _TOKEN_RE.findall(value)]


def bm25_rank(
    query: str,
    texts: Iterable[str],
    *,
    k1: float = 1.5,
    b: float = 0.75,
) -> list[tuple[int, float]]:
    return bm25_rank_queries([query], texts, k1=k1, b=b)[0]


def bm25_rank_queries(
    queries: Iterable[str],
    texts: Iterable[str],
    *,
    k1: float = 1.5,
    b: float = 0.75,
) -> list[list[tuple[int, float]]]:
    """Rank independently for each query, sharing corpus statistics."""
    lengths = []
    postings: dict[str, list[tuple[int, int]]] = {}
    for index, text in enumerate(texts):
        counts = Counter(tokenize(text))
        lengths.append(sum(counts.values()))
        for term, frequency in counts.items():
            postings.setdefault(term, []).append((index, frequency))
    documents = len(lengths)
    average_length = sum(lengths) / max(documents, 1) or 1.0
    norms = [k1 * (1 - b + b * length / average_length) for length in lengths]
    results = []
    for query in queries:
        scores: dict[int, float] = {}
        for term in tokenize(query):
            hits = postings.get(term)
            if not hits:
                continue
            inverse = math.log(1 + (documents - len(hits) + 0.5) / (len(hits) + 0.5))
            for index, frequency in hits:
                score = inverse * frequency * (k1 + 1) / (frequency + norms[index])
                scores[index] = scores.get(index, 0.0) + score
        results.append(sorted(scores.items(), key=lambda item: (-item[1], item[0])))
    return results
