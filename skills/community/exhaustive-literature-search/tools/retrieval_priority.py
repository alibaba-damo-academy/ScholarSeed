"""Lexical scheduling hints for inspection, never eligibility or semantic scores."""

import re


def lexical_priority(paper, concepts):
    """Prioritize likely useful evidence for inspection without changing state."""
    title = str(paper.get("title") or "").lower()
    text = title + " " + str(paper.get("abstract") or "").lower()
    terms = {term.strip().lower() for term in concepts if term.strip()}
    return sum(1 + (1.5 if term in title else 0) for term in terms if term in text)


def compute_similarity(paper_a, paper_b):
    """Return lexical overlap to vary inspection order, not to merge identities."""
    def words(paper):
        text = str(paper.get("title") or "") + " " + str(paper.get("abstract") or "")
        return set(re.findall(r"[a-z]{3,}", text.lower()))
    left, right = words(paper_a), words(paper_b)
    return len(left & right) / min(len(left), len(right)) if left and right else 0
