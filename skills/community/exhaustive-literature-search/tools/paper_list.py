"""Build the confirmed paper list from a validated, frozen candidate set."""
from collections import defaultdict
from itertools import combinations
import re
from urllib.parse import quote, urlsplit

import source_binding
import state

PMID_PATTERN = r"[0-9]+"
PMCID_PATTERN = rf"PMC{PMID_PATTERN}"
ARTICLE_ALIAS = re.compile(rf"(?:pmc:{PMCID_PATTERN}|pmid:{PMID_PATTERN})")
SEARCH_ATTACHMENT_TITLE = re.compile(
    r"^(?:(?:supplement(?:al|ary)? (?:material|file|appendix)|appendix)(?: [a-z]?\d+| [a-z])? "
    r"(?:database )?search strateg(?:y|ies)\b|"
    r"(?:database )?search strateg(?:y|ies) (?:attachment|appendix|supplement)(?: for .+)?$)"
)
SEARCH_TEMPLATE_TITLE = re.compile(
    r"^(?:(?:blank |fillable )?(?:(?:literature )?search (?:strategy|log)|database search) "
    r"(?:template|worksheet|form)(?: for .+)?|"
    r"(?:blank |fillable )?(?:template|worksheet|form) for (?:documenting )?(?:a )?search strateg(?:y|ies))$"
)
BLANK_TEMPLATE = re.compile(r"\b(?:blank|fillable)(?: [a-z]+){0,2} (?:template|worksheet|form)\b")
MATERIAL_TYPES = {
    "component": "supplementary_material",
    "dataset": "dataset",
    "search strategy": "search_strategy_attachment",
    "supplementary material": "supplementary_material",
    "template": "template",
    "worksheet": "template",
}


def _authors(paper):
    authors = paper.get("authors") or []
    if isinstance(authors, str):
        authors = [authors]
    if not isinstance(authors, list):
        return []
    names = [author.get("name") if isinstance(author, dict) else author for author in authors]
    return [name.strip() for name in names if isinstance(name, str) and name.strip()]


def _title(paper):
    title = " ".join(str(paper.get("title") or "").split())
    if (title.startswith(("<", "Unbound web candidate ", "http://", "https://"))
            or title.casefold() in {"untitled", "unknown", "n/a", "none"}
            or not any(char.isalnum() for char in title)):
        return ""
    return title


def _year(paper):
    match = re.match(r"^([12][0-9]{3})(?:\b|$)", str(paper.get("year") or paper.get("date") or ""))
    return match[1] if match else ""


def _nonpaper_material(paper):
    """Use positive evidence about the record itself, independent of its topical relevance."""
    aliases = set(state._aliases(paper))
    try:
        aliases.add(source_binding.locator(paper.get("url")))
    except ValueError:
        pass
    search_archive = sorted(key for key in aliases if key.startswith("doi:10.1079/searchrxiv."))
    if search_archive:
        return {"kind": "search_strategy_attachment", "evidence": search_archive[0]}
    venues = {source_binding.title_key(paper.get(field)) for field in ("venue", "journal_name")} - {""}
    if "searchrxiv" in venues:
        return {"kind": "search_strategy_attachment", "evidence": "searchRxiv venue"}
    material_type = source_binding.title_key(paper.get("type"))
    if material_type in MATERIAL_TYPES:
        return {"kind": MATERIAL_TYPES[material_type], "evidence": "record type: " + material_type}

    title = source_binding.title_key(_title(paper))
    if SEARCH_ATTACHMENT_TITLE.match(title):
        return {"kind": "search_strategy_attachment", "evidence": "title identifies a search strategy attachment"}

    is_repository = any(key.startswith("doi:10.5281/zenodo.") for key in aliases)
    description = source_binding.title_key(paper.get("abstract"))
    if (SEARCH_TEMPLATE_TITLE.fullmatch(title) and (is_repository or not venues)
            and (match := BLANK_TEMPLATE.search(description))):
        return {"kind": "template", "evidence": "description identifies a " + match[0]}
    return None


