"""User-level literature repository and its project-scoped projections."""

from __future__ import annotations

import builtins
import json
import math
import sqlite3
import time
import uuid
from contextlib import closing, contextmanager
from dataclasses import asdict, dataclass, fields, replace
from enum import Enum
from functools import partial
from hashlib import sha256
from pathlib import Path
from typing import Any, Iterator

from service.literature.domain.model import (
    COLLECTION_CYCLE,
    COLLECTION_NAME_REQUIRED,
    COLLECTION_NOT_FOUND,
    COLLECTION_PARENT_INVALID,
    IMPORT_COLLECTION_UNAVAILABLE,
    LIBRARY_INVALID,
    LIBRARY_UNAVAILABLE,
    LITERATURE_VERSION_CONFLICT,
    NOTE_BODY_REQUIRED,
    NOTE_NOT_FOUND,
    NOTE_VERSION_CONFLICT,
    TAXONOMY_CONFLICT,
    TAXONOMY_ITEM_UNAVAILABLE,
    TAXONOMY_NOT_FOUND,
    TAXONOMY_REVISION_CONFLICT,
    LiteratureError,
)
from service.literature.schema import (
    BINARY_MEDIA_TYPE,
    PDF_MEDIA_TYPE,
    AttachmentFile,
    AttachmentRole,
    DeletedAttachment,
    FulltextStatus,
    LiteratureAttachment,
    LiteratureCollection,
    LiteratureItem,
    LiteratureNote,
    LiteratureView,
    PublicationType,
)
from service.paths import SERVICE_LITERATURE_DATABASE
from service.persistence.notifications import NotificationConnection, NotificationRule
from service.persistence.project import (
    DatabaseBindingError,
    database_files,
    open_database,
    reader,
    rebuild_table,
    reject_schema_residue,
    schema_transaction,
    sql_tokens,
    table_clauses,
)
from service.platform.notifications import ChangeHub, ChangeTopic

LITERATURE_DB = SERVICE_LITERATURE_DATABASE
NOTIFICATION_TABLES = ("literature_items", "literature_attachments", "literature_notes")
MEMBERSHIP_SUBJECT = "membership:"
MATCH_IDENTITY_SUBJECT = "match-identity"
MATCH_IDENTITY_COLUMNS = ("doi", "title", "year")
# One row = a file exclusive to one paper: path is always a copy inside the managed directory, revision is this byte set's
# content revision (the full-text index cache key). No asset_id / project_id — attachments do not point at files
# in a project, so deleting a paper always deletes the file and there is no "file still referenced elsewhere" state.
ATTACHMENT_COLUMNS = "(id TEXT PRIMARY KEY,literature_id TEXT NOT NULL REFERENCES literature_items(id) ON DELETE CASCADE,name TEXT NOT NULL,path TEXT NOT NULL,revision TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL DEFAULT 'file',role TEXT NOT NULL,media_type TEXT NOT NULL,created_at REAL NOT NULL)"
ATTACHMENT_DDL = f"CREATE TABLE IF NOT EXISTS literature_attachments{ATTACHMENT_COLUMNS};"
PRIMARY_ATTACHMENT_INDEX = "literature_primary_attachment"
LEGACY_COLLECTION_INDEXES = {
    "literature_global_collection_names": "CREATE UNIQUE INDEX literature_global_collection_names ON literature_collections(name COLLATE NOCASE) WHERE project_id IS NULL",
    "literature_project_collection_names": "CREATE UNIQUE INDEX literature_project_collection_names ON literature_collections(project_id,name COLLATE NOCASE) WHERE project_id IS NOT NULL",
}
LEGACY_TABLE_DECLARATIONS = {
    "literature_collections": (
        "CREATE TABLE literature_collections(id TEXT PRIMARY KEY,"
        "name TEXT NOT NULL COLLATE NOCASE UNIQUE,"
        "parent_id TEXT REFERENCES literature_collections(id) ON DELETE RESTRICT,"
        "created_at REAL NOT NULL,project_id TEXT)",
    ),
}
DDL = (
    "CREATE TABLE IF NOT EXISTS literature_items(id TEXT PRIMARY KEY,citation_key TEXT NOT NULL DEFAULT '',item_type TEXT NOT NULL,bib_type TEXT NOT NULL,title TEXT NOT NULL,subtitle TEXT NOT NULL DEFAULT '',authors TEXT NOT NULL DEFAULT '',publication TEXT NOT NULL DEFAULT '',year INTEGER,published_date TEXT NOT NULL DEFAULT '',abstract TEXT NOT NULL DEFAULT '',doi TEXT NOT NULL DEFAULT '',arxiv TEXT NOT NULL DEFAULT '',isbn TEXT NOT NULL DEFAULT '',url TEXT NOT NULL DEFAULT '',volume TEXT NOT NULL DEFAULT '',number TEXT NOT NULL DEFAULT '',pages TEXT NOT NULL DEFAULT '',publisher TEXT NOT NULL DEFAULT '',address TEXT NOT NULL DEFAULT '',fulltext TEXT NOT NULL DEFAULT 'none',created_at REAL NOT NULL,updated_at REAL NOT NULL,version INTEGER NOT NULL DEFAULT 1)",
    "CREATE TABLE IF NOT EXISTS literature_collections(id TEXT PRIMARY KEY,name TEXT NOT NULL COLLATE NOCASE,project_id TEXT,parent_id TEXT REFERENCES literature_collections(id) ON DELETE RESTRICT,created_at REAL NOT NULL)",
    "CREATE UNIQUE INDEX IF NOT EXISTS literature_collection_sibling_names ON literature_collections(COALESCE(project_id,''),COALESCE(parent_id,''),name COLLATE NOCASE)",
    "CREATE TABLE IF NOT EXISTS literature_collection_items(collection_id TEXT REFERENCES literature_collections(id) ON DELETE CASCADE,literature_id TEXT REFERENCES literature_items(id) ON DELETE CASCADE,PRIMARY KEY(collection_id,literature_id))",
    "CREATE TABLE IF NOT EXISTS literature_tags(id TEXT PRIMARY KEY,name TEXT NOT NULL COLLATE NOCASE UNIQUE,color TEXT NOT NULL DEFAULT '',created_at REAL NOT NULL)",
    "CREATE TABLE IF NOT EXISTS literature_item_tags(literature_id TEXT REFERENCES literature_items(id) ON DELETE CASCADE,tag_id TEXT REFERENCES literature_tags(id) ON DELETE CASCADE,PRIMARY KEY(literature_id,tag_id))",
    "CREATE TABLE IF NOT EXISTS literature_projects(project_id TEXT,literature_id TEXT REFERENCES literature_items(id) ON DELETE CASCADE,created_at REAL NOT NULL,PRIMARY KEY(project_id,literature_id))",
    "CREATE TABLE IF NOT EXISTS literature_notes(id TEXT,literature_id TEXT REFERENCES literature_items(id) ON DELETE CASCADE,text TEXT NOT NULL,created_at REAL NOT NULL,title TEXT NOT NULL DEFAULT '',updated_at REAL NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 1,position INTEGER NOT NULL DEFAULT 0,provenance TEXT,PRIMARY KEY(literature_id,id))",
    ATTACHMENT_DDL,
    "CREATE TABLE IF NOT EXISTS literature_version_previews("
    "owner_id TEXT NOT NULL,"
    "source_id TEXT NOT NULL REFERENCES literature_attachments(id) ON DELETE CASCADE,"
    "target_id TEXT NOT NULL REFERENCES literature_attachments(id) ON DELETE CASCADE,"
    "language TEXT NOT NULL,source_revision TEXT NOT NULL,target_revision TEXT NOT NULL,"
    "payload TEXT NOT NULL,"
    "PRIMARY KEY(owner_id,source_id,target_id,language,source_revision,target_revision))",
)

ITEMS_KEY = "items"
COLLECTIONS_KEY = "collections"
JSON_INDENT = 2
PRIMARY_ATTACHMENT_SUFFIX = ":primary"
DEFAULT_ATTACHMENT_NAME = "附件"
PDF_ATTACHMENT_KIND = "pdf"
DEFAULT_NOTE_TITLE_PREFIX = "笔记"
NOTE_MIGRATION_COLUMNS = {
    "title": "TEXT NOT NULL DEFAULT ''",
    "updated_at": "REAL NOT NULL DEFAULT 0",
    "version": "INTEGER NOT NULL DEFAULT 1",
    "position": "INTEGER NOT NULL DEFAULT 0",
    "provenance": "TEXT",
}

SORT_ASCENDING = "ASC"
SORT_DESCENDING = "DESC"
#: Raw list order: newest first, ties broken by id. Attachment sorting reuses it as the secondary key,
#: so after "groups with attachments first" the within-group order still matches the unsorted list the user saw.
DEFAULT_SORT_KEY = "created_at"
DEFAULT_SORT_COLUMN = "i.created_at"
DEFAULT_SORT_DIRECTION = SORT_DESCENDING
#: Stable tiebreaker shared by all sort orders so equal rows do not drift with the query plan.
ROW_TIEBREAK = f"i.id {SORT_ASCENDING}"
#: Length of the "recent" window, shared by lists, counts and tag facets.
RECENT_WINDOW_SECONDS = 7 * 86400
#: Maximum ids per IN query. SQLite's bound-parameter limit varies by build (999 in older versions),
#: so chunking keeps later page_size increases from hitting the limit.
BATCH_QUERY_CHUNK = 200
TAXONOMY_COLLECTION = "collection"
TAXONOMY_TAG = "tag"
TAXONOMY_ADD = "add"
TAXONOMY_REMOVE = "remove"
#: Facet dimension → (aggregate expression, value sort direction on equal counts). Adding a dimension is adding one data row.
#: Counts always descend: dimensions truncate to FACET_ENTRIES_LIMIT, so the largest shares must survive.
FACET_DIMENSIONS: dict[str, tuple[str, str]] = {
    "years": ("i.year", SORT_DESCENDING),
    "item_types": ("i.item_type", SORT_ASCENDING),
    "publications": ("NULLIF(i.publication,'')", SORT_ASCENDING),
}
TAXONOMY_TABLES = {
    TAXONOMY_COLLECTION: ("literature_collections", "literature_collection_items", "collection_id"),
    TAXONOMY_TAG: ("literature_tags", "literature_item_tags", "tag_id"),
}
#: Sort key for the paperclip column.
ATTACHMENT_SORT_KEY = "attachment"
ATTACHMENT_PRESENT = 0
ATTACHMENT_ABSENT = 1
ATTACHMENT_SORT_COLUMN = (
    "CASE WHEN EXISTS (SELECT 1 FROM literature_attachments a WHERE a.literature_id=i.id)"
    f" THEN {ATTACHMENT_PRESENT} ELSE {ATTACHMENT_ABSENT} END"
)
#: Sortable column → SQL expression. Unsortable keys fall back to the raw order, matching existing behavior.
SORT_COLUMNS = {
    "title": "i.title",
    "citation_key": "i.citation_key",
    "item_type": "i.item_type",
    "bib_type": "i.bib_type",
    "subtitle": "i.subtitle",
    "creator": "i.authors",
    "publication": "i.publication",
    "year": "i.year",
    "published_date": "i.published_date",
    "doi": "i.doi",
    "arxiv": "i.arxiv",
    "isbn": "i.isbn",
    "url": "i.url",
    "volume": "i.volume",
    "number": "i.number",
    "pages": "i.pages",
    "publisher": "i.publisher",
    "address": "i.address",
    "created_at": "i.created_at",
    "updated_at": "i.updated_at",
}


def _sort_direction(order: str) -> str:
    """把 API 的 order 参数翻译成 SQL 方向。"""

    return SORT_ASCENDING if order == "asc" else SORT_DESCENDING


def _order_by(sort: str, order: str) -> str:
    """构造列表 ORDER BY 子句。

    附件排序只有「有 / 没有」两个值，因此次级键必须是原始序而不是全局 id 兜底，
    否则组内顺序会被 id 重排、和用户在默认列表里看到的不一致。
    """

    direction = _sort_direction(order)
    if sort == ATTACHMENT_SORT_KEY:
        return (
            f"{ATTACHMENT_SORT_COLUMN} {direction},"
            f"{DEFAULT_SORT_COLUMN} {DEFAULT_SORT_DIRECTION},{ROW_TIEBREAK}"
        )
    column = SORT_COLUMNS.get(sort, DEFAULT_SORT_COLUMN)
    return f"{column} {direction},{ROW_TIEBREAK}"


def _json_value(value: Any) -> Any:
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, tuple):
        return [_json_value(item) for item in value]
    if hasattr(value, "__dataclass_fields__"):
        return {key: _json_value(item) for key, item in asdict(value).items()}
    return value


def _records(raw: object, model: type, identity: str) -> tuple[dict[str, Any], ...]:
    if not isinstance(raw, list) or any(not isinstance(entry, dict) for entry in raw):
        raise LiteratureError(LIBRARY_INVALID)
    supported = {field.name for field in fields(model)}
    identities: set[str] = set()
    result: list[dict[str, Any]] = []
    for entry in raw:
        key = entry.get(identity)
        if not isinstance(key, str) or not key or key in identities or set(entry) - supported:
            raise LiteratureError(LIBRARY_INVALID)
        identities.add(key)
        result.append(entry)
    return tuple(result)


