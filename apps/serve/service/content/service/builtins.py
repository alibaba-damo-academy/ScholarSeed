"""Stable product-owned project roles, independent of editable display names."""

from __future__ import annotations

import asyncio
from pathlib import Path

from service.content.domain.model import ContentError
from service.content.service.operations import CreateProject
from service.platform.content import BuiltinProjectRole

PROJECT_NAMES = {
    BuiltinProjectRole.LITERATURE: "文献全览",
    BuiltinProjectRole.DISCOVERY: "论文发现",
}


class BuiltinProjects:
    def __init__(self, catalog, content, operations):
        self.catalog, self.content, self.operations = catalog, content, operations
        self.lock = asyncio.Lock()
        self.pending: dict[BuiltinProjectRole, asyncio.Task[Path]] = {}

    def lookup(self, role: BuiltinProjectRole) -> Path | None:
        project_id = self.catalog.named_project(role.value)
        if not project_id:
            return None
        project = self.content.project(project_id)
        if not project.available:
            raise ContentError("project_unavailable")
        return Path(project.root)

    async def ensure(self, owner: str, role: BuiltinProjectRole) -> Path:
        async with self.lock:
            existing = self.lookup(role)
            if existing is not None:
                return existing
            pending = self.pending.get(role)
            if pending is None or pending.done():
                pending = asyncio.create_task(self._create(owner, role), name=role.value)
                self.pending[role] = pending
        return await asyncio.shield(pending)

    async def _create(self, owner: str, role: BuiltinProjectRole) -> Path:
        result = await self.operations.execute(owner, CreateProject(PROJECT_NAMES[role]))
        project_id = str(result["id"])
        self.catalog.name_project(role.value, project_id)
        return Path(self.content.project(project_id).root)

    async def aclose(self) -> None:
        await asyncio.gather(*self.pending.values(), return_exceptions=True)
