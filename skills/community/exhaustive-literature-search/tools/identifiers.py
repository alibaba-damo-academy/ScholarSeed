"""Normalize arXiv references shared by retrieval and evidence identity."""

import re
from urllib.parse import unquote, urlsplit

ARXIV_HOSTS = frozenset({"arxiv.org", "www.arxiv.org", "export.arxiv.org"})
ARXIV_IDENTIFIER = re.compile(
    r"(?P<base>[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[a-z]{2})?/[0-9]{7})(?P<version>v[0-9]+)?",
    re.IGNORECASE | re.ASCII,
)


def arxiv_identifier(value, *, include_version=False):
    text = str(value or "").strip()
    if text.lower().startswith(("https://", "http://")):
        parsed = urlsplit(text)
        if parsed.netloc.lower() not in ARXIV_HOSTS:
            raise ValueError("invalid arXiv identifier")
        route = re.fullmatch(r"/(?:abs|pdf)/(.+)", unquote(parsed.path), re.IGNORECASE)
        text = route[1] if route else ""
    else:
        text = re.sub(r"^arxiv:\s*", "", unquote(text), flags=re.IGNORECASE)
    text = re.sub(r"\.pdf$", "", text, flags=re.IGNORECASE)
    match = ARXIV_IDENTIFIER.fullmatch(text)
    if match is None:
        raise ValueError("invalid arXiv identifier")
    base = match["base"].lower()
    if not include_version:
        return base
    if "/" in base:
        archive, number = base.split("/", 1)
        group, separator, subject = archive.partition(".")
        base = group + separator + subject.upper() + "/" + number
    return base + (match["version"] or "").lower()