def _finite(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise LiteratureError(LIBRARY_INVALID)
    return float(value)


def _note(payload: dict[str, Any]) -> LiteratureNote:
    return LiteratureNote(
        id=str(payload["id"]),
        text=str(payload.get("text", "")),
        created_at=_finite(payload.get("created_at", 0)),
        title=str(payload.get("title", "")),
        updated_at=_finite(payload.get("updated_at", payload.get("created_at", 0))),
        version=int(payload.get("version", 1)),
        position=int(payload.get("position", 0)),
        provenance=payload.get("provenance"),
    )


def _item_from_payload(payload: dict[str, Any]) -> LiteratureItem:
    year = payload.get("year")
    if year is not None and (not isinstance(year, int) or isinstance(year, bool)):
        raise LiteratureError(LIBRARY_INVALID)
    values = dict(payload)
    values["fulltext"] = FulltextStatus(str(values.get("fulltext", FulltextStatus.NONE.value)))
    values["pubtype"] = PublicationType(str(values.get("pubtype", PublicationType.MISC.value)))
    values["year"] = year
    values["has_pdf"] = bool(values.get("has_pdf", False))
    for key in ("tags", "collections"):
        raw = values.get(key, ())
        if not isinstance(raw, (list, tuple)) or any(not isinstance(item, str) for item in raw):
            raise LiteratureError(LIBRARY_INVALID)
        values[key] = tuple(raw)
    values["notes"] = tuple(
        _note(entry) for entry in _records(values.get("notes", []), LiteratureNote, "id")
    )
    for key in ("added_at", "updated_at"):
        values[key] = _finite(values.get(key, 0))
    try:
        return LiteratureItem(**values)
    except (KeyError, TypeError, ValueError) as error:
        raise LiteratureError(LIBRARY_INVALID) from error


def _collection_names(item: LiteratureItem) -> tuple[str, ...]:
    """Reconcile the legacy primary collection with the global multi-value relation."""

    stored_primary = item.collections[0] if item.collections else ""
    if item.collection != stored_primary:
        return (item.collection,) if item.collection else ()
    return tuple(dict.fromkeys(item.collections))


def _collection_scope(project_id: str) -> str | None:
    """Map the public empty global scope to its persisted NULL identity."""

    return project_id or None


def _recent_window(sql: str, args: builtins.list[Any]) -> str:
    """把「最近」窗口追加到 `_selection` 的产物上, 并按引用补一个绑定参数。

    必须由调用方在 `_selection` 返回之后再追加: 那段 sql 以 `FROM` 开头, 外层还要
    接 `SELECT` 前缀、`ORDER BY` 与分页, 把窗口条件提前塞进去就会拼出非法 SQL。
    """

    sql += " AND i.created_at >= ?" if " WHERE " in sql else " WHERE i.created_at >= ?"
    args.append(time.time() - RECENT_WINDOW_SECONDS)
    return sql


def chunk_ids(values: tuple[str, ...], size: int = BATCH_QUERY_CHUNK) -> Iterator[tuple[str, ...]]:
    """把 id 序列切成不超过绑定参数上限的块。"""

    for start in range(0, len(values), size):
        yield values[start : start + size]


@dataclass(frozen=True)
class PageProjection:
    """一页文献的关联维度读模型: 每个维度整页查一次, 而不是每行查一次。

    列表投影过去对每行分别重取 tags / collections / attachments / projects / 项目内分类,
    每次还各开一个连接 —— 而 `connect()` 每次都重跑整套 schema 引导 (WAL PRAGMA、
    `executescript(DDL)`、笔记迁移检查、索引 DROP/CREATE), 50 行就是约 350 次引导, 其中
    还夹着写事务; Windows 的文件锁与实时扫描把单次成本再放大一个量级, 于是列表要秒级。
    这里把「一页」固定成取数单位: 新增一个维度就加一个字段与一条批量查询, 不回到逐行取数。
    """

    #: Library-wide tags indexed by name (facet rows kept as-is, counts matching `tags()`).
    tags: dict[str, dict[str, Any]]
    #: Library-wide categories indexed by name (counts matching `collections()`).
    collections: dict[str, dict[str, Any]]
    #: Per-row attachments, ordered like single `attachments()` (primary first).
    attachments: dict[str, builtins.list[dict[str, Any]]]
    #: Per-row linked project ids, ascending.
    projects: dict[str, tuple[str, ...]]
    #: Per-row categories within the requested project scope.
    project_collections: dict[str, tuple[dict[str, Any], ...]]
    #: Per-row category names in the library-wide scope (project_id IS NULL).
    global_collections: dict[str, tuple[str, ...]]


def encode(view: LiteratureView) -> str:
    payload = {
        ITEMS_KEY: [_json_value(item) for item in view.items],
        COLLECTIONS_KEY: [_json_value(item) for item in view.collections],
    }
    try:
        result = json.dumps(payload, ensure_ascii=False, indent=JSON_INDENT, allow_nan=False)
        decode(result)
        return result
    except (TypeError, ValueError) as error:
        raise LiteratureError(LIBRARY_INVALID) from error


def decode(source: str) -> LiteratureView:
    try:
        raw = json.loads(source)
        if not isinstance(raw, dict) or set(raw) - {ITEMS_KEY, COLLECTIONS_KEY}:
            raise LiteratureError(LIBRARY_INVALID)
        items = tuple(
            _item_from_payload(entry)
            for entry in _records(raw.get(ITEMS_KEY, []), LiteratureItem, "id")
        )
        collections = tuple(
            LiteratureCollection(**entry)
            for entry in _records(raw.get(COLLECTIONS_KEY, []), LiteratureCollection, "name")
        )
        return LiteratureView(items=items, collections=collections)
    except (KeyError, TypeError, ValueError, json.JSONDecodeError) as error:
        raise LiteratureError(LIBRARY_INVALID) from error


@dataclass(frozen=True)
class LiteratureSchema:
    create_tables: tuple[str, ...]
    add_note_columns: tuple[str, ...]
    create_indexes: tuple[str, ...]
    remove_indexes: tuple[str, ...]
    repair_tables: tuple[str, ...] = ()

    @property
    def needs_write(self) -> bool:
        return bool(
            self.create_tables
            or self.add_note_columns
            or self.create_indexes
            or self.remove_indexes
            or self.repair_tables
        )


def _create_indexes(connection: sqlite3.Connection) -> None:
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS literature_collection_sibling_names "
        "ON literature_collections(COALESCE(project_id,''),COALESCE(parent_id,''),"
        "name COLLATE NOCASE)"
    )
    connection.execute(
        f"CREATE UNIQUE INDEX IF NOT EXISTS {PRIMARY_ATTACHMENT_INDEX} "
        "ON literature_attachments(literature_id) WHERE role='primary'"
    )


def inspect_schema(database: Path | str = LITERATURE_DB) -> LiteratureSchema:
    """Read one WAL snapshot; callers still own directory qualification.

    Missing files are inspected without creating paths. SQLite mode=ro may touch
    SHM; this neither grants maintenance nor validates all persisted row values.
    PDF ownership cutover must finish before ordinary literature initialization.
    """
    return _inspect_path(Path(database), stable_sidecars=True)


def _inspect_path(
    database: Path, *, stable_sidecars: bool, retry_creation: bool = True
) -> LiteratureSchema:
    present = True
    try:
        with database_files(database, stable_sidecars=stable_sidecars) as present:
            if not present:
                with closing(sqlite3.connect(":memory:")) as connection:
                    connection.row_factory = sqlite3.Row
                    return classify_schema(connection)
            with reader(database) as connection:
                connection.execute("BEGIN")
                return classify_schema(connection)
    except DatabaseBindingError:
        if present or stable_sidecars or not retry_creation:
            raise
        # Another runtime initializer may publish a formerly absent database.
        # Re-read its actual schema and binding once; never accept the empty
        # in-memory classification as evidence about that newly published file.
        return _inspect_path(database, stable_sidecars=False, retry_creation=False)


def classify_schema(connection: sqlite3.Connection) -> LiteratureSchema:
    """Classify an owner snapshot on a caller-owned Row connection; do not mutate it."""
    _require_final_schema(connection)
    _require_known_legacy_indexes(connection)
    objects = {
        row["name"]: row
        for row in connection.execute("SELECT name,type,tbl_name,sql FROM sqlite_master")
    }
    missing_tables, missing_indexes, missing_notes, repair_tables = [], [], [], []
    with closing(sqlite3.connect(":memory:")) as reference:
        for statement in DDL:
            reference.execute(statement)
        _create_indexes(reference)
        tables = reference.execute(
            "SELECT name,sql FROM sqlite_master WHERE type='table'"
        ).fetchall()
        reject_schema_residue(connection, (name for name, _ in tables))
        for name, definition in tables:
            if name not in objects:
                missing_tables.append(name)
                continue
            current = objects[name]
            if current["type"] != "table":
                raise LiteratureError(LIBRARY_INVALID)
            columns = connection.execute(f"PRAGMA table_xinfo({name})").fetchall()
            if any(row["hidden"] for row in columns):
                raise LiteratureError(LIBRARY_INVALID)
            expected = table_clauses(definition, name)
            if name == "literature_notes":
                names = {row["name"] for row in columns}
                missing_notes = [column for column in NOTE_MIGRATION_COLUMNS if column not in names]
                expected = tuple(clause for clause in expected if clause[0] not in missing_notes)
            try:
                actual = table_clauses(current["sql"], name)
            except ValueError as error:
                raise LiteratureError(LIBRARY_INVALID) from error
            expected_columns = [
                row[1]
                for row in reference.execute(f"PRAGMA table_xinfo({name})")
                if not (name == "literature_notes" and row[1] in missing_notes)
            ]
            matching = len(actual) == len(expected) and set(actual) == set(expected)
            legacy = any(
                len(actual) == len(clauses) and set(actual) == set(clauses)
                for clauses in (
                    table_clauses(declaration, name)
                    for declaration in LEGACY_TABLE_DECLARATIONS.get(name, ())
                )
            )
            if not matching and not legacy:
                raise LiteratureError(LIBRARY_INVALID)
            if legacy or (
                name != "literature_notes" and [row["name"] for row in columns] != expected_columns
            ):
                repair_tables.append(name)
        for name, table, definition in reference.execute(
            "SELECT name,tbl_name,sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL"
        ):
            if name not in objects:
                missing_indexes.append(name)
            elif (
                objects[name]["type"] != "index"
                or objects[name]["tbl_name"] != table
                or sql_tokens(objects[name]["sql"] or "") != sql_tokens(definition)
            ):
                raise LiteratureError(LIBRARY_INVALID)
    return LiteratureSchema(
        tuple(missing_tables),
        tuple(missing_notes),
        tuple(missing_indexes),
        tuple(name for name in LEGACY_COLLECTION_INDEXES if name in objects),
        tuple(repair_tables),
    )


def initialize_schema(connection: sqlite3.Connection) -> None:
    """Apply actual owner migrations in the caller's schema transaction.

    Legacy PDF ownership cutovers span other stores and must already be done;
    this entry point never grants permission to migrate those external files.
    """
    schema = classify_schema(connection)
    if schema.needs_write:
        for statement in DDL:
            connection.execute(statement)
        _migrate_notes(connection)
        _repair_tables(connection, schema.repair_tables)
        for name in schema.remove_indexes:
            connection.execute(f"DROP INDEX {name}")
        _create_indexes(connection)
    if classify_schema(connection).needs_write:
        raise LiteratureError(LIBRARY_INVALID)


def _create_repaired_table(
    connection: sqlite3.Connection, name: str, *, original: str, definition: str
) -> None:
    connection.execute(definition.replace(f"CREATE TABLE {original}", f"CREATE TABLE {name}", 1))


def _repair_tables(connection: sqlite3.Connection, tables: tuple[str, ...]) -> None:
    if not tables:
        return
    with closing(sqlite3.connect(":memory:")) as reference:
        for statement in DDL:
            reference.execute(statement)
        for table in tables:
            definition = reference.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)
            ).fetchone()[0]
            rebuild_table(
                connection,
                table,
                partial(_create_repaired_table, original=table, definition=definition),
            )


@contextmanager
def read(database: Path | str = LITERATURE_DB) -> Iterator[sqlite3.Connection]:
    with database_files(Path(database), stable_sidecars=False) as present:
        if not present:
            raise LiteratureError(LIBRARY_UNAVAILABLE)
        with reader(database) as connection:
            connection.execute("BEGIN")
            if classify_schema(connection).needs_write:
                raise LiteratureError(LIBRARY_INVALID)
            yield connection


def connect(
    database: Path | str = LITERATURE_DB, changes: ChangeHub | None = None
) -> sqlite3.Connection:
    target = Path(database)
    # Other admitted SQLite connections may retire and recreate WAL/SHM while
    # our read connection closes. Public startup/update inspection stays strict.
    _inspect_path(target, stable_sidecars=False)
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = open_database(target, timeout=5, factory=NotificationConnection)
    try:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("PRAGMA foreign_keys=ON")
        if classify_schema(conn).needs_write:
            with schema_transaction(conn):
                initialize_schema(conn)
        if changes is not None:
            conn.observe(
                changes.publish,
                (
                    *(
                        NotificationRule(table, operation, ChangeTopic.LITERATURE)
                        for table in NOTIFICATION_TABLES
                        for operation in ("INSERT", "UPDATE", "DELETE")
                    ),
                    *(
                        NotificationRule(
                            "literature_projects",
                            operation,
                            ChangeTopic.LITERATURE,
                            subject=f"'{MEMBERSHIP_SUBJECT}' || {row}.project_id",
                            predicate=f"{row}.project_id IS NOT NULL",
                        )
                        for operation, row in (("INSERT", "NEW"), ("DELETE", "OLD"))
                    ),
                    *(
                        NotificationRule(
                            "literature_items",
                            operation,
                            ChangeTopic.LITERATURE,
                            subject=f"'{MEMBERSHIP_SUBJECT}'",
                        )
                        for operation in ("INSERT", "DELETE")
                    ),
                    NotificationRule(
                        "literature_items",
                        "UPDATE",
                        ChangeTopic.LITERATURE,
                        subject=f"'{MATCH_IDENTITY_SUBJECT}'",
                        predicate=" OR ".join(
                            f"NEW.{column} IS NOT OLD.{column}" for column in MATCH_IDENTITY_COLUMNS
                        ),
                    ),
                ),
            )
    except BaseException:
        conn.close()
        raise
    return conn


def _require_known_legacy_indexes(conn: sqlite3.Connection) -> None:
    """Only historical owner definitions authorize removal of these names."""
    for name, declaration in LEGACY_COLLECTION_INDEXES.items():
        row = conn.execute(
            "SELECT type,tbl_name,sql FROM sqlite_master WHERE name=?", (name,)
        ).fetchone()
        if row is not None and (
            row[0] != "index"
            or row[1] != "literature_collections"
            or row[2] is None
            or sql_tokens(row[2]) != sql_tokens(declaration)
        ):
            raise LiteratureError(LIBRARY_INVALID)