def _article_locator(url, *, expanded_pmc=True):
    """Recognize article routes that carry the same identifier across alternate views."""
    parsed = urlsplit(url)
    host, path = parsed.netloc.lower(), parsed.path
    if host == "pmc.ncbi.nlm.nih.gov":
        match = re.fullmatch(rf"/articles/({PMCID_PATTERN})/?", path)
        if match:
            return "pmc:" + match[1]
    if expanded_pmc and host == "europepmc.org":
        match = re.fullmatch(rf"/(?:articles/PMC|article/PMC/(?:PMC)?)({PMID_PATTERN})/?", path, re.IGNORECASE)
        if match:
            return "pmc:PMC" + match[1]
    if host == "pubmed.ncbi.nlm.nih.gov":
        match = re.fullmatch(rf"/({PMID_PATTERN})/?", path)
        if match:
            return "pmid:" + match[1]
    if host == "ebm.bmj.com":
        match = re.fullmatch(
            r"/content/(?:ebmed/)?early/\d{4}/\d{2}/\d{2}/(bmjebm-\d{4}-\d+)(?:\.full(?:\.pdf)?|\.abstract)?/?", path)
        if match:
            return "bmjebm:" + match[1]
    return ""


def _openalex_records(paper):
    observations = paper.get("observations")
    if not isinstance(observations, list):
        return
    for observation in observations:
        if not isinstance(observation, dict) or state._origin_source(observation.get("provenance")) != "openalex":
            continue
        record = observation.get("record")
        if isinstance(record, dict):
            yield record


def _openalex_aliases(paper, aliases, title, *, expanded_pmc):
    """Read only provider-recorded identity links for this work."""
    for record in _openalex_records(paper):
        if (source_binding.title_key(record.get("title")) != title
                or not set(state._aliases(record)) & aliases):
            continue
        for url in record.get("identity_locations", []):
            try:
                key = source_binding.locator(url)
            except ValueError:
                continue
            if key.startswith("arxiv:"):
                yield key
            elif key.startswith("url:"):
                article = _article_locator(url, expanded_pmc=expanded_pmc)
                if article.startswith(("pmc:", "pmid:")):
                    yield article
                else:
                    parsed = urlsplit(url)
                    pmc = re.fullmatch(r"/pmc/articles/(?:PMC)?([0-9]+)/?", parsed.path)
                    if parsed.netloc.lower() in {"www.ncbi.nlm.nih.gov", "europepmc.org"} and pmc:
                        yield "pmc:PMC" + pmc[1]


def _identity(paper, title, *, expanded_pmc, validate_article_ids):
    # These keys come from validated top-level metadata, never proposed web fields.
    aliases = set(state._aliases(paper))
    if validate_article_ids:
        aliases = {alias for alias in aliases
                   if not alias.startswith(("pmc:", "pmid:")) or ARTICLE_ALIAS.fullmatch(alias)}
    aliases |= set(_openalex_aliases(paper, aliases, title, expanded_pmc=expanded_pmc))
    locator = ""
    try:
        locator = source_binding.locator(paper.get("url"))
    except ValueError:
        pass
    article = _article_locator(paper["url"], expanded_pmc=expanded_pmc) if locator.startswith("url:") else ""
    if article:
        aliases.add(article)
    elif locator.startswith(("doi:", "arxiv:")):
        aliases.add(locator)
    for alias in sorted(aliases):
        if alias.startswith("doi:10.48550/arxiv."):
            arxiv = state._aliases({"arxiv_id": alias.removeprefix("doi:10.48550/arxiv.")})
            if arxiv:
                aliases.remove(alias)
                aliases.update(arxiv)
    stable = {key for key in aliases if key.startswith(("doi:", "arxiv:", "pmc:", "pmid:", "bmjebm:"))}
    keys = set(stable)
    keys.update(key for key in aliases if key.startswith(("paperhub:", "openalex:")))
    if title and locator.startswith("url:"):
        keys.add(("locator", title, locator))
    authors = tuple(source_binding.title_key(name) for name in _authors(paper))
    year = _year(paper)
    if title and authors and all(authors) and year:
        keys.add(("citation", title, authors, year))
    return stable, keys


def _conflict(identities):
    return len(identities) != len({key.split(":", 1)[0] for key in identities})


