"""Lexical scheduling hints for inspection, never eligibility or semantic scores."""

import re


def prepare_concepts(concepts):
    terms = {term.strip().lower() for term in concepts if term.strip()}
    return tuple((term, re.compile(r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])")
                  if term.isascii() else None) for term in terms)


def lexical_priority(paper, prepared_concepts):
    """Prioritize likely useful evidence for inspection without changing state."""
    title = str(paper.get("title") or "").lower()
    abstract = str(paper.get("abstract") or "").lower()
    priority = 0
    for term, pattern in prepared_concepts:
        if pattern is not None:
            in_title, in_abstract = pattern.search(title), pattern.search(abstract)
        else:
            in_title, in_abstract = term in title, term in abstract
        priority += 2.5 if in_title else 1 if in_abstract else 0
    return priority


def similarity_words(paper):
    text = str(paper.get("title") or "") + " " + str(paper.get("abstract") or "")
    return set(re.findall(r"[a-z]{3,}", text.lower()))


def compute_similarity(left, right):
    """Return lexical overlap to vary inspection order, not to merge identities."""
    return len(left & right) / min(len(left), len(right)) if left and right else 0