def _migrate_notes(conn: sqlite3.Connection) -> None:
    """Add structured note fields without rebuilding or discarding user notes."""

    columns = {row[1] for row in conn.execute("PRAGMA table_info(literature_notes)")}
    added: set[str] = set()
    for column, declaration in NOTE_MIGRATION_COLUMNS.items():
        if column in columns:
            continue
        conn.execute(f"ALTER TABLE literature_notes ADD COLUMN {column} {declaration}")
        added.add(column)
    if not added:
        return
    rows = conn.execute(
        "SELECT rowid,literature_id,created_at FROM literature_notes "
        "ORDER BY literature_id,created_at,rowid"
    ).fetchall()
    positions: dict[str, int] = {}
    for row in rows:
        literature_id = str(row["literature_id"])
        position = positions.get(literature_id, 0) + 1
        positions[literature_id] = position
        assignments: list[str] = []
        values: list[Any] = []
        if "title" in added:
            assignments.append("title=?")
            values.append(f"{DEFAULT_NOTE_TITLE_PREFIX} {position}")
        if "updated_at" in added:
            assignments.append("updated_at=?")
            values.append(float(row["created_at"]))
        if "version" in added:
            assignments.append("version=1")
        if "position" in added:
            assignments.append("position=?")
            values.append(position)
        if not assignments:
            continue
        values.append(int(row["rowid"]))
        conn.execute(
            f"UPDATE literature_notes SET {','.join(assignments)} WHERE rowid=?",
            values,
        )


def _require_final_schema(conn: sqlite3.Connection) -> None:
    """Reject an uncut database; ordinary repository access never destroys user data."""

    item_columns = {row[1] for row in conn.execute("PRAGMA table_info(literature_items)")}
    attachment_columns = {
        row[1] for row in conn.execute("PRAGMA table_info(literature_attachments)")
    }
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if (
        {"pdf_path", "pdf_asset_id"} & item_columns
        or {"literature_marks", "literature_reading_records"} & tables
        or (attachment_columns and {"role", "media_type", "revision"} - attachment_columns)
    ):
        raise LiteratureError(LIBRARY_INVALID)


@dataclass(frozen=True)
class VersionPreviewKey:
    owner_id: str
    source_id: str
    target_id: str
    language: str
    source_revision: str
    target_revision: str


