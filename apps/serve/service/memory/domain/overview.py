"""Parent task navigation with a list of independent points per canonical dimension."""

from copy import deepcopy

from jsonschema import Draft202012Validator

from service.memory.domain.model import DIMENSIONS, require

CONTRACT = "overview-parent-dimension-lists-v13"
PROJECTION = "parent-title-sources-dimension-lists-to-flat-v2"
CLASSIFICATION = "schema-dimension-restricted-primary-record-v1"
TITLE_MAXIMUM = 80
SUMMARY_GUIDELINE = 160
SUMMARY_DESCRIPTION = "One short, source-supported gist for this aspect. A named title restricts the statement to that parent task; statements that remain valid independently of the task belong in a null-title group. Select the common meaning worth remembering, rather than compress every record into a list. Omit whole secondary claims. Preserve the attribution, state and limits needed for the statement retained; do not infer missing state or strengthen a restriction. Aim to stay within 160 Unicode characters, without filling the allowance. This is a soft guideline: exceed it when necessary to preserve meaning and essential qualifications."


def obj(properties):
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


def schema(revision, record_dimensions):
    require(set(record_dimensions.values()) <= set(DIMENSIONS), "summary_dimension")
    ids = list(record_dimensions)
    work = {
        "title": {
            "type": ["string", "null"],
            "minLength": 1,
            "maxLength": TITLE_MAXIMUM,
            "description": "A brief source-supported description of the common parent research task, not one of its steps, phases or deliverables. Wording may differ from source names. Use null for statements whose validity does not depend on that task; mere relevance or shared conversation does not impose a task restriction.",
        },
        "title_support_ids": {
            "type": "array",
            "items": {"type": "string", "enum": ids},
            "description": "Unique record IDs supporting the shared task identity in title; at least one for a named task, empty for null title. These do not replace evidence for each content statement.",
        },
    }
    for dimension in DIMENSIONS:
        eligible = [key for key, value in record_dimensions.items() if value == dimension]
        if not eligible:
            work[dimension] = {"type": "array", "items": {"type": "null"}, "maxItems": 0}
            continue
        content = obj(
            {
                "primary_record_id": {"type": "string", "enum": eligible},
                "support_record_ids": {
                    "type": "array",
                    "items": {"type": "string", "enum": ids},
                    "description": "Unique IDs of records supporting this statement.",
                },
                "summary": {
                    "type": "string",
                    "minLength": 1,
                    "description": SUMMARY_DESCRIPTION,
                },
            }
        )
        work[dimension] = {"type": "array", "items": content}
    works = {"type": "array", "items": obj(work)}
    if not ids:
        works = {"type": "array", "maxItems": 0, "items": obj({})}
    return obj({"store_revision": {"type": "string", "enum": [str(revision)]}, "works": works})


def _content_works(document):
    return [work for work in document["works"] if any(work[d] for d in DIMENSIONS)]


def reference_order(document):
    refs = []
    for work in _content_works(document):
        for dimension in DIMENSIONS:
            for content in work[dimension]:
                refs.extend([content["primary_record_id"], *content["support_record_ids"]])
        refs.extend(work["title_support_ids"])
    return list(dict.fromkeys(refs))


def references(document):
    return set(reference_order(document))


def with_task_titles(items, works):
    """Attach titles from the structured result without changing canonical text or references."""
    layout = []
    for work in works:
        title = work["title"]
        for dimension in DIMENSIONS:
            points = work[dimension]
            for point in points or []:
                summary = point["summary"]
                layout.append((dimension, title, (title + "：" if title else "") + summary))
    if len(items) != len(layout) or any(
        (item["dimension"], item["text"]) != (dimension, text)
        for item, (dimension, _, text) in zip(items, layout)
    ):
        return items
    return [
        {**item, "task_title": title} if title else item
        for item, (_, title, _) in zip(items, layout)
    ]


def candidate_payload(document):
    return {"candidate_works": deepcopy(_content_works(document))}


def has_content(document):
    return bool(_content_works(document))