def _preprint_and_publication(left, right):
    return ((left and all(key.startswith("arxiv:") for key in left) and
             any(not key.startswith("arxiv:") for key in right)) or
            (right and all(key.startswith("arxiv:") for key in right) and
             any(not key.startswith("arxiv:") for key in left)))


def _bibliography(paper):
    title = source_binding.title_key(_title(paper))
    names = tuple(sorted(source_binding.title_key(name) for name in _authors(paper)))
    return (title, names) if title and names and all(names) else None


def _openalex_type(paper, kinds):
    citation = _bibliography(paper)
    return citation and any(
        record.get("type") in kinds and _bibliography(record) == citation
        for record in _openalex_records(paper)
    )


def _prefer_publications(review, members, identities, pool, blocked):
    preferred = {}
    for group in review:
        if len(group) < 2 or blocked.intersection(group):
            continue
        published = [leader for leader in group if any(key.startswith("doi:") for key in identities[leader])]
        if len(published) != 1:
            continue
        leader = published[0]
        versions = sorted(pid for other in group if other != leader for pid in members[other])
        if any(pool[pid]["status"] == "irrelevant" for other in group for pid in members[other]):
            continue
        if any(not _openalex_type(pool[pid], {"preprint"}) for pid in versions):
            continue
        publications = [pool[pid] for pid in sorted(members[leader])
                        if pool[pid]["status"] == "relevant"
                        and _openalex_type(pool[pid], {"article", "review"})]
        for paper in publications:
            if all(_bibliography(pool[pid]) == _bibliography(paper) for pid in versions):
                preferred[leader] = (paper["paper_id"], versions)
                break
    return preferred


