"""A literature project keeps its registered identity across sessions and rename."""

import asyncio
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace

from service.content.persistence.catalog import ContentCatalog
from service.content.service.builtins import LITERATURE_PROJECT_ROLE, BuiltinProjects
from service.content.service.port import ContentService, ProjectRegistry
from service.platform.activity import Activities


class BuiltinProjectTest(unittest.IsolatedAsyncioTestCase):
    async def test_concurrent_creation_restart_and_rename_share_project(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            workspace = root / "workspace"
            workspace.mkdir()
            catalog = ContentCatalog(root / "content.sqlite3")
            content = ContentService(
                ProjectRegistry(str(workspace), catalog), catalog, activities=Activities()
            )
            calls = []
            started, finish = asyncio.Event(), asyncio.Event()

            async def execute(owner, command):
                calls.append(command)
                started.set()
                await finish.wait()
                return asdict(content.create_project(command.name))

            operations = SimpleNamespace(execute=execute)
            projects = BuiltinProjects(catalog, content, operations)
            cancelled = asyncio.create_task(projects.literature("local"))
            await started.wait()
            cancelled.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await cancelled
            finish.set()
            first, second = await asyncio.gather(
                projects.literature("local"), projects.literature("local")
            )
            self.assertEqual(first, second)
            self.assertEqual(len(calls), 1)
            identity = catalog.named_project(LITERATURE_PROJECT_ROLE)
            content.rename_project(identity, "Renamed by the user")
            restarted = BuiltinProjects(ContentCatalog(catalog.path), content, operations)
            self.assertEqual(await restarted.literature("local"), first)
            self.assertEqual(len(calls), 1)
            self.assertTrue(first.is_dir())
            await projects.aclose()


if __name__ == "__main__":
    unittest.main()