def _source_texts(record_dimensions: dict, record_texts: dict) -> None:
    require(
        isinstance(record_texts, dict)
        and set(record_texts) == set(record_dimensions)
        and all(isinstance(text, str) for text in record_texts.values()),
        "summary_source_texts",
    )


def _checked(output, revision, record_dimensions, record_texts, *, partition_union=False):
    _source_texts(record_dimensions, record_texts)
    Draft202012Validator(schema(revision, record_dimensions)).validate(output)
    items, seen = [], set()
    for work in _content_works(output):
        title, title_refs = work["title"], work["title_support_ids"]
        # Providers can reject JSON Schema's uniqueItems keyword. Enforce it
        # here, before alias restoration or projection can deduplicate evidence.
        require(len(title_refs) == len(set(title_refs)), "duplicate_title_sources")
        if title is None:
            require(not title_refs, "unscoped_title_sources_must_be_empty")
        else:
            require(title.strip(), "empty_title")
            require(bool(title_refs), "named_title_sources_required")
        for dimension in DIMENSIONS:
            for content in work[dimension]:
                support_refs = content["support_record_ids"]
                require(len(support_refs) == len(set(support_refs)), "duplicate_summary_sources")
                require(content["summary"].strip(), "empty_summary")
                require(
                    record_dimensions[content["primary_record_id"]] == dimension,
                    "summary_dimension",
                )
                refs = list(
                    dict.fromkeys(
                        [
                            content["primary_record_id"],
                            *content["support_record_ids"],
                            *title_refs,
                        ]
                    )
                )
                text = (title + "：" if title is not None else "") + content["summary"]
                identity = (dimension, text, frozenset(refs))
                require(partition_union or identity not in seen, "duplicate_work_summary")
                seen.add(identity)
                items.append(
                    {
                        "dimension": dimension,
                        "text": text,
                        "support_record_ids": refs,
                    }
                )
    return {"store_revision": output["store_revision"], "items": items}


def validate_scope(payload, record_dimensions, record_texts):
    _source_texts(record_dimensions, record_texts)
    if "entries" in payload:
        require(not any(k.startswith("candidate_") for k in payload), "summary_input_shape")
        expected = {item["id"]: item["dimension"] for item in payload["entries"]}
        require(len(expected) == len(payload["entries"]), "summary_input_duplicate_id")
        require(record_dimensions == expected, "summary_input_dimensions")
        require(
            record_texts == {item["id"]: item["memory"] for item in payload["entries"]},
            "summary_input_texts",
        )
    else:
        require(
            isinstance(payload.get("candidate_works"), list)
            and not any(k.startswith("candidate_") and k != "candidate_works" for k in payload),
            "summary_input_shape",
        )
        document = {
            "store_revision": payload["store_revision"],
            "works": payload["candidate_works"],
        }
        _checked(
            document,
            payload["store_revision"],
            record_dimensions,
            record_texts,
            partition_union=True,
        )
        require(
            set(record_dimensions) == references(document),
            "summary_input_support_scope",
        )


def validate(output, revision, record_dimensions, record_texts):
    _checked(output, revision, record_dimensions, record_texts)


def project(output, revision, record_dimensions, record_texts):
    return _checked(output, revision, record_dimensions, record_texts)


def project_for_publication(output, revision, record_dimensions, record_texts):
    items = project(output, revision, record_dimensions, record_texts)
    return {**items, "items": with_task_titles(items["items"], output["works"])}


def combine(documents, revision, record_dimensions, record_texts):
    output = {"store_revision": str(revision), "works": []}
    for document in documents:
        validate(document, revision, record_dimensions, record_texts)
        output["works"].extend(deepcopy(_content_works(document)))
    _checked(output, revision, record_dimensions, record_texts, partition_union=True)
    return output


def policy():
    return {
        "contract": CONTRACT,
        "projection": PROJECTION,
        "classification": CLASSIFICATION,
        "schema": schema("policy", {"record": DIMENSIONS[0]}),
        "title_evidence": "nonempty-source-ids-semantic-support-not-literal-substring",
        "grouping": "parent-work-with-source-backed-dimension-lists-without-item-quota",
    }
