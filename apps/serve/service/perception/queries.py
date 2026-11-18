"""Principal- and project-scoped memory reads without rehearsal or extraction."""

from __future__ import annotations

from service.perception.service import MemoryService
from service.platform.queries import (
    PROJECT_REQUIRED,
    MemoryDetail,
    MemoryDetailResult,
    MemoryEvidenceResult,
    MemorySearch,
    MemorySearchResult,
    ProjectQueryError,
)

MEMORY_NOT_FOUND = "memory_not_found"
MEMORY_DISABLED = "memory_disabled"


class MemoryQueries:
    def __init__(self, service: MemoryService):
        self.service = service

    def selected(self, owner: str, project_id: str):
        if hasattr(self.service, "for_project"):
            if not self.service.mode_enabled(owner, "project"):
                raise ProjectQueryError(MEMORY_DISABLED)
            return self.service.for_project(project_id)
        return self.service

    def _source(self, owner: str, row: dict) -> dict:
        try:
            return self.service.source_status(
                owner, row["kind"], row["object_id"], row["project_id"]
            )
        except (ValueError, PermissionError, LookupError) as error:
            raise ProjectQueryError(MEMORY_NOT_FOUND) from error

    def search(self, owner: str, project_id: str, command: MemorySearch) -> MemorySearchResult:
        if not owner or not project_id:
            raise ProjectQueryError(PROJECT_REQUIRED)
        if not self.selected(owner, project_id).store.enabled(owner):
            raise ProjectQueryError(MEMORY_DISABLED)
        page = self.selected(owner, project_id).store.records(
            owner,
            project_id=project_id,
            before_id=command.before_id,
            limit=command.limit,
            query=command.query,
        )
        rows = []
        for row in page["records"]:
            if row["revision"] < 0:
                continue
            try:
                source = self._source(owner, row)
            except ProjectQueryError:
                continue
            rows.append({**row, "source": source, "title": source["title"]})
        return MemorySearchResult(records=rows, next_cursor=page["next_cursor"])

    def detail(self, owner: str, project_id: str, command: MemoryDetail) -> MemoryDetailResult:
        if not owner or not project_id:
            raise ProjectQueryError(PROJECT_REQUIRED)
        if not self.selected(owner, project_id).store.enabled(owner):
            raise ProjectQueryError(MEMORY_DISABLED)
        rows = self.selected(owner, project_id).store.records(
            owner, project_id=project_id, before_id=command.memory_id + 1, limit=1
        )["records"]
        if not rows or rows[0]["id"] != command.memory_id:
            raise ProjectQueryError(MEMORY_NOT_FOUND)
        row = rows[0]
        if row["revision"] < 0:
            raise ProjectQueryError(MEMORY_NOT_FOUND)
        source = self._source(owner, row)
        return MemoryDetailResult(record={**row, "source": source, "title": source["title"]})

    def evidence(self, owner: str, project_id: str, command: MemoryDetail) -> MemoryEvidenceResult:
        row = self.detail(owner, project_id, command).record
        events = self.selected(owner, project_id).store.evidence(owner, command.memory_id)
        if events is None:
            raise ProjectQueryError(MEMORY_NOT_FOUND)
        archives = self.selected(owner, project_id).store.archives(
            owner, row["kind"], row["object_id"], project_id
        )
        identifiers = set(row["evidence"])
        return MemoryEvidenceResult(
            events=events,
            archives=[entry for entry in archives if entry["event_id"] in identifiers],
            source=row["source"],
        )