def build(papers, run, safe_url, *, prefer_publications=True, filter_materials=True, expanded_pmc=True,
          validate_article_ids=True):
    """Return a deterministic publication view and keep decisions traceable to candidate IDs."""
    pool = {p["paper_id"]: p for p in papers if not p["confirmation_blocked"]}
    excluded = {}
    if filter_materials:
        for pid, paper in sorted(pool.items()):
            if material := _nonpaper_material(paper):
                excluded[pid] = material
        pool = {pid: paper for pid, paper in pool.items() if pid not in excluded}
    titles, buckets, aliases = defaultdict(list), defaultdict(list), {}
    distinct = set()
    for decision in run.get("identity_history", []):
        if decision["decision"] == "distinct":
            ids = sorted({state.canonical_paper_id(run, pid) for pid in decision["paper_ids"]})
            distinct.update(combinations(ids, 2))

    for pid, paper in sorted(pool.items()):
        title = source_binding.title_key(_title(paper))
        if title:
            titles[title].append(pid)
        aliases[pid], keys = _identity(paper, title, expanded_pmc=expanded_pmc,
                                       validate_article_ids=validate_article_ids)
        for key in keys:
            buckets[key].append(pid)

    parents = {pid: pid for pid in pool}
    members = {pid: {pid} for pid in pool}
    identities = {pid: stable_aliases.copy() for pid, stable_aliases in aliases.items()}
    conflicts = [set(issue["paper_ids"]) for issue in run.get("identity_conflicts", [])]
    conflicts.extend({pid} for pid, stable_aliases in aliases.items() if _conflict(stable_aliases))
    hard_conflicts = conflicts.copy()

    def root(pid):
        while pid != parents[pid]:
            pid = parents[pid]
        return pid

    # Match explicit identifiers before considering corroborated bibliographic metadata.
    for key, ids in sorted(buckets.items(), key=lambda item: (isinstance(item[0], tuple), item[0])):
        weak = isinstance(key, tuple)
        for left, right in combinations(ids, 2):
            a, b = sorted((root(left), root(right)))
            if a == b:
                continue
            if any(tuple(sorted((i, j))) in distinct for i in members[a] for j in members[b]):
                continue
            combined = identities[a] | identities[b]
            if _conflict(combined) or (weak and _preprint_and_publication(identities[a], identities[b])):
                conflicts.append({left, right})
                if _conflict(combined):
                    hard_conflicts.append({left, right})
                continue
            parents[b] = a
            members[a].update(members.pop(b))
            identities[a] = combined

    redirects = {**run.get("identity_redirects", {}),
                 **{pid: leader for pid in pool if (leader := root(pid)) != pid}}
    identity_pool = {}
    for leader, ids in members.items():
        # Prefer an entry with authors for the existing same-title distinctness check.
        paper = max((pool[pid] for pid in sorted(ids)), key=lambda p: len(_authors(p)))
        identity_pool[leader] = {**paper, "aliases": sorted(identities[leader])}
    review = state.unresolved_identity_groups({
        **run, "pool": identity_pool, "identity_redirects": redirects,
        "duplicate_suggestions": [*run.get("duplicate_suggestions", []), *titles.values()],
        "identity_conflicts": [{"paper_ids": ids} for ids in conflicts],
    })
    pending = {pid for group in review for pid in group}
    pending.update(root(pid) for pid, stable_aliases in aliases.items() if _conflict(stable_aliases))
    review.extend([pid] for pid in sorted(pending - {pid for group in review for pid in group}))

    preferred = {}
    if prefer_publications:
        blocked = {redirects.get(pid, pid) for issue in hard_conflicts for pid in
                   (state.canonical_paper_id(run, original) for original in issue)}
        preferred = _prefer_publications(review, members, identities, pool, blocked)
    confirmed, withheld = [], {"identity": [], "conflicting_judgments": [], "citation": []}
    for leader, ids in sorted(members.items()):
        relevant = [pool[pid] for pid in sorted(ids) if pool[pid]["status"] == "relevant"]
        if not relevant:
            continue
        if leader in preferred:
            relevant = [pool[preferred[leader][0]]]
        elif leader in pending:
            withheld["identity"].append(leader)
            continue
        if any(pool[pid]["status"] == "irrelevant" for pid in ids):
            withheld["conflicting_judgments"].append(leader)
            continue
        doi = next((key[4:] for key in identities[leader] if key.startswith("doi:")), "")
        arxiv = next((key[6:] for key in identities[leader] if key.startswith("arxiv:")), "")
        pmc = next((key[4:] for key in identities[leader] if key.startswith("pmc:")), "")
        pmid = next((key[5:] for key in identities[leader] if key.startswith("pmid:")), "")
        canonical_url = (("https://doi.org/" + quote(doi, safe="/:")) if doi else
                         ("https://pmc.ncbi.nlm.nih.gov/articles/" + pmc + "/") if pmc else
                         ("https://pubmed.ncbi.nlm.nih.gov/" + pmid + "/") if pmid else
                         ("https://arxiv.org/abs/" + arxiv) if arxiv else "")
        usable = [p for p in relevant if _title(p) and (canonical_url or safe_url(p.get("url")))]
        if not usable:
            withheld["citation"].append(leader)
            continue
        # Select the judgment by evidence and metadata completeness, independently of score.
        paper = max(usable, key=lambda p: (p.get("evidence_level") in {"fulltext", "full_text"},
                                          bool(_authors(p)), bool(_year(p))))
        metadata = sorted((pool[pid] for pid in ids), key=lambda p: (
            not bool(_authors(p)), not bool(_year(p)), p["paper_id"]))
        authors = _authors(paper) or next((_authors(p) for p in metadata if _authors(p)), [])
        date = paper.get("date") or _year(paper) or next(
            (p.get("date") or _year(p) for p in metadata if _year(p)), "")
        confirmed.append({
            "paper_id": paper["paper_id"], "title": _title(paper), "authors": authors,
            "date": date, "year": _year({"date": date}), "url": canonical_url or safe_url(paper.get("url")),
            "doi": doi, "arxiv_id": arxiv, "status": "relevant", "relevance_score": paper["relevance_score"],
            "reason": paper["reason"], "evidence_level": paper["evidence_level"],
        })
    confirmed.sort(key=lambda p: (-p["relevance_score"], p["title"].casefold(), p["paper_id"]))
    result = {
        "confirmed": confirmed, "withheld": withheld,
        "groups": {leader: sorted(ids) for leader, ids in sorted(members.items()) if len(ids) > 1},
        "identity_groups": [sorted(pid for leader in group for pid in members[leader]) for group in review],
    }
    if prefer_publications:
        result["preferred_publications"] = {pid: versions for pid, versions in preferred.values()}
    if filter_materials:
        result["excluded_materials"] = excluded
    return result
