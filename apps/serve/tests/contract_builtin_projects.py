"""A literature project keeps its registered identity across sessions and rename."""

import asyncio
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace

from service.content.persistence.catalog import ContentCatalog
from service.content.service.builtins import BuiltinProjects
from service.content.service.port import ContentService, ProjectRegistry
from service.platform.activity import Activities
from service.platform.content import BuiltinProjectRole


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
            literature = BuiltinProjectRole.LITERATURE
            discovery = BuiltinProjectRole.DISCOVERY
            self.assertIsNone(projects.lookup(discovery))
            cancelled = asyncio.create_task(projects.ensure("local", literature))
            await started.wait()
            cancelled.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await cancelled
            finish.set()
            first, second, discovery_path, discovery_again = await asyncio.gather(
                projects.ensure("local", literature),
                projects.ensure("local", literature),
                projects.ensure("local", discovery),
                projects.ensure("local", discovery),
            )
            self.assertEqual(first, second)
            self.assertEqual(discovery_path, discovery_again)
            self.assertNotEqual(first, discovery_path)
            self.assertEqual([cmd.name for cmd in calls], ["文献全览", "论文发现"])
            for role in (literature, discovery):
                content.rename_project(catalog.named_project(role.value), f"Renamed {role.value}")
            restarted = BuiltinProjects(ContentCatalog(catalog.path), content, operations)
            self.assertEqual(await restarted.ensure("local", literature), first)
            self.assertEqual(await restarted.ensure("local", discovery), discovery_path)
            self.assertEqual(len(calls), 2)
            self.assertTrue(first.is_dir())
            await projects.aclose()


if __name__ == "__main__":
    unittest.main()
