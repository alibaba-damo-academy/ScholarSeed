from __future__ import annotations

import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path, PureWindowsPath
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
ADAPTER_PATH = ROOT / "skills/community/precise-literature-search/modules/paid-download/adapter.py"
ADAPTER_SPEC = importlib.util.spec_from_file_location("paid_downloader_contract", ADAPTER_PATH)
adapter = importlib.util.module_from_spec(ADAPTER_SPEC)
ADAPTER_SPEC.loader.exec_module(adapter)


class DownloaderResolutionTests(unittest.TestCase):
    def test_vendor_windows_budget_checks_only_native_input_and_scratch_paths(self):
        root = PureWindowsPath("C:/work")
        storage = root / "library"
        report = root / "scratch" / "report"
        long_attempt = root / ("a" * 235)
        with mock.patch.object(adapter, "WINDOWS", True):
            adapter.ensure_paper_dl_paths_fit_budget(storage, long_attempt)
            adapter.ensure_paper_dl_paths_fit_budget(storage, long_attempt, report_dir=report)
            with self.assertRaisesRegex(ValueError, adapter.LONG_PATH_STATE):
                adapter.ensure_paper_dl_paths_fit_budget(storage, long_attempt / "overflow")
            with self.assertRaisesRegex(ValueError, adapter.LONG_PATH_STATE):
                adapter.ensure_paper_dl_paths_fit_budget(storage, root / ("📄" * 125))
            with self.assertRaisesRegex(ValueError, adapter.LONG_PATH_STATE):
                adapter.ensure_paper_dl_paths_fit_budget(
                    storage, root / "attempt", report_dir=root / ("r" * 235)
                )

    def test_batch_deadline_includes_finalization_without_extending_user_deadline(self):
        self.assertEqual(adapter.batch_timeout_seconds(120, 1), 300)
        self.assertEqual(adapter.batch_timeout_seconds(120, 3), 480)
        with mock.patch.dict(os.environ, {"PAPER_DL_BATCH_TIMEOUT": "0.5"}):
            self.assertEqual(adapter.batch_timeout_seconds(120, 3), 0.5)
        for value in ("0", "-1", "nan", "inf", "invalid"):
            with (
                self.subTest(value=value),
                mock.patch.dict(os.environ, {"PAPER_DL_BATCH_TIMEOUT": value}),
            ):
                with self.assertRaisesRegex(ValueError, "positive number"):
                    adapter.batch_timeout_seconds(120, 3)

    def test_vendor_original_keeps_distinct_doi_suffixes_separate(self):
        plain = {"identifier": {"original": "10.1000/article", "value": "10.1000/article"}}
        slashed = {"identifier": {"original": "10.1000/article/", "value": "10.1000/article/"}}
        changed = {"identifier": {"original": "10.1000/article/", "value": "10.1000/article"}}
        legacy = {"identifier": {"value": "10.1000/old"}}
        for rows in ([plain, slashed, legacy], [legacy, slashed, plain]):
            index = adapter.report_by_input(rows)
            self.assertIs(index["10.1000/article"], plain)
            self.assertIs(index["10.1000/article/"], slashed)
            self.assertIs(index["10.1000/old"], legacy)
        self.assertNotIn("10.1000/article", adapter.report_by_input([slashed]))
        self.assertEqual(adapter.report_by_input([changed]), {})
        self.assertIs(adapter.report_by_input([plain, changed])["10.1000/article"], plain)
        for raw in ("doi:10.1000/ARTICLE/", "https://doi.org/10.1000/article/"):
            self.assertEqual(adapter.paper_identifier({"doi": raw}), "10.1000/article/")

    def test_resolver_url_excludes_its_query_but_bare_doi_and_publisher_urls_do_not(self):
        link = "https://doi.org/10.1000/ARTICLE?utm_source=scholar#top"
        expected = "10.1000/article"
        row = {"identifier": {"original": link, "value": expected}}
        self.assertEqual(adapter.paper_identifier({"doi": link}), expected)
        query_key = adapter.normalize_identifier(adapter.paper_identifier({"url": link}))
        self.assertIs(adapter.report_by_input([row])[query_key], row)
        changed = {
            "identifier": {"original": link.replace("ARTICLE?", "ARTICLE/?"), "value": expected}
        }
        self.assertEqual(adapter.report_by_input([changed]), {})
        self.assertEqual(adapter.normalize_identifier("10.1000/ID?part=1"), "10.1000/id?part=1")
        self.assertEqual(
            adapter.normalize_identifier("https://dx.doi.org/10.1000/ID;1?q"), "10.1000/id;1"
        )
        publisher = "https://journal.example/Content/ARTICLE?part=1"
        self.assertEqual(adapter.normalize_identifier(publisher), publisher)

    def test_paper_timeout_is_capped_at_two_minutes(self):
        for configured, expected in ((None, 120), ("600", 120), ("180", 120), ("30", 30)):
            environment = {} if configured is None else {"PAPER_DL_PAPER_TIMEOUT": configured}
            with (
                self.subTest(configured=configured),
                mock.patch.dict(os.environ, environment, clear=True),
            ):
                self.assertEqual(adapter.paper_timeout_seconds(), expected)

    def test_invalid_paper_timeout_is_rejected(self):
        for configured in ("0", "-1", "nan", "inf", "invalid"):
            with (
                self.subTest(configured=configured),
                mock.patch.dict(os.environ, {"PAPER_DL_PAPER_TIMEOUT": configured}),
            ):
                with self.assertRaisesRegex(ValueError, "positive number"):
                    adapter.paper_timeout_seconds()

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="paper-dl contract ")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name).resolve()
        self.environment = mock.patch.dict(os.environ, {}, clear=True)
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def test_optional_config_requires_a_file(self):
        self.assertIsNone(adapter._optional_file_env("PAPER_DL_CONFIG"))
        config = self.root / "paper-dl.yaml"
        config.write_text("zotero: false\n", encoding="utf-8")
        with mock.patch.dict(os.environ, {"PAPER_DL_CONFIG": str(config)}):
            self.assertEqual(adapter._optional_file_env("PAPER_DL_CONFIG"), config)
        for path in (self.root, self.root / "missing.yaml"):
            with (
                self.subTest(path=path),
                mock.patch.dict(os.environ, {"PAPER_DL_CONFIG": str(path)}),
            ):
                with self.assertRaisesRegex(ValueError, "does not name a file"):
                    adapter._optional_file_env("PAPER_DL_CONFIG")

    def test_product_uses_active_python_and_ignores_local_and_path_launchers(self):
        executable = adapter.venv_executable(self.root / ".venv", "paper-dl")
        executable.parent.mkdir(parents=True)
        executable.write_text("#!/missing/build/python\n", encoding="utf-8")
        with (
            mock.patch.dict(os.environ, {"SCHOLARSEED_PYTHON": sys.executable}),
            mock.patch.object(adapter, "SKILL_DIR", self.root),
            mock.patch.object(adapter.shutil, "which", return_value=str(executable)) as which,
            mock.patch.object(adapter, "find_spec", return_value=object()) as discover,
        ):
            self.assertEqual(
                adapter.resolve_paper_dl(),
                ([sys.executable, "-m", "paper_dl"], None, f"{sys.executable} -m paper_dl"),
            )
        discover.assert_called_once_with("paper_dl")
        which.assert_not_called()

    def test_missing_module_reports_dependency_without_external_fallback(self):
        with (
            mock.patch.dict(os.environ, {"SCHOLARSEED_PYTHON": sys.executable}),
            mock.patch.object(adapter, "find_spec", return_value=None),
            mock.patch.object(adapter.shutil, "which") as which,
            self.assertRaisesRegex(
                ValueError, "paper_dl.*not importable.*bundled runtime"
            ) as failure,
        ):
            adapter.resolve_paper_dl()
        self.assertIn("paper_fulltext_dl-0.1.3-py3-none-any.whl", str(failure.exception))
        which.assert_not_called()

    def test_explicit_executable_precedes_source_root_and_module_probe(self):
        executable = self.root / "external downloader.py"
        executable.touch()
        with (
            mock.patch.dict(
                os.environ,
                {
                    "PAPER_DL_EXECUTABLE": str(executable),
                    "PAPER_DL_ROOT": str(self.root / "invalid-source"),
                },
            ),
            mock.patch.object(adapter, "find_spec") as discover,
        ):
            self.assertEqual(
                adapter.resolve_paper_dl(),
                ([sys.executable, str(executable)], None, str(executable)),
            )
        discover.assert_not_called()

    def test_explicit_source_root_retains_its_own_environment(self):
        (self.root / "pyproject.toml").touch()
        executable = adapter.venv_executable(self.root / ".venv", "paper-dl")
        executable.parent.mkdir(parents=True)
        executable.touch()
        with (
            mock.patch.dict(os.environ, {"PAPER_DL_ROOT": str(self.root)}),
            mock.patch.object(adapter, "find_spec") as discover,
        ):
            self.assertEqual(
                adapter.resolve_paper_dl(),
                ([str(executable)], self.root, str(executable)),
            )
        discover.assert_not_called()

    def test_explicit_source_root_retains_uv_command(self):
        (self.root / "pyproject.toml").touch()
        executable = str(self.root / "uv")
        with (
            mock.patch.dict(os.environ, {"PAPER_DL_ROOT": str(self.root)}),
            mock.patch.object(adapter.shutil, "which", return_value=executable),
            mock.patch.object(adapter, "find_spec") as discover,
        ):
            self.assertEqual(
                adapter.resolve_paper_dl(),
                (
                    [executable, "run", "--project", str(self.root), "paper-dl"],
                    self.root,
                    f"uv project {self.root}",
                ),
            )
        discover.assert_not_called()

    def test_invalid_explicit_executable_does_not_fall_back(self):
        with (
            mock.patch.dict(os.environ, {"PAPER_DL_EXECUTABLE": str(self.root / "missing")}),
            mock.patch.object(adapter, "find_spec") as discover,
            self.assertRaisesRegex(ValueError, "PAPER_DL_EXECUTABLE does not name a file"),
        ):
            adapter.resolve_paper_dl()
        discover.assert_not_called()


if __name__ == "__main__":
    unittest.main()