class LiteratureRepository:
    def __init__(self, database: Path | str = LITERATURE_DB, *, changes: ChangeHub | None = None):
        self.database = Path(database)
        self.changes = changes

    def version_preview(self, key: VersionPreviewKey) -> dict[str, Any] | None:
        with read(self.database) as connection:
            return self._read_version_preview(connection, key)

    @staticmethod
    def _read_version_preview(
        connection: sqlite3.Connection, key: VersionPreviewKey
    ) -> dict[str, Any] | None:
        row = connection.execute(
            "SELECT payload FROM literature_version_previews "
            "WHERE owner_id=:owner_id AND source_id=:source_id AND target_id=:target_id "
            "AND language=:language AND source_revision=:source_revision "
            "AND target_revision=:target_revision",
            asdict(key),
        ).fetchone()
        return json.loads(row["payload"]) if row is not None else None

    def save_version_preview(
        self, key: VersionPreviewKey, preview: dict[str, Any], *, regenerate: bool = False
    ) -> dict[str, Any]:
        with closing(connect(self.database, self.changes)) as connection, connection:
            cursor = connection.execute(
                "INSERT INTO literature_version_previews "
                "(owner_id,source_id,target_id,language,source_revision,target_revision,payload) "
                "VALUES (:owner_id,:source_id,:target_id,:language,:source_revision,:target_revision,:payload) "
                "ON CONFLICT (owner_id,source_id,target_id,language,source_revision,target_revision) "
                "DO UPDATE SET payload=excluded.payload WHERE :regenerate",
                {
                    **asdict(key),
                    "payload": json.dumps(preview, ensure_ascii=False),
                    "regenerate": regenerate,
                },
            )
            if cursor.rowcount:
                return preview
            saved = self._read_version_preview(connection, key)
            if saved is None:
                raise LiteratureError(LITERATURE_VERSION_CONFLICT)
            return saved

    def taxonomy_list(
        self, kind: str, project_id: str, limit: int, offset: int
    ) -> builtins.list[dict[str, Any]]:
        table, memberships, foreign_key = TAXONOMY_TABLES[kind]
        condition = "WHERE t.project_id=?" if kind == TAXONOMY_COLLECTION else ""
        parameters = (project_id, limit, offset) if condition else (limit, offset)
        with closing(connect(self.database, self.changes)) as connection:
            return [
                dict(row)
                for row in connection.execute(
                    f"SELECT t.*,count(x.literature_id) count FROM {table} t "
                    f"LEFT JOIN {memberships} x ON x.{foreign_key}=t.id {condition} "
                    "GROUP BY t.id ORDER BY t.name COLLATE NOCASE,t.id LIMIT ? OFFSET ?",
                    parameters,
                )
            ]

    def taxonomy_create(
        self, kind: str, project_id: str, name: str, parent_id: str | None = None
    ) -> tuple[dict[str, Any], bool]:
        table, _, _ = TAXONOMY_TABLES[kind]
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            if kind == TAXONOMY_COLLECTION:
                if parent_id is not None:
                    self._taxonomy_row(connection, kind, parent_id, project_id)
                existing = connection.execute(
                    f"SELECT * FROM {table} WHERE project_id=? AND parent_id IS ? AND name=?",
                    (project_id, parent_id, name),
                ).fetchone()
            else:
                existing = connection.execute(
                    f"SELECT * FROM {table} WHERE name=?", (name,)
                ).fetchone()
            if existing is not None:
                return dict(existing), True
            identifier = str(uuid.uuid4())
            if kind == TAXONOMY_COLLECTION:
                connection.execute(
                    f"INSERT INTO {table}(id,name,project_id,parent_id,created_at) VALUES(?,?,?,?,?)",
                    (identifier, name, project_id, parent_id, time.time()),
                )
            else:
                connection.execute(
                    f"INSERT INTO {table}(id,name,color,created_at) VALUES(?,?,?,?)",
                    (identifier, name, "", time.time()),
                )
            return dict(self._taxonomy_row(connection, kind, identifier, project_id)), False

    @staticmethod
    def _taxonomy_row(
        connection: sqlite3.Connection, kind: str, identifier: str, project_id: str
    ) -> sqlite3.Row:
        table, _, _ = TAXONOMY_TABLES[kind]
        condition = " AND project_id=?" if kind == TAXONOMY_COLLECTION else ""
        parameters = (identifier, project_id) if condition else (identifier,)
        row = connection.execute(
            f"SELECT * FROM {table} WHERE id=?{condition}", parameters
        ).fetchone()
        if row is None:
            raise LiteratureError(TAXONOMY_NOT_FOUND)
        return row

    def taxonomy_update(
        self, kind: str, project_id: str, identifier: str, changes: dict[str, Any]
    ) -> dict[str, Any]:
        table, _, _ = TAXONOMY_TABLES[kind]
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            row = self._taxonomy_row(connection, kind, identifier, project_id)
            name = changes.get("name", row["name"])
            try:
                if kind == TAXONOMY_COLLECTION:
                    parent_id = changes.get("parent_id", row["parent_id"])
                    if parent_id is not None:
                        self._taxonomy_row(connection, kind, parent_id, project_id)
                        cycle = connection.execute(
                            "WITH RECURSIVE subtree(id) AS (SELECT id FROM literature_collections WHERE id=? UNION SELECT child.id FROM literature_collections child JOIN subtree ON child.parent_id=subtree.id) SELECT id FROM subtree WHERE id=?",
                            (identifier, parent_id),
                        ).fetchone()
                        if cycle is not None:
                            raise LiteratureError(COLLECTION_CYCLE)
                    connection.execute(
                        f"UPDATE {table} SET name=?,parent_id=? WHERE id=?",
                        (name, parent_id, identifier),
                    )
                else:
                    connection.execute(f"UPDATE {table} SET name=? WHERE id=?", (name, identifier))
            except sqlite3.IntegrityError as error:
                raise LiteratureError(TAXONOMY_CONFLICT) from error
            return dict(self._taxonomy_row(connection, kind, identifier, project_id))

    def taxonomy_delete(
        self, kind: str, project_id: str, identifier: str, expected_revision: str | None
    ) -> dict[str, Any]:
        table, memberships, foreign_key = TAXONOMY_TABLES[kind]
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            row = self._taxonomy_row(connection, kind, identifier, project_id)
            if kind == TAXONOMY_COLLECTION:
                rows = connection.execute(
                    "WITH RECURSIVE subtree(id,depth) AS (SELECT id,0 FROM literature_collections WHERE id=? UNION ALL SELECT child.id,subtree.depth+1 FROM literature_collections child JOIN subtree ON child.parent_id=subtree.id) SELECT t.*,subtree.depth FROM literature_collections t JOIN subtree ON t.id=subtree.id ORDER BY subtree.depth DESC,t.id",
                    (identifier,),
                ).fetchall()
            else:
                rows = [row]
            identifiers = tuple(str(entry["id"]) for entry in rows)
            links = [
                dict(entry)
                for key in identifiers
                for entry in connection.execute(
                    f"SELECT * FROM {memberships} WHERE {foreign_key}=? ORDER BY literature_id",
                    (key,),
                )
            ]
            literature_ids = sorted({entry["literature_id"] for entry in links})
            projects = [
                dict(entry)
                for key in literature_ids
                for entry in connection.execute(
                    "SELECT project_id,literature_id FROM literature_projects WHERE literature_id=? ORDER BY project_id",
                    (key,),
                )
            ]
            revision = sha256(
                json.dumps(
                    {"rows": [dict(entry) for entry in rows], "links": links, "projects": projects},
                    sort_keys=True,
                    separators=(",", ":"),
                ).encode()
            ).hexdigest()
            impact = {
                "definitions": len(rows),
                "memberships": len(links),
                "literature": len(literature_ids),
                "projects": (
                    len({entry["project_id"] for entry in projects})
                    if kind == TAXONOMY_TAG
                    else int(bool(links))
                ),
            }
            if expected_revision is not None and expected_revision != revision:
                raise LiteratureError(TAXONOMY_REVISION_CONFLICT)
            if expected_revision is not None:
                connection.executemany(
                    f"DELETE FROM {table} WHERE id=?", ((key,) for key in identifiers)
                )
            return {
                "preview": expected_revision is None,
                "revision": revision,
                "impact": impact,
                "items": [dict(row)],
                "affected": len(rows) if expected_revision is not None else 0,
            }

    def organize(
        self,
        project_id: str,
        literature_ids: tuple[str, ...],
        collection_ids: tuple[str, ...],
        tag_ids: tuple[str, ...],
        action: str,
    ) -> int:
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            for identifier in literature_ids:
                if (
                    connection.execute(
                        "SELECT literature_id FROM literature_projects WHERE project_id=? AND literature_id=?",
                        (project_id, identifier),
                    ).fetchone()
                    is None
                ):
                    raise LiteratureError(TAXONOMY_ITEM_UNAVAILABLE)
            for identifier in collection_ids:
                self._taxonomy_row(connection, TAXONOMY_COLLECTION, identifier, project_id)
            for identifier in tag_ids:
                self._taxonomy_row(connection, TAXONOMY_TAG, identifier, project_id)
            before = connection.total_changes
            for kind, identifiers in (
                (TAXONOMY_COLLECTION, collection_ids),
                (TAXONOMY_TAG, tag_ids),
            ):
                _, table, foreign_key = TAXONOMY_TABLES[kind]
                values = (
                    (identifier, literature_id)
                    for identifier in identifiers
                    for literature_id in literature_ids
                )
                sql = (
                    f"INSERT OR IGNORE INTO {table}({foreign_key},literature_id) VALUES(?,?)"
                    if action == TAXONOMY_ADD
                    else f"DELETE FROM {table} WHERE {foreign_key}=? AND literature_id=?"
                )
                connection.executemany(sql, values)
            return connection.total_changes - before

    def organize_tags(
        self,
        literature_ids: tuple[str, ...],
        names: tuple[str, ...],
        action: str = TAXONOMY_ADD,
    ) -> tuple[tuple[str, ...], tuple[str, ...]]:
        """按标签名批量增删成员关系, 返回 (库里命中的文献 id, 查不到的 id)。

        只写 ``literature_item_tags``, 不重写题录行: 打标签不该动 ``updated_at``,
        更不该把条目在其它作用域下的分类成员关系连带回写 —— 逐条 ``save()`` 两者
        都会做。``action`` 复用 ``organize()`` 的口径; add 时标签名不存在就建标签,
        remove 时不存在就等于没有成员可删。
        """

        ordered = tuple(dict.fromkeys(literature_ids))
        if not ordered:
            return (), ()
        wanted = tuple(dict.fromkeys(name for name in names if name.strip()))
        _, table, foreign_key = TAXONOMY_TABLES[TAXONOMY_TAG]
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            existing: set[str] = set()
            for chunk in chunk_ids(ordered):
                placeholders = ",".join("?" for _ in chunk)
                existing.update(
                    str(row[0])
                    for row in connection.execute(
                        f"SELECT id FROM literature_items WHERE id IN ({placeholders})", chunk
                    )
                )
            hit = tuple(identifier for identifier in ordered if identifier in existing)
            missing = tuple(identifier for identifier in ordered if identifier not in existing)
            if not wanted or not hit:
                return hit, missing
            tag_ids: builtins.list[str] = []
            for name in wanted:
                if action == TAXONOMY_ADD:
                    connection.execute(
                        "INSERT OR IGNORE INTO literature_tags VALUES(?,?,?,?)",
                        (str(uuid.uuid4()), name, "", time.time()),
                    )
                row = connection.execute(
                    "SELECT id FROM literature_tags WHERE name=?", (name,)
                ).fetchone()
                if row is not None:
                    tag_ids.append(str(row[0]))
            for chunk in chunk_ids(hit):
                if action == TAXONOMY_ADD:
                    connection.executemany(
                        f"INSERT OR IGNORE INTO {table}({foreign_key},literature_id) VALUES(?,?)",
                        ((tag_id, identifier) for identifier in chunk for tag_id in tag_ids),
                    )
                elif tag_ids:
                    connection.execute(
                        f"DELETE FROM {table} WHERE literature_id IN "
                        f"({','.join('?' for _ in chunk)}) "
                        f"AND {foreign_key} IN ({','.join('?' for _ in tag_ids)})",
                        (*chunk, *tag_ids),
                    )
            return hit, missing

    def list(
        self,
        q: str = "",
        project_id: str = "",
        collection_ids: tuple[str, ...] = (),
        tag_ids: tuple[str, ...] = (),
        without_collection: bool = False,
        without_project: bool = False,
        sort: str = DEFAULT_SORT_KEY,
        order: str = "desc",
        limit: int = 200,
        offset: int = 0,
        recent_only: bool = False,
        ids: tuple[str, ...] | None = None,
        *,
        has_pdf: bool | None = None,
    ) -> tuple[LiteratureItem, ...]:
        sql, args = self._selection(
            q=q,
            project_id=project_id,
            collection_ids=collection_ids,
            tag_ids=tag_ids,
            without_collection=without_collection,
            without_project=without_project,
            ids=ids,
            has_pdf=has_pdf,
        )
        if recent_only:
            sql = _recent_window(sql, args)
        sql = f"SELECT DISTINCT i.* {sql} ORDER BY {_order_by(sort, order)} LIMIT ? OFFSET ?"
        args.extend((limit, offset))
        with closing(connect(self.database, self.changes)) as c, c:
            return tuple(self._item(c, r, project_id) for r in c.execute(sql, args))

    def filtered_total(
        self,
        q: str = "",
        project_id: str = "",
        collection_ids: tuple[str, ...] = (),
        tag_ids: tuple[str, ...] = (),
        without_collection: bool = False,
        without_project: bool = False,
        recent_only: bool = False,
        ids: tuple[str, ...] | None = None,
        *,
        has_pdf: bool | None = None,
    ) -> int:
        sql, args = self._selection(
            q=q,
            project_id=project_id,
            collection_ids=collection_ids,
            tag_ids=tag_ids,
            without_collection=without_collection,
            without_project=without_project,
            ids=ids,
            has_pdf=has_pdf,
        )
        if recent_only:
            sql = _recent_window(sql, args)
        with closing(connect(self.database, self.changes)) as c, c:
            return int(c.execute(f"SELECT count(DISTINCT i.id) {sql}", args).fetchone()[0])

    @staticmethod
    def _selection(
        q: str,
        project_id: str,
        collection_ids: tuple[str, ...],
        tag_ids: tuple[str, ...],
        without_collection: bool,
        without_project: bool = False,
        ids: tuple[str, ...] | None = None,
        *,
        has_pdf: bool | None = None,
    ) -> tuple[str, builtins.list[Any]]:
        sql = "FROM literature_items i"
        args: builtins.list[Any] = []
        where: builtins.list[str] = []
        if has_pdf is not None:
            predicate = "EXISTS" if has_pdf else "NOT EXISTS"
            where.append(
                f"{predicate} (SELECT 1 FROM literature_attachments attachment "
                "WHERE attachment.literature_id=i.id AND attachment.media_type=?)"
            )
            args.append(PDF_MEDIA_TYPE)
        if ids is not None:
            where.append(f"i.id IN ({','.join('?' for _ in ids)})" if ids else "1=0")
            args.extend(ids)
        if project_id:
            sql += " JOIN literature_projects p ON p.literature_id=i.id"
            where.append("p.project_id=?")
            args.append(project_id)
        if without_project:
            where.append(
                "NOT EXISTS (SELECT 1 FROM literature_projects p WHERE p.literature_id=i.id)"
            )
        if collection_ids:
            placeholders = ",".join("?" for _ in collection_ids)
            sql += (
                " JOIN literature_collection_items ci ON ci.literature_id=i.id"
                " JOIN literature_collections c ON c.id=ci.collection_id"
            )
            where.append(
                "ci.collection_id IN (WITH RECURSIVE selected(id) AS ("
                f"SELECT id FROM literature_collections WHERE id IN ({placeholders}) "
                "UNION ALL SELECT child.id FROM literature_collections child "
                "JOIN selected parent ON child.parent_id=parent.id"
                ") SELECT id FROM selected)"
            )
            args.extend(collection_ids)
            if project_id:
                where.append("c.project_id=?")
                args.append(project_id)
            else:
                where.append("c.project_id IS NULL")
        elif without_collection:
            collection_scope = (
                "c.project_id=?"
                if project_id
                else "1=1" if without_project else "c.project_id IS NULL"
            )
            where.append(
                "NOT EXISTS (SELECT 1 FROM literature_collection_items ci "
                "JOIN literature_collections c ON c.id=ci.collection_id "
                f"WHERE ci.literature_id=i.id AND {collection_scope})"
            )
            if project_id:
                args.append(project_id)
        if tag_ids:
            # Multi-tag intersection: the number of distinct matching tags must equal the requested count. Use a correlated subquery
            # instead of JOIN + GROUP BY, because callers append
            # the "recent" window and ORDER BY / pagination to the returned sql, and a GROUP BY in between pushes those into
            # invalid positions; the subquery also does not duplicate outer rows, keeping an existing DISTINCT idempotent.
            placeholders = ",".join("?" for _ in tag_ids)
            where.append(
                "(SELECT count(DISTINCT matched.tag_id) FROM literature_item_tags matched "
                "WHERE matched.literature_id=i.id "
                f"AND matched.tag_id IN ({placeholders})) = ?"
            )
            args.extend(tag_ids)
            args.append(len(tag_ids))
        if q:
            where.append(
                "(i.title LIKE ? OR i.authors LIKE ? OR i.publication LIKE ? "
                "OR i.doi LIKE ? OR i.arxiv LIKE ? OR CAST(i.year AS TEXT) LIKE ?)"
            )
            args.extend((f"%{q}%",) * 6)
        if where:
            sql += " WHERE " + " AND ".join(where)
        return sql, args

    def get(self, key: str, *, read_only: bool = False) -> LiteratureItem | None:
        with (
            (
                read(self.database) if read_only else closing(connect(self.database, self.changes))
            ) as c,
            c,
        ):
            row = c.execute("SELECT * FROM literature_items WHERE id=?", (key,)).fetchone()
            return self._item(c, row, "") if row else None

    def by_ids(
        self, identifiers: tuple[str, ...], project_id: str = ""
    ) -> tuple[LiteratureItem, ...]:
        """按 id 取条目: 保持调用方给的顺序, 去重, 查不到的 id 丢弃。

        导出与任何「我手上有一批 id」的读取都走这里。``list()`` 带 LIMIT (一页),
        拿它当按 id 取数会静默丢条目 —— 选中的恰好都是老条目时甚至一条都取不到。
        """

        ordered = tuple(dict.fromkeys(identifiers))
        if not ordered:
            return ()
        with closing(connect(self.database, self.changes)) as c, c:
            found: dict[str, LiteratureItem] = {}
            for chunk in chunk_ids(ordered):
                placeholders = ",".join("?" for _ in chunk)
                for row in c.execute(
                    f"SELECT * FROM literature_items WHERE id IN ({placeholders})", chunk
                ):
                    found[str(row["id"])] = self._item(c, row, project_id)
        return tuple(found[identifier] for identifier in ordered if identifier in found)

    def page_projection(
        self, literature_ids: tuple[str, ...], project_id: str = ""
    ) -> PageProjection:
        """一次取回整页条目的全部关联维度。

        `tags()` / `collections()` 是带 GROUP BY 的聚合全扫, 成本随全库规模增长, 过去每行
        都重跑一次; 这里整页只跑一次。每行的附件 / 项目关联 / 项目内分类 / 全库分类名各用
        一条 IN 查询批量取回, 且全部跑在同一个连接上。
        """

        ids = tuple(dict.fromkeys(literature_ids))
        #: The library-wide category scope is always NULL regardless of the requested project scope: badges show library-wide categorization,
        #: while in-project categorization uses `project_collections`.
        global_scope = _collection_scope("")
        attachments: dict[str, builtins.list[dict[str, Any]]] = {key: [] for key in ids}
        linked_projects: dict[str, builtins.list[str]] = {key: [] for key in ids}
        scoped_collections: dict[str, builtins.list[dict[str, Any]]] = {key: [] for key in ids}
        global_names: dict[str, builtins.list[str]] = {key: [] for key in ids}
        if ids:
            scope = _collection_scope(project_id)
            scoped_condition = "c.project_id=?" if project_id else "c.project_id IS NOT NULL"
            connection = connect(self.database, self.changes)
            try:
                for chunk in chunk_ids(ids):
                    placeholders = ",".join("?" for _ in chunk)
                    for row in connection.execute(
                        "SELECT * FROM literature_attachments WHERE literature_id IN "
                        f"({placeholders}) "
                        "ORDER BY literature_id,role='primary' DESC,created_at,id",
                        chunk,
                    ):
                        attachments[str(row["literature_id"])].append(dict(row))
                    for row in connection.execute(
                        "SELECT literature_id,project_id FROM literature_projects "
                        f"WHERE literature_id IN ({placeholders}) "
                        "ORDER BY literature_id,project_id",
                        chunk,
                    ):
                        linked_projects[str(row["literature_id"])].append(str(row["project_id"]))
                    for row in connection.execute(
                        "SELECT i.literature_id,c.*,0 count FROM literature_collections c "
                        "JOIN literature_collection_items i ON i.collection_id=c.id "
                        f"WHERE i.literature_id IN ({placeholders}) AND {scoped_condition} "
                        "ORDER BY i.literature_id,c.created_at,c.name",
                        chunk + ((scope,) if project_id else ()),
                    ):
                        payload = dict(row)
                        scoped_collections[str(payload.pop("literature_id"))].append(payload)
                    # Library-wide category names follow the single `_item()` fetch order (relation-table rowid).
                    for row in connection.execute(
                        "SELECT x.literature_id,q.name FROM literature_collection_items x "
                        "JOIN literature_collections q ON q.id=x.collection_id "
                        f"WHERE x.literature_id IN ({placeholders}) AND q.project_id IS ? "
                        "ORDER BY x.literature_id,x.rowid",
                        chunk + (global_scope,),
                    ):
                        global_names[str(row["literature_id"])].append(str(row["name"]))
            finally:
                connection.close()
        return PageProjection(
            tags={row["name"]: row for row in self.tags()},
            collections={row["name"]: row for row in self.collections()},
            attachments=attachments,
            projects={key: tuple(value) for key, value in linked_projects.items()},
            project_collections={key: tuple(value) for key, value in scoped_collections.items()},
            global_collections={key: tuple(value) for key, value in global_names.items()},
        )

    def notes(self, literature_id: str) -> tuple[LiteratureNote, ...] | None:
        with closing(connect(self.database, self.changes)) as connection, connection:
            if (
                connection.execute(
                    "SELECT 1 FROM literature_items WHERE id=?", (literature_id,)
                ).fetchone()
                is None
            ):
                return None
            return self._notes(connection, literature_id)

    def create_note(
        self, literature_id: str, text: str, title: str = "", *, provenance: dict | None = None
    ) -> LiteratureNote:
        body = text.strip()
        if not body and not title.strip():
            raise LiteratureError(NOTE_BODY_REQUIRED)
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            if (
                connection.execute(
                    "SELECT 1 FROM literature_items WHERE id=?", (literature_id,)
                ).fetchone()
                is None
            ):
                raise LiteratureError(NOTE_NOT_FOUND)
            existing_titles = {
                str(row[0])
                for row in connection.execute(
                    "SELECT title FROM literature_notes WHERE literature_id=?", (literature_id,)
                )
            }
            position = int(
                connection.execute(
                    "SELECT COALESCE(MAX(position),0)+1 FROM literature_notes WHERE literature_id=?",
                    (literature_id,),
                ).fetchone()[0]
            )
            resolved_title = title.strip()
            if not resolved_title:
                sequence = 1
                while f"{DEFAULT_NOTE_TITLE_PREFIX} {sequence}" in existing_titles:
                    sequence += 1
                resolved_title = f"{DEFAULT_NOTE_TITLE_PREFIX} {sequence}"
            now = time.time()
            note = LiteratureNote(
                id=str(uuid.uuid4()),
                text=body,
                created_at=now,
                title=resolved_title,
                updated_at=now,
                version=1,
                position=position,
                provenance=provenance,
            )
            connection.execute(
                "INSERT INTO literature_notes"
                "(id,literature_id,text,created_at,title,updated_at,version,position,provenance) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    note.id,
                    literature_id,
                    note.text,
                    note.created_at,
                    note.title,
                    note.updated_at,
                    note.version,
                    note.position,
                    (
                        json.dumps(note.provenance, ensure_ascii=False)
                        if note.provenance is not None
                        else None
                    ),
                ),
            )
            connection.execute(
                "UPDATE literature_items SET updated_at=?,version=version+1 WHERE id=?",
                (now, literature_id),
            )
            return note

    def update_note(
        self,
        literature_id: str,
        note_id: str,
        *,
        title: str | None,
        text: str,
        expected_version: int,
    ) -> LiteratureNote:
        resolved_title = title.strip() if title is not None else None
        body = text.strip()
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT * FROM literature_notes WHERE literature_id=? AND id=?",
                (literature_id, note_id),
            ).fetchone()
            if row is None:
                raise LiteratureError(NOTE_NOT_FOUND)
            if int(row["version"]) != expected_version:
                raise LiteratureError(NOTE_VERSION_CONFLICT)
            if resolved_title is None:
                resolved_title = str(row["title"])
            now = time.time()
            version = expected_version + 1
            connection.execute(
                "UPDATE literature_notes SET title=?,text=?,updated_at=?,version=? "
                "WHERE literature_id=? AND id=?",
                (resolved_title, body, now, version, literature_id, note_id),
            )
            connection.execute(
                "UPDATE literature_items SET updated_at=?,version=version+1 WHERE id=?",
                (now, literature_id),
            )
            return LiteratureNote(
                id=note_id,
                text=body,
                created_at=float(row["created_at"]),
                title=resolved_title,
                updated_at=now,
                version=version,
                position=int(row["position"]),
                provenance=json.loads(row["provenance"]) if row["provenance"] is not None else None,
            )

    def index_note(
        self, literature_id: str, note_id: str, provenance: dict, *, expected_version: int
    ) -> LiteratureNote:
        """Atomically attach an index without changing the saved Markdown."""
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT * FROM literature_notes WHERE literature_id=? AND id=?",
                (literature_id, note_id),
            ).fetchone()
            if row is None:
                raise LiteratureError(NOTE_NOT_FOUND)
            if int(row["version"]) != expected_version:
                raise LiteratureError(NOTE_VERSION_CONFLICT)
            now = time.time()
            connection.execute(
                "UPDATE literature_notes SET provenance=?,updated_at=?,version=version+1 "
                "WHERE literature_id=? AND id=?",
                (json.dumps(provenance, ensure_ascii=False), now, literature_id, note_id),
            )
            connection.execute(
                "UPDATE literature_items SET updated_at=?,version=version+1 WHERE id=?",
                (now, literature_id),
            )
            return self._note_row(
                connection.execute(
                    "SELECT * FROM literature_notes WHERE literature_id=? AND id=?",
                    (literature_id, note_id),
                ).fetchone()
            )

    def delete_note(self, literature_id: str, note_id: str) -> bool:
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            removed = connection.execute(
                "DELETE FROM literature_notes WHERE literature_id=? AND id=?",
                (literature_id, note_id),
            ).rowcount
            if not removed:
                return False
            now = time.time()
            connection.execute(
                "UPDATE literature_items SET updated_at=?,version=version+1 WHERE id=?",
                (now, literature_id),
            )
            return True

    def update(
        self,
        key: str,
        fields: dict[str, Any],
        collection_ids: tuple[str, ...] | None = None,
        tag_ids: tuple[str, ...] | None = None,
        *,
        expected_version: int | None = None,
        project_id: str | None = None,
    ) -> LiteratureItem | None:
        """Update editable metadata and global organization in one transaction."""

        columns = {
            "citation_key",
            "item_type",
            "bib_type",
            "title",
            "subtitle",
            "authors",
            "publication",
            "year",
            "published_date",
            "abstract",
            "doi",
            "arxiv",
            "isbn",
            "url",
            "volume",
            "number",
            "pages",
            "publisher",
            "address",
        }
        if set(fields) - columns:
            raise LiteratureError(LIBRARY_INVALID)
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            current = connection.execute(
                "SELECT version FROM literature_items WHERE id=?", (key,)
            ).fetchone()
            if current is None:
                return None
            if expected_version is not None and current["version"] != expected_version:
                raise LiteratureError(LITERATURE_VERSION_CONFLICT)
            if (
                project_id is not None
                and connection.execute(
                    "SELECT 1 FROM literature_projects WHERE literature_id=? AND project_id=?",
                    (key, project_id),
                ).fetchone()
                is None
            ):
                return None
            if fields:
                assignments = ",".join(f"{column}=?" for column in fields)
                connection.execute(
                    f"UPDATE literature_items SET {assignments},updated_at=?,version=version+1 "
                    "WHERE id=?",
                    (*fields.values(), time.time(), key),
                )
            if collection_ids is not None:
                self._replace_relations(
                    connection,
                    key,
                    "literature_collections",
                    "literature_collection_items",
                    "collection_id",
                    collection_ids,
                    "project_id IS NULL",
                    "collection_id IN (SELECT id FROM literature_collections "
                    "WHERE project_id IS NULL)",
                )
            if tag_ids is not None:
                self._replace_relations(
                    connection,
                    key,
                    "literature_tags",
                    "literature_item_tags",
                    "tag_id",
                    tag_ids,
                )
            if not fields and (collection_ids is not None or tag_ids is not None):
                connection.execute(
                    "UPDATE literature_items SET updated_at=?,version=version+1 WHERE id=?",
                    (time.time(), key),
                )
            return self._item_by_id(connection, key, "")

    @staticmethod
    def _replace_relations(
        connection: sqlite3.Connection,
        literature_id: str,
        dimension_table: str,
        relation_table: str,
        dimension_column: str,
        identifiers: tuple[str, ...],
        dimension_scope: str = "1=1",
        relation_scope: str = "1=1",
    ) -> None:
        unique_ids = tuple(dict.fromkeys(identifiers))
        if unique_ids:
            placeholders = ",".join("?" for _ in unique_ids)
            valid_ids = {
                str(row[0])
                for row in connection.execute(
                    f"SELECT id FROM {dimension_table} "
                    f"WHERE id IN ({placeholders}) AND {dimension_scope}",
                    unique_ids,
                )
            }
            if valid_ids != set(unique_ids):
                raise LiteratureError(LIBRARY_INVALID)
        connection.execute(
            f"DELETE FROM {relation_table} WHERE literature_id=? AND {relation_scope}",
            (literature_id,),
        )
        connection.executemany(
            f"INSERT INTO {relation_table}(literature_id,{dimension_column}) VALUES(?,?)",
            ((literature_id, identifier) for identifier in unique_ids),
        )

    def total(self) -> int:
        with closing(connect(self.database, self.changes)) as c, c:
            return int(c.execute("SELECT count(*) FROM literature_items").fetchone()[0])

    def attachments(
        self, literature_id: str, *, read_only: bool = False
    ) -> builtins.list[dict[str, Any]]:
        with (
            (
                read(self.database) if read_only else closing(connect(self.database, self.changes))
            ) as connection,
            connection,
        ):
            return [
                dict(row)
                for row in connection.execute(
                    "SELECT * FROM literature_attachments WHERE literature_id=? "
                    "ORDER BY role='primary' DESC,created_at,id",
                    (literature_id,),
                )
            ]

    def attachment(
        self, literature_id: str, attachment_id: str, *, read_only: bool = False
    ) -> LiteratureAttachment | None:
        with (
            (
                read(self.database) if read_only else closing(connect(self.database, self.changes))
            ) as connection,
            connection,
        ):
            row = connection.execute(
                "SELECT * FROM literature_attachments WHERE id=? AND literature_id=?",
                (attachment_id, literature_id),
            ).fetchone()
        if row is None:
            return None
        return self._attachment_row(row)

    @staticmethod
    def _attachment_row(row: sqlite3.Row) -> LiteratureAttachment:
        return LiteratureAttachment(
            id=str(row["id"]),
            literature_id=str(row["literature_id"]),
            name=str(row["name"]),
            path=str(row["path"]),
            revision=str(row["revision"]),
            kind=str(row["kind"]),
            role=AttachmentRole(str(row["role"])),
            media_type=str(row["media_type"]),
            created_at=float(row["created_at"]),
        )

    def replace_attachment_location(
        self,
        literature_id: str,
        attachment_id: str,
        expected_path: str,
        path: str,
        revision: str,
        media_type: str,
        kind: str,
    ) -> bool:
        """CAS one attachment row onto a newly published file it now owns.

        ``revision`` 必须与 ``path`` 一起换: 它描述的就是这个文件里的字节, 留下旧值
        会让删除时忘掉的是别人那份索引。
        """

        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            cursor = connection.execute(
                "UPDATE literature_attachments SET path=?,revision=?,media_type=?,kind=? "
                "WHERE id=? AND literature_id=? AND path=?",
                (path, revision, media_type, kind, attachment_id, literature_id, expected_path),
            )
            return cursor.rowcount == 1

    def primary_attachment(self, literature_id: str) -> LiteratureAttachment | None:
        with closing(connect(self.database, self.changes)) as connection, connection:
            row = connection.execute(
                "SELECT id FROM literature_attachments "
                "WHERE literature_id=? AND role=? ORDER BY created_at DESC,id LIMIT 1",
                (literature_id, AttachmentRole.PRIMARY.value),
            ).fetchone()
        return self.attachment(literature_id, str(row["id"])) if row else None

    def project_attachment_revision(
        self, project_id: str, revision: str
    ) -> LiteratureAttachment | None:
        with closing(connect(self.database, self.changes)) as connection:
            row = connection.execute(
                "SELECT a.* FROM literature_attachments a "
                "JOIN literature_projects p ON p.literature_id=a.literature_id "
                "WHERE p.project_id=? AND a.revision=? AND a.role=? "
                "ORDER BY a.created_at DESC,a.id LIMIT 1",
                (project_id, revision, AttachmentRole.PRIMARY.value),
            ).fetchone()
        return self._attachment_row(row) if row else None

    def attachment_files(self, literature_id: str) -> tuple[tuple[str, str], ...]:
        """Return ``(path, revision)`` of every file this item owns.

        删除文献时要在删行之前取走这两样: 文件要 unlink, revision 要拿去清掉派生
        的全文索引缓存 —— 行一删, 库里就再没有第二处记着这份字节的修订号。
        """

        with closing(connect(self.database, self.changes)) as connection, connection:
            return tuple(
                (str(row[0]), str(row[1]))
                for row in connection.execute(
                    "SELECT path,revision FROM literature_attachments "
                    "WHERE literature_id=? AND path<>'' ORDER BY id",
                    (literature_id,),
                )
            )

    def has_attachment_path(self, path: str) -> bool:
        with closing(connect(self.database, self.changes)) as connection, connection:
            return (
                connection.execute(
                    "SELECT 1 FROM literature_attachments WHERE path=? LIMIT 1",
                    (path,),
                ).fetchone()
                is not None
            )

    def delete_attachment(self, literature_id: str, attachment_id: str) -> DeletedAttachment | None:
        """Drop one attachment row and converge the item state it fed, atomically.

        Annotation records follow through the row's ``ON DELETE CASCADE``. Losing
        the primary attachment also means the item no longer has readable full
        text, so ``fulltext`` falls back to ``none`` inside the same transaction:
        leaving it at its old value keeps the without-fulltext counts and filters
        lying, and the next metadata save would re-persist the stale value on top
        of it. The physical file and any full-text index derived from it are owned
        outside this transaction and are reported back through the return value.
        """
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT path,revision,role FROM literature_attachments "
                "WHERE id=? AND literature_id=?",
                (attachment_id, literature_id),
            ).fetchone()
            if row is None:
                return None
            role = AttachmentRole(str(row["role"]))
            connection.execute("DELETE FROM literature_attachments WHERE id=?", (attachment_id,))
            if role is AttachmentRole.PRIMARY:
                connection.execute(
                    "UPDATE literature_items SET fulltext=? WHERE id=?",
                    (FulltextStatus.NONE.value, literature_id),
                )
            return DeletedAttachment(
                literature_id=literature_id,
                attachment_id=attachment_id,
                path=str(row["path"]),
                revision=str(row["revision"]),
                role=role,
            )

    def select_attachment_version(self, literature_id: str, attachment_id: str) -> bool:
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            selected = connection.execute(
                "SELECT role FROM literature_attachments WHERE literature_id=? AND id=? "
                "AND media_type=? AND role IN (?,?)",
                (
                    literature_id,
                    attachment_id,
                    PDF_MEDIA_TYPE,
                    AttachmentRole.PRIMARY.value,
                    AttachmentRole.VERSION.value,
                ),
            ).fetchone()
            if selected is None:
                return False
            if selected["role"] == AttachmentRole.PRIMARY.value:
                return True
            connection.execute(
                "UPDATE literature_attachments SET role=? WHERE literature_id=? AND role=?",
                (AttachmentRole.VERSION.value, literature_id, AttachmentRole.PRIMARY.value),
            )
            connection.execute(
                "UPDATE literature_attachments SET role=? WHERE literature_id=? AND id=?",
                (AttachmentRole.PRIMARY.value, literature_id, attachment_id),
            )
            connection.execute(
                "UPDATE literature_items SET fulltext=? WHERE id=?",
                (FulltextStatus.READY.value, literature_id),
            )
        return True

    def add_attachment(
        self,
        literature_id: str,
        name: str,
        path: str,
        kind: str = "file",
        *,
        revision: str,
        role: AttachmentRole = AttachmentRole.SUPPLEMENTARY,
        media_type: str = BINARY_MEDIA_TYPE,
        attachment_id: str = "",
        connection: sqlite3.Connection | None = None,
    ) -> dict[str, Any]:
        """Bind one owned file to an item.

        ``revision`` 是必填关键字: 写行的这一刻是唯一还握有字节、能算出内容修订号
        的时机, 漏了它就等于让这条附件的全文索引永远清不掉。
        """

        attachment_id = attachment_id or str(uuid.uuid4())
        now = time.time()

        def insert(current: sqlite3.Connection) -> None:
            if role is AttachmentRole.PRIMARY:
                current.execute(
                    "UPDATE literature_attachments SET role=? WHERE literature_id=? AND role=?",
                    (
                        AttachmentRole.SUPPLEMENTARY.value,
                        literature_id,
                        AttachmentRole.PRIMARY.value,
                    ),
                )
            current.execute(
                "INSERT INTO literature_attachments"
                "(id,literature_id,name,path,revision,kind,role,media_type,created_at) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    attachment_id,
                    literature_id,
                    name,
                    path,
                    revision,
                    kind,
                    role.value,
                    media_type,
                    now,
                ),
            )
            # Symmetric with delete_attachment: obtaining a readable primary PDF means full text is in place,
            # so the entry's fulltext must follow in the same transaction, otherwise "no full text" counts and filters
            # would lie about a paper that clearly has a primary attachment. The product rule allows only PDF as primary
            # (see the attachments upload route validation), so gate on media_type here.
            if role is AttachmentRole.PRIMARY and media_type == PDF_MEDIA_TYPE:
                current.execute(
                    "UPDATE literature_items SET fulltext=? WHERE id=?",
                    (FulltextStatus.READY.value, literature_id),
                )

        if connection is None:
            with closing(connect(self.database, self.changes)) as current, current:
                current.execute("BEGIN IMMEDIATE")
                insert(current)
        else:
            insert(connection)
        return {
            "id": attachment_id,
            "literature_id": literature_id,
            "name": name,
            "path": path,
            "revision": revision,
            "kind": kind,
            "role": role.value,
            "media_type": media_type,
            "created_at": now,
        }

    def save(
        self,
        item: LiteratureItem,
        project_id: str = "",
        connection: sqlite3.Connection | None = None,
    ) -> LiteratureItem:
        if connection is not None:
            self._save(connection, item, project_id)
            return self._item_by_id(connection, item.id, project_id)
        with closing(connect(self.database, self.changes)) as current, current:
            self._save(current, item, project_id)
            return self._item_by_id(current, item.id, project_id)

    def save_all(
        self,
        items: tuple[LiteratureItem, ...],
        *,
        collection_id: str = "",
        project_id: str = "",
    ) -> tuple[LiteratureItem, ...]:
        """Persist one admitted batch atomically.

        文献库不做重复判定（proposal 91）：调用方交进来的每条都是一个新 id，
        这里只负责追加，不存在"命中既存条目就跳过/合并"的分支。
        """

        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            if (
                collection_id
                and not connection.execute(
                    "SELECT id FROM literature_collections WHERE id=? AND project_id IS ?",
                    (collection_id, _collection_scope(project_id)),
                ).fetchone()
            ):
                raise LiteratureError(IMPORT_COLLECTION_UNAVAILABLE)
            for item in items:
                self._save(connection, item, project_id)
                if project_id:
                    connection.execute(
                        "INSERT OR IGNORE INTO literature_projects VALUES(?,?,?)",
                        (project_id, item.id, time.time()),
                    )
                if collection_id:
                    connection.execute(
                        "INSERT OR IGNORE INTO literature_collection_items VALUES(?,?)",
                        (collection_id, item.id),
                    )
            return tuple(self._item_by_id(connection, item.id, project_id) for item in items)

    def save_external_tree(
        self,
        items: tuple[LiteratureItem, ...],
        collections: tuple[tuple[str, str, str | None], ...],
        memberships: tuple[tuple[str, str], ...],
        attachments: tuple[AttachmentFile, ...] = (),
        project_id: str = "",
        target_collection_id: str = "",
    ) -> tuple[LiteratureItem, ...]:
        """Persist items and an already validated external collection tree atomically.

        ``attachments`` carries the already published per-item file copies.
        ``target_collection_id`` is the landing collection the caller is looking at:
        the external tree is re-parented under it and items no external collection
        claimed become its direct members.

        两层身份刻意不同（proposal 91）：

        * 文献条目一律追加。同步两次 Zotero 就是两份条目，是否重复由用户判断，
          这里不做任何"已存在就跳过"的探测。
        * 分类树仍按外部键 ``zotero:<project>:<key>`` 就地更新。分类 id 用的是
          Zotero 自己的 collection key，不是元数据匹配；若一并追加，每次同步都会
          复制整套文件夹层级，那是结构性损坏，不是"文献重复"。

        每条附件都是这条文献独占的一份文件，重复条目各存各的字节；删条目就删文件，
        不需要任何跨条目的引用计数。
        """

        namespace = f"{project_id}:" if project_id else ""
        external_ids = {key: f"zotero:{namespace}{key}" for key, _name, _parent in collections}
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            if (
                target_collection_id
                and not connection.execute(
                    "SELECT id FROM literature_collections WHERE id=? AND project_id IS ?",
                    (target_collection_id, _collection_scope(project_id)),
                ).fetchone()
            ):
                raise LiteratureError(IMPORT_COLLECTION_UNAVAILABLE)
            for item in items:
                self._save(connection, replace(item, collections=(), collection=""), project_id)
            now = time.time()
            for key, name, parent_key in collections:
                identifier = external_ids[key]
                # Mount the external tree's root in this scope under the import destination so "land in the current category" and
                # "preserve the Zotero hierarchy" both hold, instead of letting the two category sets sit as siblings.
                parent_id = external_ids.get(parent_key) if parent_key else None
                if parent_id is None:
                    parent_id = target_collection_id or None
                existing = connection.execute(
                    "SELECT id FROM literature_collections WHERE id=?", (identifier,)
                ).fetchone()
                if existing:
                    connection.execute(
                        "UPDATE literature_collections SET name=?,parent_id=? WHERE id=?",
                        (name, parent_id, identifier),
                    )
                else:
                    connection.execute(
                        "INSERT INTO literature_collections "
                        "(id,name,project_id,parent_id,created_at) VALUES(?,?,?,?,?)",
                        (
                            identifier,
                            name,
                            _collection_scope(project_id),
                            parent_id,
                            now,
                        ),
                    )
            connection.executemany(
                "INSERT OR IGNORE INTO literature_collection_items VALUES(?,?)",
                (
                    (external_ids[collection_key], literature_id)
                    for collection_key, literature_id in memberships
                ),
            )
            if target_collection_id:
                # Entries not taken by any external category (unfiled papers, or no category structure preserved this run)
                # land directly in the target category. Otherwise they stop in the scope's "unfiled", and users
                # cannot see the just-imported papers under the category they are viewing.
                claimed = {literature_id for _collection_key, literature_id in memberships}
                connection.executemany(
                    "INSERT OR IGNORE INTO literature_collection_items VALUES(?,?)",
                    ((target_collection_id, item.id) for item in items if item.id not in claimed),
                )
            for attachment in attachments:
                self.add_attachment(
                    attachment.literature_id,
                    attachment.name or Path(attachment.path).name,
                    attachment.path,
                    PDF_ATTACHMENT_KIND,
                    revision=attachment.revision,
                    role=AttachmentRole.PRIMARY,
                    media_type=PDF_MEDIA_TYPE,
                    connection=connection,
                )
            return tuple(self._item_by_id(connection, item.id, project_id) for item in items)

    def _save(self, c: sqlite3.Connection, item: LiteratureItem, project_id: str) -> None:
        """Write one row by primary key.

        ``ON CONFLICT(id) DO UPDATE`` 在这里**不是**导入去重：id 是 uuid4，导入路径
        永远拿到新主键（proposal 91）。冲突只可能来自调用方显式重写同一行——
        ``replace_view`` 的视图整体回写、题录编辑、批量打标签。因此 `created_at`
        从旧行继承、笔记只在首次插入时写入。
        """

        # Validate every nested record before changing the database.
        decode(encode(LiteratureView(items=(item,))))
        now = time.time()
        old = c.execute("SELECT created_at FROM literature_items WHERE id=?", (item.id,)).fetchone()
        created = float(old[0]) if old else item.added_at or now
        updated = item.updated_at or created
        version = max(item.version, 1)
        values = (
            item.id,
            item.citation_key,
            item.item_type,
            item.pubtype.value,
            item.title,
            item.subtitle,
            item.authors,
            item.venue or item.journal,
            item.year,
            item.published_date,
            item.abstract,
            item.doi,
            item.arxiv,
            item.isbn,
            item.url,
            item.volume,
            item.number,
            item.pages,
            item.publisher,
            item.address,
            item.fulltext.value,
            created,
            updated,
            version,
        )
        c.execute(
            """INSERT INTO literature_items
            (id,citation_key,item_type,bib_type,title,subtitle,authors,publication,year,
             published_date,abstract,doi,arxiv,isbn,url,volume,number,pages,publisher,address,
             fulltext,created_at,updated_at,version)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
             citation_key=excluded.citation_key,item_type=excluded.item_type,
             bib_type=excluded.bib_type,title=excluded.title,subtitle=excluded.subtitle,
             authors=excluded.authors,publication=excluded.publication,year=excluded.year,
             published_date=excluded.published_date,abstract=excluded.abstract,doi=excluded.doi,arxiv=excluded.arxiv,
             isbn=excluded.isbn,url=excluded.url,volume=excluded.volume,number=excluded.number,
             pages=excluded.pages,publisher=excluded.publisher,address=excluded.address,
             fulltext=excluded.fulltext,updated_at=excluded.updated_at,
             version=excluded.version""",
            values,
        )
        c.execute("DELETE FROM literature_item_tags WHERE literature_id=?", (item.id,))
        for name in item.tags:
            c.execute(
                "INSERT OR IGNORE INTO literature_tags VALUES(?,?,?,?)",
                (str(uuid.uuid4()), name, "", now),
            )
            tag = c.execute("SELECT id FROM literature_tags WHERE name=?", (name,)).fetchone()[0]
            c.execute("INSERT INTO literature_item_tags VALUES(?,?)", (item.id, tag))
        scope = _collection_scope(project_id)
        c.execute(
            "DELETE FROM literature_collection_items WHERE literature_id=? AND "
            "collection_id IN (SELECT id FROM literature_collections WHERE project_id IS ?)",
            (item.id, scope),
        )
        for name in _collection_names(item):
            existing_collection = c.execute(
                "SELECT id FROM literature_collections WHERE name=? AND project_id IS ?",
                (name, scope),
            ).fetchone()
            if existing_collection is None:
                collection = str(uuid.uuid4())
                c.execute(
                    "INSERT INTO literature_collections "
                    "(id,name,project_id,parent_id,created_at) VALUES(?,?,?,NULL,?)",
                    (collection, name, scope, now),
                )
            else:
                collection = str(existing_collection[0])
            c.execute("INSERT INTO literature_collection_items VALUES(?,?)", (collection, item.id))
        if old is None:
            c.executemany(
                "INSERT INTO literature_notes"
                "(id,literature_id,text,created_at,title,updated_at,version,position,provenance) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    (
                        note.id,
                        item.id,
                        note.text,
                        note.created_at,
                        note.title or f"{DEFAULT_NOTE_TITLE_PREFIX} {index}",
                        note.updated_at or note.created_at,
                        max(note.version, 1),
                        note.position or index,
                        (
                            json.dumps(note.provenance, ensure_ascii=False)
                            if note.provenance is not None
                            else None
                        ),
                    )
                    for index, note in enumerate(item.notes, start=1)
                ),
            )
        if project_id:
            c.execute(
                "INSERT OR IGNORE INTO literature_projects VALUES(?,?,?)",
                (project_id, item.id, now),
            )

    def delete(self, key: str, confirm: bool = False) -> tuple[bool, tuple[str, ...]]:
        with closing(connect(self.database, self.changes)) as c, c:
            projects = tuple(
                r[0]
                for r in c.execute(
                    "SELECT project_id FROM literature_projects WHERE literature_id=?", (key,)
                )
            )
            return (
                c.execute("DELETE FROM literature_items WHERE id=?", (key,)).rowcount > 0,
                projects,
            )

    def collections(self, project_id: str = "") -> builtins.list[dict[str, Any]]:
        with closing(connect(self.database, self.changes)) as c, c:
            return [
                dict(r)
                for r in c.execute(
                    "SELECT c.*,count(x.literature_id) count FROM literature_collections c "
                    "LEFT JOIN literature_collection_items x ON x.collection_id=c.id "
                    "WHERE c.project_id IS ? GROUP BY c.id",
                    (_collection_scope(project_id),),
                )
            ]

    def collection_members(
        self, project_id: str, collection_ids: tuple[str, ...], limit: int
    ) -> dict[str, tuple[str, ...]]:
        """Read all selected recursive project memberships in one activation snapshot."""
        with closing(connect(self.database, self.changes)) as c, c:
            c.execute("BEGIN")
            result = {}
            for collection_id in collection_ids:
                known = c.execute(
                    "SELECT id FROM literature_collections WHERE id=? AND project_id=?",
                    (collection_id, project_id),
                ).fetchone()
                if not project_id or known is None:
                    raise ValueError("literature_collection_scope_invalid")
                sql, args = self._selection("", project_id, (collection_id,), (), False)
                rows = c.execute(
                    f"SELECT DISTINCT i.id {sql} ORDER BY i.id LIMIT ?", [*args, limit + 1]
                ).fetchall()
                if len(rows) > limit:
                    raise ValueError("literature_collection_too_large")
                result[collection_id] = tuple(row["id"] for row in rows)
            return result

    def drop_project_links(self, project_id: str) -> int:
        """永久删除项目时物理清理它在全库面的关联, 返回摘掉的行数总和。

        与 `unlink_project` 的区别是生命周期: 归档只隐藏关联 (名称表不解析),
        取消归档要能原样恢复, 所以不能删行; 只有 forget 的清理钩子才走到这里。
        文献条目本身不删 —— 清的是项目关联, 不是用户的文献。
        """

        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            return self.drop_project_link_rows(connection, project_id)

    @staticmethod
    def drop_project_link_rows(connection: sqlite3.Connection, project_id: str) -> int:
        """Apply live unlink semantics to a caller-owned transaction or projection."""
        if not connection.in_transaction:
            raise ValueError("project link removal requires a transaction")
        collection_items = connection.execute(
            "DELETE FROM literature_collection_items WHERE collection_id IN "
            "(SELECT id FROM literature_collections WHERE project_id=?)",
            (project_id,),
        ).rowcount
        collections = connection.execute(
            "DELETE FROM literature_collections WHERE project_id=?",
            (project_id,),
        ).rowcount
        links = connection.execute(
            "DELETE FROM literature_projects WHERE project_id=?",
            (project_id,),
        ).rowcount
        return collection_items + collections + links

    def project_navigation(self, project_ids: tuple[str, ...]) -> dict[str, dict[str, Any]]:
        """Project-scoped literature facts, bounded by the caller's identity dimension."""

        if not project_ids:
            return {}
        placeholders = ",".join("?" for _ in project_ids)
        navigation: dict[str, dict[str, Any]] = {
            project_id: {"count": 0, "collections": []} for project_id in project_ids
        }
        with closing(connect(self.database, self.changes)) as c, c:
            for row in c.execute(
                "SELECT project_id,count(DISTINCT literature_id) count "
                f"FROM literature_projects WHERE project_id IN ({placeholders}) "
                "GROUP BY project_id",
                project_ids,
            ):
                navigation[str(row["project_id"])]["count"] = int(row["count"])
            for row in c.execute(
                "SELECT c.*,count(DISTINCT x.literature_id) count "
                "FROM literature_collections c "
                "LEFT JOIN literature_collection_items x ON x.collection_id=c.id "
                f"WHERE c.project_id IN ({placeholders}) "
                "GROUP BY c.id ORDER BY c.created_at,c.name",
                project_ids,
            ):
                navigation[str(row["project_id"])]["collections"].append(dict(row))
        collection_ids = tuple(
            str(collection["id"])
            for project in navigation.values()
            for collection in project["collections"]
        )
        literature_ids: dict[str, set[str]] = {
            collection_id: set() for collection_id in collection_ids
        }
        if collection_ids:
            collection_placeholders = ",".join("?" for _ in collection_ids)
            with closing(connect(self.database, self.changes)) as c, c:
                for relation in c.execute(
                    "SELECT collection_id,literature_id FROM literature_collection_items "
                    f"WHERE collection_id IN ({collection_placeholders})",
                    collection_ids,
                ):
                    literature_ids[str(relation["collection_id"])].add(
                        str(relation["literature_id"])
                    )
        for project in navigation.values():
            collections = project["collections"]
            parents = {
                str(collection["id"]): (
                    str(collection["parent_id"]) if collection["parent_id"] is not None else None
                )
                for collection in collections
            }
            project_collection_ids = tuple(parents)
            for collection_id in project_collection_ids:
                direct_ids = set(literature_ids[collection_id])
                visited = {collection_id}
                parent_id = parents[collection_id]
                while (
                    parent_id is not None
                    and parent_id in literature_ids
                    and parent_id not in visited
                ):
                    literature_ids[parent_id].update(direct_ids)
                    visited.add(parent_id)
                    parent_id = parents[parent_id]
            for collection in collections:
                collection["count"] = len(literature_ids[str(collection["id"])])
        return navigation

    def tags(self, project_id: str = "") -> builtins.list[dict[str, Any]]:
        """标签本身是全库实体, 计数按调用方的项目范围收敛。

        空的 project_id 是文献全览, 计全库; 指定项目时只计该项目下的成员关系, 项目内
        文献库的标签计数才不会和全览一样显示所有文献。计数条件放在 LEFT JOIN 的 ON 上
        而不是 WHERE, 项目内计数为 0 的标签仍然列出, 与 collections() 的行为一致。

        total 始终是全库计数: 删除标签是全库操作, 确认框必须用它, 否则在项目内会少报
        实际影响面。
        """

        select = (
            "SELECT t.*,count(x.literature_id) count FROM literature_tags t "
            "LEFT JOIN literature_item_tags x ON x.tag_id=t.id"
        )
        group_by = " GROUP BY t.id ORDER BY t.created_at DESC"
        with closing(connect(self.database, self.changes)) as c, c:
            library_rows = [dict(row) for row in c.execute(f"{select}{group_by}")]
            for row in library_rows:
                row["total"] = row["count"]
            if not project_id:
                return library_rows
            library_counts = {row["id"]: row["total"] for row in library_rows}
            scoped = c.execute(
                f"{select} AND x.literature_id IN "
                "(SELECT literature_id FROM literature_projects WHERE project_id=?)"
                f"{group_by}",
                (project_id,),
            )
            rows = []
            for row in scoped:
                entry = dict(row)
                entry["total"] = library_counts.get(entry["id"], 0)
                rows.append(entry)
            return rows

    def scoped_tags(
        self,
        project_id: str = "",
        collection_ids: tuple[str, ...] = (),
        without_collection: bool = False,
        without_project: bool = False,
        recent_only: bool = False,
    ) -> builtins.list[dict[str, Any]]:
        """侧栏标签云的作用域 facet: 全库标签都列出, 计数按当前分类收敛后降序排。

        与 tags() 的差别只有计数口径: tags() 按项目收敛, 这里按分类 (含递归子孙)
        收敛, 因此选中分类后计数会掉到 0 —— 但标签照样列出, 用户要能看到全貌并且
        随时切回来, 而不是标签随分类忽隐忽现。

        作用域刻意不含 tag_ids: 交集筛选下被选中的维度不能过滤自己的 facet, 否则
        选中第一个标签之后其余标签的计数会退化成交集, 用户没法再叠加第二个。

        count 复用 _selection, 与列表共享同一份作用域定义 (含递归子孙分类), 侧栏
        计数因此不会和列表条数各说各话。total 仍由 tags() 给出并保持全库口径 ——
        删除标签是全库操作, 确认框必须报全库影响面。
        """

        sql, args = self._selection(
            q="",
            project_id=project_id,
            collection_ids=collection_ids,
            tag_ids=(),
            without_collection=without_collection,
            without_project=without_project,
        )
        if recent_only:
            sql = _recent_window(sql, args)
        with closing(connect(self.database, self.changes)) as c, c:
            scoped = {
                str(row["tag_id"]): int(row["count"])
                for row in c.execute(
                    "SELECT matched.tag_id, count(DISTINCT matched.literature_id) count "
                    "FROM literature_item_tags matched WHERE matched.literature_id IN "
                    f"(SELECT DISTINCT i.id {sql}) GROUP BY matched.tag_id",
                    args,
                )
            }
        rows = []
        for entry in self.tags():
            entry["count"] = scoped.get(str(entry["id"]), 0)
            rows.append(entry)
        # Counts descend. tags() already returns created_at DESC, and list.sort is stable
        # (reverse=True does not flip equal items), so equal counts keep newer tags first.
        rows.sort(key=lambda row: row["count"], reverse=True)
        return rows

    def facet_counts(self, project_id: str = "") -> dict[str, tuple[tuple[Any, int], ...]]:
        """按 FACET_DIMENSIONS 聚合的维度计数, 覆盖作用域内的全部条目。

        刻意不复用 ``list()``: 那边带 LIMIT, 用它做聚合等于把 facet 悄悄限制在最新的
        一页里, 老条目的年份/类型/期刊根本不会出现。这里只复用 ``_selection`` 的作用域
        定义, 不接 LIMIT, 因此 facet 与列表条数始终同一口径。
        """

        sql, args = self._selection(
            q="",
            project_id=project_id,
            collection_ids=(),
            tag_ids=(),
            without_collection=False,
        )
        counts: dict[str, tuple[tuple[Any, int], ...]] = {}
        with closing(connect(self.database, self.changes)) as c, c:
            for dimension, (expression, tiebreak) in FACET_DIMENSIONS.items():
                # Same approach as _recent_window: _selection does not always include WHERE.
                scoped = sql + (" AND " if " WHERE " in sql else " WHERE ")
                rows = c.execute(
                    f"SELECT {expression} value, count(DISTINCT i.id) count {scoped} "
                    f"{expression} IS NOT NULL GROUP BY value "
                    f"ORDER BY count {SORT_DESCENDING}, value {tiebreak}",
                    args,
                ).fetchall()
                counts[dimension] = tuple((row["value"], int(row["count"])) for row in rows)
        return counts

    def create_collection(
        self, name: str, parent_id: str | None = None, project_id: str = ""
    ) -> dict[str, Any]:
        key = str(uuid.uuid4())
        scope = _collection_scope(project_id)
        with closing(connect(self.database, self.changes)) as c, c:
            if parent_id is not None:
                parent = c.execute(
                    "SELECT id FROM literature_collections "
                    "WHERE (id=? OR name=?) AND project_id IS ?",
                    (parent_id, parent_id, scope),
                ).fetchone()
                if parent is None:
                    raise LiteratureError(LIBRARY_INVALID)
                parent_id = str(parent[0])
            c.execute(
                "INSERT INTO literature_collections "
                "(id,name,project_id,parent_id,created_at) VALUES(?,?,?,?,?)",
                (key, name, scope, parent_id, time.time()),
            )
        return {
            "id": key,
            "name": name,
            "project_id": scope,
            "parent_id": parent_id,
            "count": 0,
        }

    def rename_collection(self, key: str, name: str, project_id: str = "") -> dict[str, Any]:
        return self.update_collection(key, {"name": name}, project_id)

    def update_collection(
        self, key: str, changes: dict[str, Any], project_id: str = ""
    ) -> dict[str, Any]:
        with closing(connect(self.database, self.changes)) as c, c:
            c.execute("BEGIN IMMEDIATE")
            scope = _collection_scope(project_id)
            row = c.execute(
                "SELECT * FROM literature_collections WHERE (id=? OR name=?) AND project_id IS ?",
                (key, key, scope),
            ).fetchone()
            if row is None:
                raise LiteratureError(COLLECTION_NOT_FOUND)
            name = changes.get("name", row["name"])
            if not isinstance(name, str) or not name.strip():
                raise LiteratureError(COLLECTION_NAME_REQUIRED)
            parent_id = changes.get("parent_id", row["parent_id"])
            if parent_id is not None:
                if not isinstance(parent_id, str):
                    raise LiteratureError(COLLECTION_PARENT_INVALID)
                parent = c.execute(
                    "SELECT id FROM literature_collections WHERE id=? AND project_id IS ?",
                    (parent_id, scope),
                ).fetchone()
                if parent is None:
                    raise LiteratureError(COLLECTION_PARENT_INVALID)
                cycle = c.execute(
                    "WITH RECURSIVE subtree(id) AS ("
                    "SELECT id FROM literature_collections WHERE id=? "
                    "UNION SELECT child.id FROM literature_collections child "
                    "JOIN subtree ON child.parent_id=subtree.id"
                    ") SELECT id FROM subtree WHERE id=?",
                    (row["id"], parent_id),
                ).fetchone()
                if cycle is not None:
                    raise LiteratureError(COLLECTION_CYCLE)
            c.execute(
                "UPDATE literature_collections SET name=?,parent_id=? WHERE id=?",
                (name.strip(), parent_id, row["id"]),
            )
            updated = c.execute(
                "SELECT c.*,count(x.literature_id) count "
                "FROM literature_collections c "
                "LEFT JOIN literature_collection_items x ON x.collection_id=c.id "
                "WHERE c.id=? GROUP BY c.id",
                (row["id"],),
            ).fetchone()
            return dict(updated)

    def create_tag(self, name: str, color: str = "") -> dict[str, Any]:
        key = str(uuid.uuid4())
        with closing(connect(self.database, self.changes)) as c, c:
            c.execute(
                "INSERT OR IGNORE INTO literature_tags VALUES(?,?,?,?)",
                (key, name, color, time.time()),
            )
            row = c.execute(
                "SELECT t.id,t.name,t.color,count(x.literature_id) count "
                "FROM literature_tags t LEFT JOIN literature_item_tags x ON x.tag_id=t.id "
                "WHERE t.name=? GROUP BY t.id",
                (name,),
            ).fetchone()
        if row is None:
            raise LiteratureError(LIBRARY_INVALID)
        return dict(row)

    def delete_collection(self, key: str, project_id: str = "") -> dict[str, int]:
        with closing(connect(self.database, self.changes)) as c, c:
            scope = _collection_scope(project_id)
            row = c.execute(
                "SELECT id FROM literature_collections WHERE (id=? OR name=?) AND project_id IS ?",
                (key, key, scope),
            ).fetchone()
            if row is None:
                return {"collections": 0, "memberships": 0}
            collection_id = str(row[0])
            descendants = c.execute(
                "WITH RECURSIVE subtree(id,depth) AS ("
                "SELECT id,0 FROM literature_collections WHERE id=? AND project_id IS ? "
                "UNION ALL "
                "SELECT child.id,subtree.depth+1 FROM literature_collections child "
                "JOIN subtree ON child.parent_id=subtree.id WHERE child.project_id IS ?"
                ") SELECT id,depth FROM subtree ORDER BY depth DESC",
                (collection_id, scope, scope),
            ).fetchall()
            identifiers = tuple(str(entry["id"]) for entry in descendants)
            placeholders = ",".join("?" for _ in identifiers)
            memberships = int(
                c.execute(
                    f"SELECT count(*) FROM literature_collection_items "
                    f"WHERE collection_id IN ({placeholders})",
                    identifiers,
                ).fetchone()[0]
            )
            c.executemany(
                "DELETE FROM literature_collections WHERE id=?",
                ((identifier,) for identifier in identifiers),
            )
            return {"collections": len(identifiers), "memberships": memberships}

    def delete_tag(self, key: str) -> dict[str, int]:
        with closing(connect(self.database, self.changes)) as c, c:
            row = c.execute(
                "SELECT id FROM literature_tags WHERE id=? OR name=?", (key, key)
            ).fetchone()
            if row is None:
                return {"tags": 0, "memberships": 0}
            tag_id = str(row[0])
            memberships = int(
                c.execute(
                    "SELECT count(*) FROM literature_item_tags WHERE tag_id=?", (tag_id,)
                ).fetchone()[0]
            )
            c.execute("DELETE FROM literature_tags WHERE id=?", (tag_id,))
            return {"tags": 1, "memberships": memberships}

    def projects(self, key: str) -> tuple[str, ...]:
        with closing(connect(self.database, self.changes)) as c, c:
            return tuple(
                row[0]
                for row in c.execute(
                    "SELECT project_id FROM literature_projects WHERE literature_id=? ORDER BY project_id",
                    (key,),
                )
            )

    def project_collections(
        self, literature_id: str, project_id: str = ""
    ) -> tuple[dict[str, Any], ...]:
        with closing(connect(self.database, self.changes)) as connection, connection:
            scope = _collection_scope(project_id)
            return tuple(
                dict(row)
                for row in connection.execute(
                    "SELECT c.*,0 count FROM literature_collections c "
                    "JOIN literature_collection_items i ON i.collection_id=c.id "
                    "WHERE i.literature_id=? AND "
                    + ("c.project_id=?" if project_id else "c.project_id IS NOT NULL")
                    + " "
                    "ORDER BY c.created_at,c.name",
                    (literature_id, scope) if project_id else (literature_id,),
                )
            )

    def replace_project_collections(
        self, literature_id: str, project_id: str, collection_ids: tuple[str, ...]
    ) -> None:
        unique_ids = tuple(dict.fromkeys(collection_ids))
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            valid_ids: set[str] = set()
            if unique_ids:
                placeholders = ",".join("?" for _ in unique_ids)
                valid_ids = {
                    str(row[0])
                    for row in connection.execute(
                        "SELECT id FROM literature_collections "
                        f"WHERE id IN ({placeholders}) AND "
                        + ("project_id=?" if project_id else "project_id IS NOT NULL"),
                        (*unique_ids, project_id) if project_id else unique_ids,
                    )
                }
            if valid_ids != set(unique_ids):
                raise LiteratureError(LIBRARY_INVALID)
            connection.execute(
                "DELETE FROM literature_collection_items WHERE literature_id=? "
                "AND collection_id IN (SELECT id FROM literature_collections "
                + ("WHERE project_id=?)" if project_id else "WHERE project_id IS NOT NULL)"),
                (literature_id, project_id) if project_id else (literature_id,),
            )
            connection.executemany(
                "INSERT INTO literature_collection_items(collection_id,literature_id) VALUES(?,?)",
                ((collection_id, literature_id) for collection_id in unique_ids),
            )

    def replace_projects(self, literature_id: str, project_ids: tuple[str, ...]) -> None:
        """Replace one item's project memberships without persisting project metadata."""

        unique_ids = tuple(dict.fromkeys(project_ids))
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            if (
                connection.execute(
                    "SELECT 1 FROM literature_items WHERE id=?", (literature_id,)
                ).fetchone()
                is None
            ):
                raise LiteratureError(LIBRARY_INVALID)
            previous = {
                str(row[0])
                for row in connection.execute(
                    "SELECT project_id FROM literature_projects WHERE literature_id=?",
                    (literature_id,),
                )
            }
            connection.executemany(
                "DELETE FROM literature_projects WHERE literature_id=? AND project_id=?",
                ((literature_id, project_id) for project_id in previous.difference(unique_ids)),
            )
            linked_at = time.time()
            connection.executemany(
                "INSERT INTO literature_projects(project_id,literature_id,created_at) "
                "VALUES(?,?,?)",
                (
                    (project_id, literature_id, linked_at)
                    for project_id in unique_ids
                    if project_id not in previous
                ),
            )

    def associate(
        self,
        literature_ids: tuple[str, ...],
        *,
        project_id: str = "",
        collection_ids: tuple[str, ...] = (),
        tag_ids: tuple[str, ...] = (),
    ) -> tuple[str, ...]:
        """Add existing relationships without replacing an item's other memberships."""

        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            existing = (
                {
                    str(row[0])
                    for row in connection.execute(
                        f"SELECT id FROM literature_items WHERE id IN ({','.join('?' for _ in literature_ids)})",
                        literature_ids,
                    )
                }
                if literature_ids
                else set()
            )
            scope = _collection_scope(project_id)
            valid_collections = (
                {
                    str(row[0])
                    for row in connection.execute(
                        f"SELECT id FROM literature_collections WHERE id IN ({','.join('?' for _ in collection_ids)}) AND project_id IS ?",
                        (*collection_ids, scope),
                    )
                }
                if collection_ids
                else set()
            )
            valid_tags = (
                {
                    str(row[0])
                    for row in connection.execute(
                        f"SELECT id FROM literature_tags WHERE id IN ({','.join('?' for _ in tag_ids)})",
                        tag_ids,
                    )
                }
                if tag_ids
                else set()
            )
            if valid_collections != set(collection_ids) or valid_tags != set(tag_ids):
                raise LiteratureError(LIBRARY_INVALID)
            now = time.time()
            if project_id:
                connection.executemany(
                    "INSERT OR IGNORE INTO literature_projects VALUES(?,?,?)",
                    ((project_id, identifier, now) for identifier in existing),
                )
            connection.executemany(
                "INSERT OR IGNORE INTO literature_collection_items VALUES(?,?)",
                (
                    (collection_id, identifier)
                    for identifier in existing
                    for collection_id in valid_collections
                ),
            )
            connection.executemany(
                "INSERT OR IGNORE INTO literature_item_tags VALUES(?,?)",
                ((identifier, tag_id) for identifier in existing for tag_id in valid_tags),
            )
            return tuple(identifier for identifier in literature_ids if identifier in existing)

    def link_project(
        self,
        identifiers: tuple[str, ...],
        project_id: str,
        collection_ids: tuple[str, ...] = (),
    ) -> tuple[tuple[str, ...], tuple[str, ...]]:
        """Associate existing catalogue items with one validated project atomically.

        ``collection_ids`` 是该项目下的分类。入项目与落分类必须在同一个事务里写完:
        分成两步时, 分类校验失败会把文献留在项目根上, 而调用方看到的是整体失败。
        分类按项目作用域校验, 别的项目 (或全局「我的分类」) 的 id 一律拒绝。
        """

        ordered = tuple(dict.fromkeys(identifiers))
        if not ordered:
            return (), ()
        unique_collections = tuple(dict.fromkeys(collection_ids))
        placeholders = ",".join("?" for _ in ordered)
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            existing = {
                str(row[0])
                for row in connection.execute(
                    f"SELECT id FROM literature_items WHERE id IN ({placeholders})",
                    ordered,
                )
            }
            if unique_collections:
                scope = _collection_scope(project_id)
                collection_placeholders = ",".join("?" for _ in unique_collections)
                valid_collections = {
                    str(row[0])
                    for row in connection.execute(
                        "SELECT id FROM literature_collections "
                        f"WHERE id IN ({collection_placeholders}) AND project_id IS ?",
                        (*unique_collections, scope),
                    )
                }
                if valid_collections != set(unique_collections):
                    raise LiteratureError(LIBRARY_INVALID)
            succeeded = tuple(identifier for identifier in ordered if identifier in existing)
            linked_at = time.time()
            connection.executemany(
                "INSERT OR IGNORE INTO literature_projects VALUES(?,?,?)",
                ((project_id, identifier, linked_at) for identifier in succeeded),
            )
            connection.executemany(
                "INSERT OR IGNORE INTO literature_collection_items VALUES(?,?)",
                (
                    (collection_id, identifier)
                    for identifier in succeeded
                    for collection_id in unique_collections
                ),
            )
        failed = tuple(identifier for identifier in ordered if identifier not in existing)
        return succeeded, failed

    def unlink_project(self, identifiers: tuple[str, ...], project_id: str) -> tuple[str, ...]:
        """Remove project-local classifications and membership without deleting literature."""

        ordered = tuple(dict.fromkeys(identifiers))
        if not ordered:
            return ()
        placeholders = ",".join("?" for _ in ordered)
        with closing(connect(self.database, self.changes)) as connection, connection:
            linked = tuple(
                str(row[0])
                for row in connection.execute(
                    "SELECT literature_id FROM literature_projects "
                    f"WHERE project_id=? AND literature_id IN ({placeholders})",
                    (project_id, *ordered),
                )
            )
            if not linked:
                return ()
            linked_placeholders = ",".join("?" for _ in linked)
            connection.execute(
                "DELETE FROM literature_collection_items "
                f"WHERE literature_id IN ({linked_placeholders}) "
                "AND collection_id IN (SELECT id FROM literature_collections "
                "WHERE project_id=?)",
                (*linked, project_id),
            )
            connection.execute(
                "DELETE FROM literature_projects "
                f"WHERE project_id=? AND literature_id IN ({linked_placeholders})",
                (project_id, *linked),
            )
        linked_set = set(linked)
        return tuple(identifier for identifier in ordered if identifier in linked_set)

    def view(
        self, project_id: str = "", connection: sqlite3.Connection | None = None
    ) -> LiteratureView:
        if connection is None:
            with closing(connect(self.database, self.changes)) as current, current:
                return self.view(project_id, current)
        sql, args = self._selection(
            project_id=project_id, q="", collection_ids=(), tag_ids=(), without_collection=False
        )
        items = tuple(
            self._item(connection, row, project_id)
            for row in connection.execute(f"SELECT DISTINCT i.* {sql} ORDER BY i.created_at", args)
        )
        collections = tuple(
            self._collection_row(row)
            for row in connection.execute(
                "SELECT c.*,parent.name parent_name,count(x.literature_id) count "
                "FROM literature_collections c "
                "LEFT JOIN literature_collections parent ON parent.id=c.parent_id "
                "LEFT JOIN literature_collection_items x ON x.collection_id=c.id "
                "WHERE c.project_id IS ? GROUP BY c.id",
                (_collection_scope(project_id),),
            )
        )
        return LiteratureView(items=items, collections=collections)

    def replace_view(
        self, view: LiteratureView, project_id: str, connection: sqlite3.Connection
    ) -> None:
        decode(encode(view))
        self._replace_collections(
            connection,
            view.collections,
            project_id=project_id,
        )
        if project_id:
            connection.execute("DELETE FROM literature_projects WHERE project_id=?", (project_id,))
            for item in view.items:
                self._save(connection, item, project_id)
            return
        retained = {item.id for item in view.items}
        for row in connection.execute("SELECT id FROM literature_items").fetchall():
            if row[0] not in retained:
                connection.execute("DELETE FROM literature_items WHERE id=?", (row[0],))
        for item in view.items:
            self._save(connection, item, "")

    def replace(self, view: LiteratureView, project_id: str = "") -> None:
        with closing(connect(self.database, self.changes)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            self.replace_view(view, project_id, connection)

    @staticmethod
    def _replace_collections(
        connection: sqlite3.Connection,
        collections: tuple[LiteratureCollection, ...],
        *,
        project_id: str,
    ) -> None:
        now = time.time()
        scope = _collection_scope(project_id)
        existing = {
            row["name"]: row["id"]
            for row in connection.execute(
                "SELECT id,name FROM literature_collections WHERE project_id IS ?", (scope,)
            )
        }
        identifiers: dict[str, str] = {}
        for entry in collections:
            identifier = existing.get(entry.name) or entry.id or str(uuid.uuid4())
            identifiers[entry.name] = identifier
            connection.execute(
                "INSERT OR IGNORE INTO literature_collections"
                "(id,name,project_id,parent_id,created_at) VALUES(?,?,?,NULL,?)",
                (identifier, entry.name, scope, now),
            )
        if identifiers:
            placeholders = ",".join("?" for _ in identifiers)
            connection.execute(
                f"UPDATE literature_collections SET parent_id=NULL WHERE id IN ({placeholders})",
                tuple(identifiers.values()),
            )
        for entry in collections:
            parent_id = identifiers.get(entry.parent)
            if entry.parent and parent_id is None:
                parent = connection.execute(
                    "SELECT id FROM literature_collections WHERE id=? AND project_id IS ?",
                    (entry.parent, scope),
                ).fetchone()
                parent_id = parent[0] if parent else None
            connection.execute(
                "UPDATE literature_collections SET parent_id=? WHERE id=?",
                (parent_id, identifiers[entry.name]),
            )
        retained = tuple(identifiers.values())
        if retained:
            placeholders = ",".join("?" for _ in retained)
            connection.execute(
                f"DELETE FROM literature_collections WHERE project_id IS ? "
                f"AND id NOT IN ({placeholders})",
                (scope, *retained),
            )
        else:
            connection.execute("DELETE FROM literature_collections WHERE project_id IS ?", (scope,))

    def _item_by_id(self, c: sqlite3.Connection, key: str, project_id: str) -> LiteratureItem:
        row = c.execute("SELECT * FROM literature_items WHERE id=?", (key,)).fetchone()
        if row is None:
            raise LiteratureError(LIBRARY_INVALID)
        return self._item(c, row, project_id)

    @staticmethod
    def _item(c: sqlite3.Connection, r: sqlite3.Row, project_id: str) -> LiteratureItem:
        tags = tuple(
            x[0]
            for x in c.execute(
                "SELECT t.name FROM literature_tags t JOIN literature_item_tags x ON x.tag_id=t.id WHERE x.literature_id=?",
                (r["id"],),
            )
        )
        cols = tuple(
            x[0]
            for x in c.execute(
                "SELECT q.name FROM literature_collections q "
                "JOIN literature_collection_items x ON x.collection_id=q.id "
                "WHERE x.literature_id=? AND q.project_id IS ?",
                (r["id"], _collection_scope(project_id)),
            )
        )
        notes = LiteratureRepository._notes(c, str(r["id"]))
        return LiteratureItem(
            id=r["id"],
            title=r["title"],
            authors=r["authors"],
            journal=r["publication"],
            venue=r["publication"],
            year=r["year"],
            fulltext=FulltextStatus(r["fulltext"]),
            pubtype=PublicationType(r["bib_type"]),
            item_type=r["item_type"],
            citation_key=r["citation_key"],
            subtitle=r["subtitle"],
            published_date=r["published_date"],
            abstract=r["abstract"],
            doi=r["doi"],
            arxiv=r["arxiv"],
            isbn=r["isbn"],
            url=r["url"],
            volume=r["volume"],
            number=r["number"],
            pages=r["pages"],
            publisher=r["publisher"],
            address=r["address"],
            tags=tags,
            collections=cols,
            collection=cols[0] if cols else "",
            added_at=r["created_at"],
            updated_at=r["updated_at"],
            version=r["version"],
            has_pdf=(
                c.execute(
                    "SELECT 1 FROM literature_attachments WHERE literature_id=? "
                    "AND media_type=? LIMIT 1",
                    (r["id"], PDF_MEDIA_TYPE),
                ).fetchone()
                is not None
            ),
            notes=notes,
        )

    @staticmethod
    def _notes(c: sqlite3.Connection, literature_id: str) -> tuple[LiteratureNote, ...]:
        return tuple(
            LiteratureRepository._note_row(row)
            for row in c.execute(
                "SELECT * FROM literature_notes WHERE literature_id=? "
                "ORDER BY position,created_at,id",
                (literature_id,),
            )
        )

    @staticmethod
    def _note_row(row: sqlite3.Row) -> LiteratureNote:
        return LiteratureNote(
            id=str(row["id"]),
            text=str(row["text"]),
            created_at=float(row["created_at"]),
            title=str(row["title"]),
            updated_at=float(row["updated_at"]),
            version=int(row["version"]),
            position=int(row["position"]),
            provenance=json.loads(row["provenance"]) if row["provenance"] is not None else None,
        )

    @staticmethod
    def _collection_row(row: sqlite3.Row) -> LiteratureCollection:
        return LiteratureCollection(
            id=row["id"],
            name=row["name"],
            parent=row["parent_name"] or "",
            count=row["count"],
            project_id=row["project_id"],
        )

    @classmethod
    def inspect_rows(cls, connection: sqlite3.Connection) -> None:
        """Read library records without opening attachments or changing membership."""
        for row in connection.execute("SELECT * FROM literature_items"):
            cls._item(connection, row, "")
        for row in connection.execute("SELECT * FROM literature_notes"):
            cls._note_row(row)
        for row in connection.execute("SELECT * FROM literature_attachments"):
            cls._attachment_row(row)
        for row in connection.execute(
            "SELECT c.*,parent.name parent_name,count(x.literature_id) count "
            "FROM literature_collections c "
            "LEFT JOIN literature_collections parent ON parent.id=c.parent_id "
            "LEFT JOIN literature_collection_items x ON x.collection_id=c.id GROUP BY c.id"
        ):
            cls._collection_row(row)
        # These membership and tag APIs expose SQLite values directly. Decode
        # every row, including members absent from an item's scoped join.
        for table in (
            "literature_tags",
            "literature_item_tags",
            "literature_projects",
            "literature_collection_items",
        ):
            for row in connection.execute(f"SELECT * FROM {table}"):
                dict(row)


def load_library(project_id: str = "", database: Path | str | None = None) -> LiteratureView:
    repository = LiteratureRepository(database) if database is not None else LiteratureRepository()
    return repository.view(project_id)


def save_library(project_id: str, view: LiteratureView) -> None:
    with edit_library(project_id) as edit:
        edit.view = view


@dataclass
class LibraryEdit:
    view: LiteratureView
    connection: sqlite3.Connection


@contextmanager
def edit_library(project_id: str = "", database: Path | str | None = None) -> Iterator[LibraryEdit]:
    repository = LiteratureRepository(database) if database is not None else LiteratureRepository()
    connection = connect(repository.database)
    try:
        connection.execute("BEGIN IMMEDIATE")
        edit = LibraryEdit(repository.view(project_id, connection), connection)
        yield edit
        repository.replace_view(edit.view, project_id, connection)
        connection.commit()
    except LiteratureError:
        connection.rollback()
        raise
    except (sqlite3.Error, OSError) as error:
        connection.rollback()
        raise LiteratureError(LIBRARY_UNAVAILABLE) from error
    except BaseException:
        connection.rollback()
        raise
    finally:
        connection.close()
