"""Lexical scheduling hints for inspection, never eligibility or semantic scores."""

import re


def lexical_priority(paper, concepts):
    """Prioritize likely useful evidence for inspection without changing state."""
    title = str(paper.get("title") or "").lower()
    abstract = str(paper.get("abstract") or "").lower()
    terms = {term.strip().lower() for term in concepts if term.strip()}
    priority = 0
    for term in terms:
        if term.isascii():
            pattern = re.compile(r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])")
            in_title, in_abstract = pattern.search(title), pattern.search(abstract)
        else:
            in_title, in_abstract = term in title, term in abstract
        priority += 2.5 if in_title else 1 if in_abstract else 0
    return priority


def compute_similarity(paper_a, paper_b):
    """Return lexical overlap to vary inspection order, not to merge identities."""
    def words(paper):
        text = str(paper.get("title") or "") + " " + str(paper.get("abstract") or "")
        return set(re.findall(r"[a-z]{3,}", text.lower()))
    left, right = words(paper_a), words(paper_b)
    return len(left & right) / min(len(left), len(right)) if left and right else 0
