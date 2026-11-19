"""Stable product-owned project roles, independent of editable display names."""

from __future__ import annotations

import asyncio
from pathlib import Path

from service.content.domain.model import ContentError
from service.content.service.operations import CreateProject

LITERATURE_PROJECT_ROLE = "literature-overview"
LITERATURE_PROJECT_NAME = "文献全览"


class BuiltinProjects:
    def __init__(self, catalog, content, operations):
        self.catalog, self.content, self.operations = catalog, content, operations
        self.lock = asyncio.Lock()
        self.pending: asyncio.Task[Path] | None = None

    async def literature(self, owner: str) -> Path:
        async with self.lock:
            project_id = self.catalog.named_project(LITERATURE_PROJECT_ROLE)
            if project_id:
                # A missing/unavailable project is not silently replaced with an empty library.
                project = self.content.project(project_id)
                if not project.available:
                    raise ContentError("project_unavailable")
                return Path(project.root)
            if self.pending is None or (
                self.pending.done() and self.pending.exception() is not None
            ):
                self.pending = asyncio.create_task(self._create(owner), name="literature-project")
            pending = self.pending
        return await asyncio.shield(pending)

    async def _create(self, owner: str) -> Path:
        result = await self.operations.execute(owner, CreateProject(LITERATURE_PROJECT_NAME))
        project_id = str(result["id"])
        self.catalog.name_project(LITERATURE_PROJECT_ROLE, project_id)
        return Path(self.content.project(project_id).root)

    async def aclose(self) -> None:
        if self.pending is not None:
            await asyncio.gather(self.pending, return_exceptions=True)
