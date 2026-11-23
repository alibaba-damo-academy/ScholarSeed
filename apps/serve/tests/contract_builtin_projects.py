"""A literature project keeps its registered identity across sessions and rename."""

import asyncio
import json
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from service.content.api.routes import register_content_routes
from service.content.persistence.catalog import ContentCatalog
from service.content.service.builtins import BuiltinProjects
from service.content.service.port import ContentService, ProjectRegistry
from service.literature.api.catalogue import project_names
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
                plan = content.plan_project_creation(command.name)
                operation = plan.project_id
                catalog.accept_operation(
                    operation,
                    owner,
                    json.dumps({"kind": "CreateProject", "parameters": asdict(command)}),
                    limit=10,
                    retention=3600,
                )
                catalog.start_operation(operation)
                catalog.begin_project_creation(operation, plan)
                Path(plan.dir_root).mkdir()
                catalog.record_project_creation_identity(operation, "test-directory")
                result = content.commit_project_creation(plan, operation_id=operation)
                self.assertNotIn(result.id, project_names(content, listed_only=True))
                return asdict(result)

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
            ordinary = content.create_project("Ordinary")
            content.rename_project(ordinary.id, "论文发现")
            self.assertEqual(project_names(content, listed_only=True), {ordinary.id: "论文发现"})
            app = FastAPI()
            app.state.content = content
            register_content_routes(app)
            with TestClient(app) as client:
                for query in ("", "?includeArchived=true"):
                    listing = client.get(f"/api/content/projects{query}").json()
                    self.assertEqual([item["id"] for item in listing["projects"]], [ordinary.id])
                    self.assertEqual(
                        {item["role"]: item["root"] for item in listing["sessionProjects"]},
                        {literature.value: str(first), discovery.value: str(discovery_path)},
                    )
            self.assertTrue(first.is_dir())
            await projects.aclose()


if __name__ == "__main__":
    unittest.main()
