"""Bundled tool access contracts; native Windows checks are not product acceptance."""

from __future__ import annotations

import asyncio
import ctypes
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from contextlib import ExitStack, closing
from ctypes import wintypes
from dataclasses import replace
from io import BytesIO
from pathlib import Path, PureWindowsPath
from unittest.mock import MagicMock, patch
from xml.etree.ElementTree import fromstring

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen.canvas import Canvas

from scholarseed_runtime.contract.sandbox import SandboxProbe
from service.platform import access, toolchain, windows
from service.platform.storage import (
    DIRECTORY_ACL_READ_ACCESS,
    DirectoryHandle,
    open_directory,
    remove_tree,
)
from service.platform.toolchain import (
    PROBE_LIBRARIES_CODE,
    PROBE_OUTPUT_LIMIT,
    PROBE_TEX_SOURCE,
    CompilerResources,
    ToolResource,
    ToolResources,
    _validate_probe_pdf,
    load_tool_resources,
    parse_tool_principal,
    parse_tool_resources,
)

RESOURCES = [
    {"kind": "launchers", "path": r"C:\Product\backend\bin"},
    {"kind": "python", "path": r"C:\Runtime\reviewed\python"},
    {"kind": "libraries", "path": r"C:\Product\backend\pylibs"},
]
PRINCIPAL = "S-1-5-21-1-2-3-1001"
OWNER = "S-1-5-21-1-2-3-1000"
TEST_DACL_PROTECTED = 0x1000
TEST_INHERITED_ACE = 0x10
TEST_BRIDGE_READ_DENY = 0x00120089


class ToolResourceContracts(unittest.TestCase):
    def test_shared_context_admission_rejects_foreign_owners_and_writers(self) -> None:
        valid = access.AccessSnapshot(
            OWNER,
            TEST_DACL_PROTECTED,
            (
                (windows.ALLOW_ACE, 0, OWNER, access.FILE_ALL_ACCESS),
                (windows.ALLOW_ACE, 0, PRINCIPAL, access.FILE_GENERIC_READ),
            ),
        )
        with (
            patch.object(access.windows, "current_sid", return_value=OWNER),
            patch.object(access.windows, "current_groups", return_value=frozenset()),
            patch.object(access, "security_snapshot") as snapshot,
        ):
            snapshot.return_value.__enter__.return_value = (valid, None)
            access._validate_context_owner(1)
            for invalid in (
                replace(valid, owner=PRINCIPAL),
                replace(
                    valid,
                    entries=(
                        *valid.entries,
                        (windows.ALLOW_ACE, 0, PRINCIPAL, access.FILE_GENERIC_WRITE),
                    ),
                ),
            ):
                snapshot.return_value.__enter__.return_value = (invalid, None)
                with self.assertRaises(PermissionError):
                    access._validate_context_owner(1)

    def test_context_leaf_denial_prevents_all_ancestor_grants(self) -> None:
        root = PureWindowsPath(r"C:\ProgramData\ScholarSeed-Bridge-fixture\profile\bridge-contexts")
        denied = access.AccessSnapshot(
            OWNER, 0, ((access.DENY_ACE, 0, PRINCIPAL, access.FILE_GENERIC_READ),)
        )
        clear = replace(denied, entries=())
        leaf = root / "scope" / "context.json"
        with (
            patch.object(access, "open_directory") as opened,
            patch.object(access, "resource_mutex"),
            patch.object(access.windows, "sid_text", return_value=PRINCIPAL),
            patch.object(access, "_context_tree", return_value=[(leaf, access.FILE_GENERIC_READ)]),
            patch.object(
                access,
                "security_snapshot",
                side_effect=lambda handle: MagicMock(
                    __enter__=lambda _: (denied if handle == leaf else clear, None)
                ),
            ),
            patch.object(access, "grant_access") as grant,
        ):
            opened.return_value.native_handles = [root]
            with self.assertRaises(PermissionError):
                access._prepare_bridge_access(root, object())
            grant.assert_not_called()

    def test_bridge_read_deny_keeps_content_private_without_blocking_traversal(self) -> None:
        # Captured store policy: generic read denial includes SYNCHRONIZE but
        # does not deny FILE_TRAVERSE. Keep every original deny bit unchanged.
        before = access.AccessSnapshot(
            OWNER,
            TEST_DACL_PROTECTED,
            ((access.DENY_ACE, 0, PRINCIPAL, TEST_BRIDGE_READ_DENY),),
        )
        required = windows.DIRECTORY_SEARCH_ACCESS
        self.assertTrue(access.needs_access(before, PRINCIPAL, required))
        after = replace(
            before, entries=(*before.entries, (windows.ALLOW_ACE, 0, PRINCIPAL, required))
        )
        access.verify_increment(before, after, PRINCIPAL, required)
        self.assertEqual(required, windows.TRAVERSE)
        self.assertFalse(access.needs_access(after, PRINCIPAL, required))
        with self.assertRaises(PermissionError):
            access.needs_access(after, PRINCIPAL, access.READ_EXECUTE)

    def test_bridge_traversal_accepts_existing_public_access_and_preserves_writers(self) -> None:
        required = windows.DIRECTORY_SEARCH_ACCESS
        for principal, mask in (
            (access.security.SID_EVERYONE, access.READ_EXECUTE),
            (PRINCIPAL, access.GENERIC_ALL),
        ):
            snapshot = access.AccessSnapshot(OWNER, 0, ((windows.ALLOW_ACE, 0, principal, mask),))
            self.assertFalse(access.needs_access(snapshot, PRINCIPAL, required))
        unrelated = access.AccessSnapshot(OWNER, 0, ((windows.ALLOW_ACE, 0, OWNER, required),))
        self.assertTrue(access.needs_access(unrelated, PRINCIPAL, required))
        denied = replace(unrelated, entries=((access.DENY_ACE, 0, PRINCIPAL, required),))
        with self.assertRaises(PermissionError):
            access.needs_access(denied, PRINCIPAL, required)

    def test_bridge_preflights_ancestors_and_contexts_before_read_grants(self) -> None:
        root = PureWindowsPath(r"C:\ProgramData\ScholarSeed-Bridge-fixture\profile\bridge-contexts")
        expected = (
            PureWindowsPath("C:/ProgramData/ScholarSeed-Bridge-fixture"),
            PureWindowsPath("C:/ProgramData/ScholarSeed-Bridge-fixture/profile"),
            root,
        )
        events = []
        directories = {}

        def pin(path, parts, **kwargs):
            events.append(("pin", path))
            directory = MagicMock()
            directory.native_handles = [path]
            directories[path] = directory
            return directory

        def snapshot(handle):
            entries = ()
            return MagicMock(__enter__=lambda _: (access.AccessSnapshot(OWNER, 0, entries), None))

        with (
            patch.object(access, "open_directory", side_effect=pin),
            patch.object(access, "local_group_sid", return_value=object()),
            patch.object(access.windows, "sid_text", return_value=PRINCIPAL),
            patch.object(access, "resource_mutex"),
            patch.object(
                access,
                "_context_tree",
                return_value=[
                    (root, access.READ_EXECUTE),
                    (root / "scope" / "context.json", access.FILE_GENERIC_READ),
                ],
            ),
            patch.object(access, "security_snapshot", side_effect=snapshot),
            patch.object(
                access,
                "grant_access",
                side_effect=lambda handle, sid, mask, **kwargs: events.append(
                    ("grant", handle, mask)
                )
                or True,
            ),
        ):
            access.prepare_tool_access((), "sandbox", bridge_directory=root)
        pins = [event[1] for event in events if event[0] == "pin"]
        grants = [event for event in events if event[0] == "grant"]
        self.assertEqual(pins, [root, *expected])
        self.assertEqual(
            grants,
            [("grant", path, windows.DIRECTORY_SEARCH_ACCESS) for path in expected]
            + [
                ("grant", root, access.READ_EXECUTE),
                ("grant", root / "scope" / "context.json", access.FILE_GENERIC_READ),
            ],
        )
        self.assertLess(
            max(i for i, event in enumerate(events) if event[0] == "pin"),
            next(i for i, event in enumerate(events) if event[0] == "grant"),
        )
        self.assertNotIn(PureWindowsPath("C:/"), [event[1] for event in grants])
        self.assertTrue(all(directory.close.called for directory in directories.values()))

    def test_bridge_missing_store_is_rechecked_but_access_denial_is_fatal(self) -> None:
        root = PureWindowsPath(r"C:\Users\owner\.scholarseed\bridge-contexts")
        with (
            patch.object(access, "local_group_sid", return_value=object()),
            patch.object(access.windows, "sid_text", return_value=PRINCIPAL),
            patch.object(access, "open_directory", side_effect=FileNotFoundError()) as opened,
            patch.object(access, "grant_access") as grant,
        ):
            for _ in range(2):
                access.prepare_tool_access((), "sandbox", bridge_directory=root)
            self.assertEqual(opened.call_count, 2)
            grant.assert_not_called()
            opened.side_effect = PermissionError("denied")
            with self.assertRaises(PermissionError):
                access.prepare_tool_access((), "sandbox", bridge_directory=root)
            grant.assert_not_called()

    def test_bridge_resource_binding_reaches_windows_preparation_only(self) -> None:
        root = Path("C:/Users/owner/.scholarseed/bridge-contexts")
        resources = ToolResources(()).with_workspace(Path("C:/work"), bridge_directory=root)
        with patch(
            "service.platform.toolchain.prepare_tool_access", return_value=PRINCIPAL
        ) as prepare:
            with patch("service.platform.toolchain.sys.platform", "darwin"):
                asyncio.run(resources.prepare("sandbox", cwd=Path("C:/work/session")))
                prepare.assert_not_called()
            with patch("service.platform.toolchain.sys.platform", "win32"):
                asyncio.run(resources.prepare("sandbox", cwd=Path("C:/work/session")))
            self.assertEqual(prepare.call_args.kwargs["bridge_directory"], root)

    def test_bridge_rejects_unsafe_roots_and_principal_mismatch_before_grants(self) -> None:
        with (
            patch.object(access, "local_group_sid", return_value=object()),
            patch.object(access.windows, "sid_text", return_value=PRINCIPAL),
            patch.object(access, "open_directory") as opened,
            patch.object(access, "grant_access") as grant,
        ):
            for root in ("C:/", "relative", "C:/owner/../other", r"\\server\share\store"):
                with self.subTest(root=root), self.assertRaises(ValueError):
                    access.prepare_tool_access(
                        (), "sandbox", bridge_directory=PureWindowsPath(root)
                    )
            with self.assertRaisesRegex(PermissionError, "bundled_tool_principal_changed"):
                access.prepare_tool_access(
                    (),
                    "sandbox",
                    expected_principal=OWNER,
                    bridge_directory=PureWindowsPath("C:/owner/store"),
                )
            opened.assert_not_called()
            grant.assert_not_called()

    def test_bridge_denied_ancestor_prevents_all_grants(self) -> None:
        root = PureWindowsPath("C:/ProgramData/namespace/profile/bridge-contexts")
        snapshot = access.AccessSnapshot(
            OWNER, 0, ((access.DENY_ACE, 0, PRINCIPAL, windows.DIRECTORY_SEARCH_ACCESS),)
        )
        with (
            patch.object(access, "local_group_sid", return_value=object()),
            patch.object(access.windows, "sid_text", return_value=PRINCIPAL),
            patch.object(access, "open_directory") as opened,
            patch.object(access, "resource_mutex"),
            patch.object(access, "security_snapshot") as inspect,
            patch.object(access, "grant_access") as grant,
        ):
            inspect.return_value.__enter__.return_value = (snapshot, None)
            with self.assertRaises(PermissionError):
                access.prepare_tool_access((), "sandbox", bridge_directory=root)
            grant.assert_not_called()
            self.assertTrue(opened.return_value.close.called)

    def test_bridge_traversal_increment_never_accepts_inherited_or_content_grants(self) -> None:
        before = access.AccessSnapshot(OWNER, TEST_DACL_PROTECTED, ())
        required = windows.DIRECTORY_SEARCH_ACCESS
        after = replace(before, entries=((windows.ALLOW_ACE, 0, PRINCIPAL, required),))
        access.verify_increment(before, after, PRINCIPAL, required)
        for flags, mask in (
            (3, required),
            (0, required | access.DIRECTORY_ATTRIBUTES),
            (0, access.READ_EXECUTE),
        ):
            with self.subTest(flags=flags, mask=mask), self.assertRaises(PermissionError):
                access.verify_increment(
                    before,
                    replace(after, entries=((windows.ALLOW_ACE, flags, PRINCIPAL, mask),)),
                    PRINCIPAL,
                    required,
                )

    def test_execution_component_roots_are_closed_and_disjoint(self) -> None:
        extra = [
            {"kind": "powershell", "path": r"C:\Runtime\powershell\reviewed\powershell"},
            {"kind": "electron", "path": r"C:\Runtime\electron\reviewed"},
            {"kind": "texlive", "path": r"C:\Runtime\texlive\reviewed\texlive"},
        ]
        self.assertEqual(len(parse_tool_resources(json.dumps(RESOURCES + extra))), 6)
        for item in extra:
            with self.subTest(kind=item["kind"]):
                with self.assertRaises(ValueError):
                    parse_tool_resources(
                        json.dumps(RESOURCES + [dict(item, path=r"C:\Runtime\other")])
                    )

    def test_component_snapshot_is_immutable_and_matches_runtime(self) -> None:
        environment = {
            "SCHOLARSEED_TOOL_RESOURCES": json.dumps(RESOURCES),
            "SCHOLARSEED_TOOL_PRINCIPAL": PRINCIPAL,
        }
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch(
                "service.platform.toolchain.sys.executable",
                r"C:\Runtime\reviewed\python\python.exe",
            ),
            patch(
                "service.platform.toolchain.__file__",
                r"C:\Product\backend\pylibs\service\platform\toolchain.py",
            ),
        ):
            resources = load_tool_resources(environment)
            environment.clear()
            self.assertEqual(len(resources.resources), 3)

    def test_installed_directory_lookup_stays_inside_verified_installation(self) -> None:
        installation = "C:/ScholarSeed"
        values = [
            {"kind": "launchers", "path": installation + "/current/resources/backend/bin"},
            {"kind": "libraries", "path": installation + "/current/resources/backend/pylibs"},
            {"kind": "python", "path": installation + "/runtime/python/version/python"},
            {"kind": "electron", "path": installation + "/runtime/electron/version"},
            {"kind": "texlive", "path": installation + "/runtime/texlive/version/texlive"},
        ]
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch("service.platform.toolchain.sys.executable", values[2]["path"] + "/python.exe"),
            patch(
                "service.platform.toolchain.__file__",
                values[1]["path"] + "/service/platform/toolchain.py",
            ),
        ):
            resources = load_tool_resources(
                {
                    "SCHOLARSEED_TOOL_RESOURCES": json.dumps(values),
                    "SCHOLARSEED_ELECTRON_EXECUTABLE": values[3]["path"] + "/ScholarSeedEngine.exe",
                    "SCHOLARSEED_TOOL_PRINCIPAL": PRINCIPAL,
                }
            )
            expected = {
                "C:\\ScholarSeed",
                "C:\\ScholarSeed\\current",
                "C:\\ScholarSeed\\current\\resources",
                "C:\\ScholarSeed\\current\\resources\\backend",
                "C:\\ScholarSeed\\runtime",
                "C:\\ScholarSeed\\runtime\\python",
                "C:\\ScholarSeed\\runtime\\python\\version",
                "C:\\ScholarSeed\\runtime\\electron",
                "C:\\ScholarSeed\\runtime\\texlive",
                "C:\\ScholarSeed\\runtime\\texlive\\version",
            }
            self.assertEqual({str(path) for path in resources.directories}, expected)
            self.assertEqual(
                str(resources.electron_executable).replace("\\", "/"),
                values[3]["path"] + "/ScholarSeedEngine.exe",
            )
            for executable in (
                "",
                "electron.exe",
                "C:/Other/electron.exe",
                values[3]["path"] + "/../other.exe",
            ):
                with self.subTest(executable=executable), self.assertRaises(ValueError):
                    load_tool_resources(
                        {
                            "SCHOLARSEED_TOOL_RESOURCES": json.dumps(values),
                            "SCHOLARSEED_TOOL_PRINCIPAL": PRINCIPAL,
                            "SCHOLARSEED_ELECTRON_EXECUTABLE": executable,
                        }
                    )
            workspace = Path("C:/Projects")
            self.assertEqual(resources.with_workspace(workspace).workspace, workspace)
            self.assertIsNone(resources.workspace)
            values[-1]["path"] = "C:/Unrelated/texlive"
            with self.assertRaises(ValueError):
                load_tool_resources(
                    {
                        "SCHOLARSEED_TOOL_RESOURCES": json.dumps(values),
                        "SCHOLARSEED_ELECTRON_EXECUTABLE": values[3]["path"]
                        + "/ScholarSeedEngine.exe",
                        "SCHOLARSEED_TOOL_PRINCIPAL": PRINCIPAL,
                    }
                )

    def test_metadata_masks_are_exact_noninheriting_and_never_writable(self) -> None:
        before = access.AccessSnapshot(
            OWNER, 0, ((windows.ALLOW_ACE, 0, OWNER, access.READ_EXECUTE),)
        )
        for required in (access.DIRECTORY_ATTRIBUTES, access.DIRECTORY_LOOKUP):
            after = access.AccessSnapshot(
                OWNER, 0, (*before.entries, (windows.ALLOW_ACE, 0, PRINCIPAL, required))
            )
            access.verify_increment(before, after, PRINCIPAL, required)
            self.assertFalse(access.needs_access(after, PRINCIPAL, required))
            inherited = access.AccessSnapshot(
                OWNER, 0, (*before.entries, (windows.ALLOW_ACE, 3, PRINCIPAL, required))
            )
            with self.assertRaises(PermissionError):
                access.verify_increment(before, inherited, PRINCIPAL, required)
        with self.assertRaises(ValueError):
            access.needs_access(before, PRINCIPAL, windows.WRITE_DAC)

    def test_compiler_cache_is_session_local_and_vendor_fonts_remain_read_only(self) -> None:
        tree = Path("C:/Product/runtime/texlive/version/texlive")
        resources = CompilerResources.from_tool_resources(
            ToolResources((ToolResource("texlive", tree),))
        )
        assert resources is not None
        first, second = Path("C:/Projects/session-one"), Path("C:/Projects/session-two")
        a, b = resources.environment(first), resources.environment(second)
        for key in ("TEXMFVAR", "TEXMFCONFIG", "TEXMFCACHE", "XDG_CACHE_HOME", "XE_FC_CACHEDIR"):
            self.assertTrue(Path(a[key]).is_relative_to(first))
            self.assertTrue(Path(b[key]).is_relative_to(second))
            self.assertNotEqual(a[key], b[key])
        for key in ("FONTCONFIG_PATH", "FONTCONFIG_FILE", "XE_FONTCONFIG_PATH"):
            self.assertTrue(Path(a[key]).is_relative_to(first))
            self.assertNotEqual(a[key], b[key])
        self.assertIn(str(tree / "texmf-dist" / "fonts" / "opentype"), resources.font_directories)
        self.assertIsNone(CompilerResources.from_tool_resources(ToolResources(())))

    def test_compiler_cache_preparation_creates_only_session_directories(self) -> None:
        resources = CompilerResources(
            (str(Path(tempfile.gettempdir()).resolve() / "fonts & 字体"),)
        )
        with tempfile.TemporaryDirectory() as temporary:
            workdir = Path(temporary).resolve()
            before = workdir.stat().st_mode
            environment = resources.prepare_environment(workdir)
            for key in ("TEXMFVAR", "TEXMFCONFIG", "TEXMFCACHE", "XE_FC_CACHEDIR"):
                self.assertTrue(Path(environment[key]).is_dir())
            self.assertTrue((Path(environment["XDG_CACHE_HOME"]) / "fontconfig").is_dir())
            self.assertEqual(resources.prepare_environment(workdir), environment)
            self.assertEqual(workdir.stat().st_mode, before)

    def test_compiler_cache_requests_host_access_with_inherited_acl(self) -> None:
        resources = CompilerResources((str(Path(tempfile.gettempdir()).resolve() / "fonts"),))
        original = DirectoryHandle.mkdir
        calls = []

        def mkdir(directory, name, *arguments, **keywords):
            calls.append(keywords)
            return original(directory, name, *arguments, **keywords)

        with tempfile.TemporaryDirectory() as temporary:
            with (
                patch.object(DirectoryHandle, "mkdir", mkdir),
                patch("service.platform.toolchain.open_directory", wraps=open_directory) as opened,
            ):
                resources.prepare_environment(Path(temporary).resolve())
        self.assertTrue(calls)
        self.assertTrue(all(call.get("inherit_acl") is True for call in calls))
        self.assertTrue(opened.call_args_list)
        self.assertTrue(
            all(
                call.kwargs.get("final_access") == DIRECTORY_ACL_READ_ACCESS
                for call in opened.call_args_list
            )
        )

    def test_compiler_description_preserves_fonts_and_is_an_immutable_snapshot(self) -> None:
        fonts = [str(Path(tempfile.gettempdir()).resolve() / "fonts & <字体>")]
        description = {"version": "2026-r3", "archiveSha256": "a" * 64, "fontDirectories": fonts}
        resources = CompilerResources.from_description(description)
        fonts.clear()
        description.clear()
        root = fromstring(resources.configuration)
        self.assertEqual(
            [node.text for node in root.findall("dir")], list(resources.font_directories)
        )
        self.assertEqual(len(root.findall("cachedir")), 1)
        cachedir = root.find("cachedir")
        assert cachedir is not None
        self.assertEqual(cachedir.attrib, {"prefix": "xdg"})
        self.assertEqual(cachedir.text, "fontconfig")
        self.assertIsNone(root.find("include"))

    def test_compiler_description_rejects_ambiguous_paths_without_adding_authority(self) -> None:
        description = {
            "version": "2026-r3",
            "archiveSha256": "a" * 64,
            "fontDirectories": [str(Path(tempfile.gettempdir()).resolve() / "fonts")],
        }
        for fields in (
            {"version": "unknown"},
            {"archiveSha256": "x" * 64},
            {"fontDirectories": []},
            {"fontDirectories": ["/"]},
            {"fontDirectories": ["relative"]},
            {"fontDirectories": ["/fonts/../other"]},
            {"fontDirectories": ["/fonts/./other"]},
            {"fontDirectories": ["/fonts\x00"]},
            {"fontDirectories": ["/fonts\ufffe"]},
            {"fontDirectories": description["fontDirectories"] * 2},
            {"fontDirectories": description["fontDirectories"] * 17},
            {"unexpected": True},
        ):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                CompilerResources.from_description({**description, **fields})
        with patch("service.platform.toolchain.sys.platform", "win32"):
            valid = {**description, "fontDirectories": [r"C:\Product\fonts"]}
            self.assertEqual(
                CompilerResources.from_description(valid).font_directories, (r"C:\Product\fonts",)
            )
            for spelling in (
                "C:/",
                r"C:fonts",
                r"\\server\share\fonts",
                r"\\?\C:\fonts",
                r"C:\fonts:stream",
                r"C:\fonts.\child",
                r"C:\fonts\..\other",
            ):
                with self.subTest(spelling=spelling), self.assertRaises(ValueError):
                    CompilerResources.from_description({**valid, "fontDirectories": [spelling]})

    def test_compiler_configuration_never_replaces_existing_different_content(self) -> None:
        resources = CompilerResources((str(Path(tempfile.gettempdir()).resolve() / "fonts"),))
        with tempfile.TemporaryDirectory() as temporary:
            workdir = Path(temporary).resolve()
            environment = resources.prepare_environment(workdir)
            file = Path(environment["FONTCONFIG_FILE"])
            original = file.read_bytes()
            self.assertEqual(resources.prepare_environment(workdir), environment)
            self.assertEqual(file.read_bytes(), original)
            file.write_bytes(b"user configuration")
            with self.assertRaises(ValueError):
                resources.prepare_environment(workdir)
            self.assertEqual(file.read_bytes(), b"user configuration")

    @unittest.skipIf(
        os.name == "nt", "native Windows reparse checks use the existing handle contracts"
    )
    def test_compiler_configuration_rejects_symbolic_links(self) -> None:
        resources = CompilerResources((str(Path(tempfile.gettempdir()).resolve() / "fonts"),))
        with tempfile.TemporaryDirectory() as temporary:
            workdir = Path(temporary).resolve()
            file = Path(resources.prepare_environment(workdir)["FONTCONFIG_FILE"])
            file.unlink()
            target = workdir / "unrelated.conf"
            target.write_bytes(b"unmodified")
            file.symlink_to(target)
            with self.assertRaises(OSError):
                resources.prepare_environment(workdir)
            self.assertEqual(target.read_bytes(), b"unmodified")

    def test_generic_masks_preserve_read_only_and_block_execution_denial(self) -> None:
        generic_read = access.AccessSnapshot(
            OWNER, 0, ((windows.ALLOW_ACE, 0, PRINCIPAL, windows.READ | access.GENERIC_EXECUTE),)
        )
        self.assertFalse(access.needs_access(generic_read, PRINCIPAL))
        for mask in (access.GENERIC_EXECUTE, access.GENERIC_ALL):
            denied = access.AccessSnapshot(OWNER, 0, ((access.DENY_ACE, 0, PRINCIPAL, mask),))
            with self.assertRaises(PermissionError):
                access.needs_access(denied, PRINCIPAL)

    def test_metadata_preserves_existing_workspace_write_grants(self) -> None:
        existing = access.GENERIC_ALL
        before = access.AccessSnapshot(OWNER, 0, ((windows.ALLOW_ACE, 0, PRINCIPAL, existing),))
        self.assertFalse(access.needs_access(before, PRINCIPAL, access.DIRECTORY_ATTRIBUTES))
        with self.assertRaises(PermissionError):
            access.needs_access(before, PRINCIPAL)
        denied = replace(
            before,
            entries=before.entries
            + ((access.DENY_ACE, 0, PRINCIPAL, access.DIRECTORY_ATTRIBUTES),),
        )
        # Access checks consume an earlier applicable Allow before a later Deny.
        self.assertFalse(access.needs_access(denied, PRINCIPAL, access.DIRECTORY_ATTRIBUTES))
        preceding = replace(before, entries=(denied.entries[-1], *before.entries))
        with self.assertRaises(PermissionError):
            access.needs_access(preceding, PRINCIPAL, access.DIRECTORY_ATTRIBUTES)

    def test_packaged_windows_requires_resources(self) -> None:
        with patch("service.platform.toolchain.sys.platform", "win32"):
            with self.assertRaisesRegex(ValueError, "missing"):
                load_tool_resources({"SCHOLARSEED_TOOL_RESOURCES_REQUIRED": "1"})
            self.assertEqual(load_tool_resources({}), ToolResources(()))

    def test_source_python_admission_is_bounded_and_probes_the_actual_launcher(self) -> None:
        checkout = PureWindowsPath("C:/Source")
        prefix = checkout / "tmp" / "desktop-venv"
        scripts = prefix / "Scripts"
        service = checkout / "apps" / "serve" / "service"
        launcher = checkout / "output" / "desktop-backend" / "bin" / "scholarseed-skill-python.cmd"
        with (
            patch.object(toolchain.Path, "cwd", return_value=checkout),
            patch.object(toolchain, "__file__", str(service / "platform" / "toolchain.py")),
            patch.object(toolchain.sys, "platform", "win32"),
            patch.object(toolchain.sys, "prefix", str(prefix)),
            patch.object(toolchain.sys, "base_prefix", "C:\\Python"),
            patch.object(toolchain.sys, "executable", str(scripts / "python.exe")),
            patch.object(toolchain.sysconfig, "get_path", return_value=str(scripts)),
        ):
            selected = load_tool_resources({toolchain.SKILL_PYTHON_ENV: str(launcher)})
            foreign = load_tool_resources({toolchain.SKILL_PYTHON_ENV: "C:\\Other\\run.cmd"})
            self.assertEqual(foreign, ToolResources(()))
            with patch.object(toolchain.sys, "prefix", "C:\\External"):
                self.assertEqual(
                    load_tool_resources({toolchain.SKILL_PYTHON_ENV: str(launcher)}),
                    ToolResources(()),
                )

            async def verify() -> None:
                async with selected.verification(Path("C:/Project"), writable=True) as probes:
                    self.assertEqual(probes[0].command[0], str(scripts / "python.exe"))
                    self.assertEqual(probes[1].command, (str(launcher), "--diagnostic-v1"))
                    self.assertIn(("service", str(service).lower()), probes[1].expected)

            asyncio.run(verify())
            self.assertIsNotNone(selected.development)
            self.assertEqual(
                selected.development.ancestors,
                (
                    (
                        Path(str(checkout / "tmp")),
                        access.DirectoryKind.DEVELOPMENT_ENVIRONMENT_ANCESTOR,
                    ),
                ),
            )

    def test_source_admission_prepares_before_use_and_checks_dependency_revision(self) -> None:
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.object(toolchain, "local_group_sid", return_value=object()),
            patch.object(windows, "sid_text", return_value=PRINCIPAL),
            patch.object(toolchain, "prepare_tool_access", return_value=PRINCIPAL) as grant,
        ):
            checkout = Path(directory).resolve()
            prefix = checkout / "venv"
            prefix.mkdir()
            lock = checkout / "uv.lock"
            lock.write_bytes(b"initial dependencies")
            development = toolchain.DevelopmentPython(
                checkout,
                prefix,
                checkout / "base",
                prefix / "python.exe",
                checkout / "launcher.cmd",
                checkout / "service",
                (),
            )
            resources = ToolResources((), development=development)
            with self.assertRaisesRegex(PermissionError, "pre install python"):
                asyncio.run(resources.verify_development("sandbox"))
            grant.assert_not_called()
            self.assertEqual(development.admission("sandbox", prepare=True), PRINCIPAL)
            self.assertEqual(development.admission("sandbox", prepare=True), PRINCIPAL)
            asyncio.run(resources.verify_development("sandbox"))
            self.assertEqual(development.principal, PRINCIPAL)
            grant.assert_called_once_with(
                (ToolResource(toolchain.DEVELOPMENT_PYTHON, prefix),),
                "sandbox",
                expected_principal=PRINCIPAL,
                metadata_directories=(),
            )
            lock.write_bytes(b"new dependencies")
            with self.assertRaisesRegex(PermissionError, "pre install python"):
                asyncio.run(resources.verify_development("sandbox"))
            self.assertEqual(grant.call_count, 1)

    def test_any_fixed_resource_declaration_requires_installation_principal(self) -> None:
        with patch("service.platform.toolchain.sys.platform", "win32"):
            with self.assertRaisesRegex(ValueError, "installation_admission_missing"):
                load_tool_resources({"SCHOLARSEED_TOOL_RESOURCES": json.dumps(RESOURCES)})

    def test_principal_is_a_canonical_local_machine_sid(self) -> None:
        self.assertEqual(parse_tool_principal(PRINCIPAL), PRINCIPAL)
        for value in (
            "",
            "S-1-5-32-544",
            "S-1-5-21-1-2-3-01",
            "S-1-5-21-1-2-3-4294967296",
            PRINCIPAL + "\n",
            " " + PRINCIPAL,
        ):
            with self.subTest(value=value), self.assertRaises(ValueError):
                parse_tool_principal(value)

    def test_principal_mismatch_refuses_before_any_metadata_grant(self) -> None:
        with (
            patch("service.platform.access.local_group_sid", return_value=object()),
            patch("service.platform.access.windows.sid_text", return_value=OWNER),
            patch("service.platform.access.grant_access") as grant,
            patch("service.platform.access.open_directory") as open_root,
        ):
            with self.assertRaisesRegex(PermissionError, "bundled_tool_principal_changed"):
                access.prepare_tool_access(
                    (), "sandbox", workspace=Path("C:/Project"), expected_principal=PRINCIPAL
                )
        grant.assert_not_called()
        open_root.assert_not_called()

    def test_metadata_grants_only_explicit_owned_directories(self) -> None:
        home = Path("C:/Account/.scholarseed")
        owned = (
            (home, access.DirectoryKind.PRODUCT_HOME),
            (home / "service", access.DirectoryKind.SERVICE_STATE),
            (home / "service/sessions", access.DirectoryKind.SESSION_RUNTIME),
        )
        workspace = Path("C:/Unrelated/workspace")
        with (
            patch.object(access, "local_group_sid", return_value=object()),
            patch.object(access.windows, "sid_text", return_value=PRINCIPAL),
            patch.object(access, "canonical_root", side_effect=lambda path: path),
            patch.object(access, "open_directory") as opened,
            patch.object(access, "resource_mutex"),
            patch.object(access, "grant_access") as grant,
        ):
            access.prepare_tool_access(
                (), "sandbox", workspace=workspace, metadata_directories=owned
            )
            self.assertEqual(
                tuple(call.args[0] for call in opened.call_args_list),
                (*[path for path, _ in owned], workspace),
            )
            self.assertTrue(
                all(call.args[2] == access.DIRECTORY_ATTRIBUTES for call in grant.call_args_list)
            )
            self.assertEqual(
                [call.kwargs["directory_kind"] for call in grant.call_args_list],
                [*[kind for _, kind in owned], access.DirectoryKind.WORKSPACE],
            )

    def test_metadata_reopen_denial_records_role_and_masks_without_disclosing_path(self) -> None:
        path = Path("C:/private-install/test-root")
        snapshot = access.AccessSnapshot(OWNER, 0, ())
        denied = PermissionError(5, "private-install/test-root")
        denied.permission_incident_id = "original-denial"
        with (
            patch.object(access, "local_group_sid", return_value=object()),
            patch.object(access.windows, "sid_text", return_value=PRINCIPAL),
            patch.object(access, "canonical_root", side_effect=lambda path: path),
            patch.object(access, "open_directory"),
            patch.object(access, "resource_mutex"),
            patch.object(access, "security_snapshot") as snapshot_reader,
            patch.object(windows, "open_relative", side_effect=denied) as reopened,
            self.assertLogs(access.LOGGER, "WARNING") as logs,
            self.assertRaises(PermissionError) as caught,
        ):
            snapshot_reader.return_value.__enter__.return_value = (snapshot, None)
            access.prepare_tool_access((), "sandbox", directories=(path,))

        self.assertIs(caught.exception, denied)
        self.assertEqual(reopened.call_args.kwargs["access"], access.DACL_UPDATE_ACCESS)
        self.assertEqual(len(logs.output), 1)
        self.assertIn("directory_kind=installation_lookup stage=open_write_dac", logs.output[0])
        self.assertIn(
            f"requested_access=0x{access.DACL_UPDATE_ACCESS:08x} "
            f"sandbox_access=0x{access.DIRECTORY_LOOKUP:08x} system_code=5 "
            "correlation_id=original-denial",
            logs.output[0],
        )
        self.assertNotIn("private-install", logs.output[0])

    def test_absent_session_storage_is_rechecked_without_creating_or_granting(self) -> None:
        path = Path("C:/Account/.scholarseed/service/sessions")
        metadata = ((path, access.DirectoryKind.SESSION_RUNTIME),)
        with (
            patch.object(access, "local_group_sid", return_value=object()),
            patch.object(access.windows, "sid_text", return_value=PRINCIPAL),
            patch.object(access, "canonical_root", side_effect=lambda value: value),
            patch.object(access, "open_directory", side_effect=FileNotFoundError) as opened,
            patch.object(access, "grant_access") as grant,
        ):
            for _ in range(2):
                access.prepare_tool_access((), "sandbox", metadata_directories=metadata)
            self.assertEqual(opened.call_count, 2)
            grant.assert_not_called()
            with self.assertRaises(FileNotFoundError):
                access.prepare_tool_access((), "sandbox", workspace=path)

    def test_owned_metadata_reappears_and_permission_errors_remain_fatal(self) -> None:
        path = Path("C:/Account/.scholarseed/service/sessions")
        metadata = ((path, access.DirectoryKind.SESSION_RUNTIME),)
        with (
            patch.object(access, "local_group_sid", return_value=object()),
            patch.object(access.windows, "sid_text", return_value=PRINCIPAL),
            patch.object(access, "canonical_root", side_effect=lambda value: value),
            patch.object(
                access, "open_directory", side_effect=[FileNotFoundError(), MagicMock()]
            ) as opened,
            patch.object(access, "resource_mutex"),
            patch.object(access, "grant_access") as grant,
        ):
            access.prepare_tool_access((), "sandbox", metadata_directories=metadata)
            grant.assert_not_called()
            access.prepare_tool_access((), "sandbox", metadata_directories=metadata)
            grant.assert_called_once()
            opened.side_effect = PermissionError("denied")
            with (
                self.assertLogs(access.LOGGER, "WARNING") as logs,
                self.assertRaises(PermissionError),
            ):
                access.prepare_tool_access((), "sandbox", metadata_directories=metadata)
            self.assertIn("directory_kind=session_runtime stage=open_directory", logs.output[0])
            opened.side_effect = FileNotFoundError()
            with self.assertRaises(FileNotFoundError):
                access.prepare_tool_access(
                    (), "sandbox", workspace=path, metadata_directories=metadata
                )
            with self.assertRaises(FileNotFoundError):
                access.prepare_tool_access(
                    (), "sandbox", directories=(path,), metadata_directories=metadata
                )

    def test_missing_libraries_cannot_match_a_component_product(self) -> None:
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch(
                "service.platform.toolchain.sys.executable",
                r"C:\Runtime\reviewed\python\python.exe",
            ),
            patch(
                "service.platform.toolchain.__file__",
                r"C:\Product\backend\pylibs\service\platform\toolchain.py",
            ),
        ):
            with self.assertRaises(ValueError):
                load_tool_resources(
                    {
                        "SCHOLARSEED_TOOL_RESOURCES": json.dumps(RESOURCES[:2]),
                        "SCHOLARSEED_TOOL_PRINCIPAL": PRINCIPAL,
                    }
                )

    def test_only_declared_assets_are_used(self) -> None:
        parsed = parse_tool_resources(json.dumps(RESOURCES))
        self.assertEqual(
            [resource.kind for resource in parsed], ["launchers", "python", "libraries"]
        )

    def test_untrusted_shapes_are_rejected(self) -> None:
        for path in (
            "C:\\",
            "C:relative",
            r"\\server\share\python",
            r"C:\Product\..\bin",
            r"C:\Product\bin:secret",
            r"C:\Users\test",
        ):
            values = [dict(row) for row in RESOURCES]
            values[0]["path"] = path
            with self.subTest(path=path), self.assertRaises(ValueError):
                parse_tool_resources(json.dumps(values))
        for values in (
            {},
            [],
            RESOURCES + [RESOURCES[0]],
            [{"kind": "user-skills", "path": r"C:\Users\test\skills"}],
        ):
            with self.assertRaises(ValueError):
                parse_tool_resources(json.dumps(values))

    def test_other_platforms_do_not_load_grants(self) -> None:
        with patch("service.platform.toolchain.sys.platform", "darwin"):
            self.assertIsNone(load_tool_resources({"SCHOLARSEED_TOOL_RESOURCES": "invalid"}))

    def test_rx_increment_cannot_remove_denials_or_change_owner(self) -> None:
        before = access.AccessSnapshot(
            OWNER, 0, ((windows.ALLOW_ACE, 0, OWNER, access.READ_EXECUTE),)
        )
        after = access.AccessSnapshot(
            OWNER, 0, (*before.entries, (windows.ALLOW_ACE, 0, PRINCIPAL, access.READ_EXECUTE))
        )
        access.verify_increment(before, after, PRINCIPAL)
        self.assertFalse(access.needs_access(after, PRINCIPAL))
        for changed in (
            access.AccessSnapshot(PRINCIPAL, 0, after.entries),
            access.AccessSnapshot(OWNER, 1, after.entries),
            access.AccessSnapshot(
                OWNER,
                0,
                ((windows.ALLOW_ACE, 0, PRINCIPAL, access.READ_EXECUTE | windows.WRITE_DAC),),
            ),
            access.AccessSnapshot(OWNER, 0, after.entries[1:]),
        ):
            with self.assertRaises(PermissionError):
                access.verify_increment(before, changed, PRINCIPAL)

    def test_unrelated_read_denial_does_not_block_target_grant(self) -> None:
        snapshot = access.AccessSnapshot(
            OWNER, 0, ((access.DENY_ACE, 0, OWNER, access.READ_EXECUTE),)
        )
        self.assertTrue(access.needs_access(snapshot, PRINCIPAL))
        everyone = access.AccessSnapshot(
            OWNER, 0, ((access.DENY_ACE, 0, "S-1-1-0", access.READ_EXECUTE),)
        )
        with self.assertRaises(PermissionError):
            access.needs_access(everyone, PRINCIPAL)

    def test_explicit_read_denial_is_never_repaired(self) -> None:
        denied = access.AccessSnapshot(
            OWNER, 0, ((access.DENY_ACE, 0, PRINCIPAL, access.READ_EXECUTE),)
        )
        with self.assertRaises(PermissionError):
            access.needs_access(denied, PRINCIPAL)


class CwdMetadataSelection(unittest.TestCase):
    def test_only_necessary_account_descendants(self) -> None:
        account = Path.cwd() / "account"
        cwd = account / "Documents" / "project" / "sessions" / "one"
        self.assertEqual(
            access.cwd_ancestors(cwd, account),
            (
                account / "Documents",
                account / "Documents" / "project",
                account / "Documents" / "project" / "sessions",
            ),
        )
        for outside in (account, account.parent / "other" / "project", account / "direct"):
            self.assertEqual(access.cwd_ancestors(outside, account), ())
        with self.assertRaises(ValueError):
            access.cwd_ancestors(account / ".." / "other", account)
        with self.assertRaises(ValueError):
            access.cwd_ancestors(Path("relative"), account)
        with self.assertRaises(ValueError):
            access.cwd_ancestors(account, Path(account.anchor))


class ToolResourceCancellation(unittest.IsolatedAsyncioTestCase):
    async def test_unbundled_windows_prepares_workspace_without_tool_grants(self) -> None:
        workspace = Path("C:/Projects")
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch(
                "service.platform.toolchain.prepare_tool_access", return_value=PRINCIPAL
            ) as prepare,
        ):
            resources = load_tool_resources({})
            self.assertIsNotNone(resources)
            await resources.with_workspace(workspace).prepare("sandbox", cwd=Path.cwd())
        self.assertEqual(prepare.call_args_list[0].args, ((), "sandbox", (), workspace))
        self.assertTrue(all(not call.args[0] for call in prepare.call_args_list))

    async def test_all_generations_prepare_only_dynamic_metadata(self) -> None:
        resources = ToolResources(
            (ToolResource("python", Path("C:/Product/python")),), principal=PRINCIPAL
        )
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch(
                "service.platform.toolchain.prepare_tool_access", return_value=PRINCIPAL
            ) as prepare,
        ):
            await asyncio.gather(
                resources.with_workspace(Path("C:/First")).prepare("sandbox", cwd=Path.cwd()),
                resources.with_workspace(Path("C:/Second")).prepare("sandbox", cwd=Path.cwd()),
            )
            await resources.prepare("sandbox", cwd=Path.cwd())
            await ToolResources(resources.resources, principal=PRINCIPAL).prepare(
                "sandbox", cwd=Path.cwd()
            )
        self.assertEqual(prepare.call_count, 4)
        self.assertTrue(all(call.args[0] == () for call in prepare.call_args_list))
        self.assertTrue(
            all(call.kwargs["expected_principal"] == PRINCIPAL for call in prepare.call_args_list)
        )
        self.assertEqual(
            {call.args[3] for call in prepare.call_args_list},
            {Path("C:/First"), Path("C:/Second"), None},
        )

    async def test_concurrent_cwds_remain_request_scoped(self) -> None:
        resources = ToolResources(())
        first, second = Path.cwd() / "first", Path.cwd() / "second"
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch(
                "service.platform.toolchain.prepare_tool_access", return_value=PRINCIPAL
            ) as prepare,
        ):
            await asyncio.gather(
                resources.prepare("sandbox", cwd=first), resources.prepare("sandbox", cwd=second)
            )
        self.assertEqual({call.kwargs["cwd"] for call in prepare.call_args_list}, {first, second})
        self.assertIsNone(resources.workspace)

    async def test_missing_admission_never_falls_back_to_fixed_scan(self) -> None:
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch("service.platform.toolchain.prepare_tool_access") as prepare,
        ):
            with self.assertRaisesRegex(PermissionError, "installation_admission_missing"):
                await ToolResources((ToolResource("python", Path("C:/Product/python")),)).prepare(
                    "sandbox", cwd=Path.cwd()
                )
        prepare.assert_not_called()

    async def test_installation_directories_require_admission_without_assets(self) -> None:
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch("service.platform.toolchain.prepare_tool_access") as prepare,
        ):
            with self.assertRaisesRegex(PermissionError, "installation_admission_missing"):
                await ToolResources((), directories=(Path("C:/Product"),)).prepare(
                    "sandbox", cwd=Path.cwd()
                )
        prepare.assert_not_called()

    async def test_non_windows_does_not_prepare_permissions(self) -> None:
        with (
            patch("service.platform.toolchain.sys.platform", "darwin"),
            patch("service.platform.toolchain.prepare_tool_access") as prepare,
        ):
            await ToolResources(()).prepare("sandbox", cwd=Path.cwd())
        prepare.assert_not_called()

    async def test_metadata_failure_is_not_cached(self) -> None:
        resources = ToolResources((), principal=PRINCIPAL)
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch(
                "service.platform.toolchain.prepare_tool_access",
                side_effect=[PermissionError("workspace denied"), PRINCIPAL],
            ) as prepare,
        ):
            with self.assertRaisesRegex(PermissionError, "workspace denied"):
                await resources.prepare("sandbox", cwd=Path.cwd())
            await resources.prepare("sandbox", cwd=Path.cwd())
        self.assertEqual(prepare.call_count, 2)
        self.assertTrue(all(call.args[0] == () for call in prepare.call_args_list))

    async def test_principal_mismatch_is_not_accepted(self) -> None:
        resources = ToolResources((), principal=PRINCIPAL)
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch("service.platform.toolchain.prepare_tool_access", return_value=OWNER) as prepare,
        ):
            for _ in range(2):
                with self.assertRaisesRegex(PermissionError, "bundled_tool_principal_changed"):
                    await resources.prepare("sandbox", cwd=Path.cwd())
        self.assertEqual(prepare.call_count, 2)

    async def test_cancellation_waits_for_native_operation(self) -> None:
        entered, release = threading.Event(), threading.Event()

        def prepare(*args, **kwargs):
            entered.set()
            release.wait(timeout=5)
            return PRINCIPAL

        resources = ToolResources((), principal=PRINCIPAL)
        with (
            patch("service.platform.toolchain.sys.platform", "win32"),
            patch("service.platform.toolchain.prepare_tool_access", side_effect=prepare),
        ):
            task = asyncio.create_task(resources.prepare("sandbox", cwd=Path.cwd()))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 5))
                task.cancel()
                await asyncio.sleep(0)
                self.assertFalse(task.done())
            finally:
                release.set()
            with self.assertRaises(asyncio.CancelledError):
                await task


@unittest.skipUnless(os.name == "nt", "requires native Windows ACL inheritance")
class NativeCompilerCache(unittest.TestCase):
    def test_compiler_cache_keeps_host_access_when_only_sandbox_is_inheritable(self) -> None:
        assert (
            windows.SECURITY is not None and windows.NT is not None and windows.KERNEL is not None
        )
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            workdir = root / "session"
            sibling = root / "unrelated"
            workdir.mkdir()
            sibling.mkdir()
            user = windows.current_sid()
            self.assertNotEqual(user, PRINCIPAL)
            with ExitStack() as stack:
                pins = {}
                for path in (root, workdir, sibling):
                    pinned = stack.enter_context(
                        closing(
                            open_directory(
                                path,
                                (),
                                final_access=windows.READ
                                | windows.READ_CONTROL
                                | windows.WRITE_DAC
                                | windows.WRITE_OWNER
                                | windows.SYNCHRONIZE,
                            )
                        )
                    )
                    pins[path] = pinned.native_handles[-1]
                descriptor = wintypes.LPVOID()
                windows.check(
                    windows.SECURITY.ConvertStringSecurityDescriptorToSecurityDescriptorW(
                        f"O:{user}D:P(A;;FA;;;{user})(A;OICI;FA;;;{PRINCIPAL})",
                        windows.SDDL_REVISION,
                        ctypes.byref(descriptor),
                        None,
                    )
                )
                try:
                    status = windows.NT.NtSetSecurityObject(
                        pins[workdir],
                        windows.DACL_INFORMATION | windows.PROTECTED_DACL_INFORMATION,
                        descriptor,
                    )
                    self.assertEqual(status, 0)
                finally:
                    windows.KERNEL.LocalFree(descriptor)
                try:
                    before = {}
                    for path, handle in pins.items():
                        with access.security_snapshot(handle) as (snapshot, _):
                            before[path] = snapshot
                    tools = ToolResources(
                        tuple(
                            ToolResource(kind, root / kind)
                            for kind in ("python", "libraries", "launchers", "texlive")
                        )
                    )

                    async def verify_first():
                        async with tools.verification(workdir, writable=True) as probes:
                            artifact = next(
                                probe.artifact for probe in probes if probe.artifact is not None
                            )
                            assert artifact is not None
                            for path in (
                                workdir / ".tool-cache",
                                artifact.parent.parent,
                                artifact.parent,
                            ):
                                with closing(
                                    open_directory(path, (), final_access=DIRECTORY_ACL_READ_ACCESS)
                                ) as directory:
                                    with access.security_snapshot(directory.native_handles[-1]) as (
                                        snapshot,
                                        _,
                                    ):
                                        self.assertTrue(
                                            snapshot.control & access.DACL_AUTO_INHERITED
                                        )
                                        for principal in (user, PRINCIPAL):
                                            self.assertTrue(
                                                any(
                                                    kind == windows.ALLOW_ACE
                                                    and sid == principal
                                                    and not flags & access.INHERIT_ONLY
                                                    and mask & access.FILE_ALL_ACCESS
                                                    == access.FILE_ALL_ACCESS
                                                    and (
                                                        principal != PRINCIPAL
                                                        or flags & TEST_INHERITED_ACE
                                                    )
                                                    for kind, flags, sid, mask in snapshot.entries
                                                ),
                                                f"missing effective cache grant: {path.name}",
                                            )
                            host_probe = artifact.parent / "host-write.log"
                            host_probe.write_bytes(b"host write")
                            self.assertEqual(host_probe.read_bytes(), b"host write")

                    asyncio.run(verify_first())
                    resources = CompilerResources.from_tool_resources(tools)
                    assert resources is not None
                    environment = resources.prepare_environment(workdir)
                    configuration = Path(environment["FONTCONFIG_FILE"])
                    self.assertEqual(configuration.read_bytes(), resources.configuration)
                    cache = workdir / ".tool-cache"
                    paths = {
                        cache,
                        configuration.parent,
                        *(
                            path
                            for path in configuration.parent.parents
                            if path.is_relative_to(cache)
                        ),
                        *(
                            Path(environment[key])
                            for key in ("TEXMFVAR", "TEXMFCONFIG", "XE_FC_CACHEDIR")
                        ),
                    }
                    cache_security = {}
                    for path in paths:
                        with closing(
                            open_directory(
                                path,
                                (),
                                final_access=windows.READ
                                | windows.READ_CONTROL
                                | windows.SYNCHRONIZE,
                            )
                        ) as directory:
                            with access.security_snapshot(directory.native_handles[-1]) as (
                                snapshot,
                                _,
                            ):
                                self.assertTrue(
                                    all(entry[2] in {user, PRINCIPAL} for entry in snapshot.entries)
                                )
                                for principal in (user, PRINCIPAL):
                                    self.assertTrue(
                                        any(
                                            kind == windows.ALLOW_ACE
                                            and sid == principal
                                            and not flags & access.INHERIT_ONLY
                                            and mask & access.FILE_ALL_ACCESS
                                            == access.FILE_ALL_ACCESS
                                            and (
                                                principal != PRINCIPAL or flags & TEST_INHERITED_ACE
                                            )
                                            for kind, flags, sid, mask in snapshot.entries
                                        )
                                    )
                                self.assertFalse(snapshot.control & TEST_DACL_PROTECTED)
                                cache_security[path] = snapshot
                    with closing(open_directory(configuration.parent, ())) as directory:
                        handle = windows.open_relative(
                            directory.native_handles[-1],
                            configuration.name,
                            directory=False,
                            access=windows.READ | windows.READ_CONTROL | windows.SYNCHRONIZE,
                        )
                        try:
                            with access.security_snapshot(handle) as (snapshot, _):
                                self.assertEqual(
                                    {entry[2] for entry in snapshot.entries}, {user, PRINCIPAL}
                                )
                                self.assertTrue(
                                    all(entry[1] & TEST_INHERITED_ACE for entry in snapshot.entries)
                                )
                        finally:
                            windows.close(handle)
                    self.assertEqual(resources.prepare_environment(workdir), environment)
                    for path, expected in cache_security.items():
                        with closing(
                            open_directory(
                                path,
                                (),
                                final_access=windows.READ
                                | windows.READ_CONTROL
                                | windows.SYNCHRONIZE,
                            )
                        ) as directory:
                            with access.security_snapshot(directory.native_handles[-1]) as (
                                snapshot,
                                _,
                            ):
                                self.assertEqual(snapshot, expected)
                    probe = configuration.parent / "host-write.txt"
                    probe.write_bytes(b"host access")
                    self.assertEqual(probe.read_bytes(), b"host access")
                    probe.unlink()
                    for path, handle in pins.items():
                        with access.security_snapshot(handle) as (snapshot, _):
                            self.assertEqual(snapshot, before[path])
                finally:
                    windows.protect_private(pins[workdir])


@unittest.skipUnless(os.name == "nt", "requires native Windows and initialized Codex sandbox group")
class NativeToolAccess(unittest.TestCase):
    def test_native_shared_contexts_are_read_only_and_preparation_is_idempotent(self) -> None:
        sid = access.local_group_sid("CodexSandboxUsers")
        principal = windows.sid_text(sid)
        with tempfile.TemporaryDirectory() as temporary:
            store = Path(temporary) / "namespace" / "profile" / "bridge-contexts"
            for scope in ("own", "peer"):
                with access.open_shared_context_directory(store, scope) as directory:
                    with os.fdopen(
                        directory.open_private(
                            "context.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL
                        ),
                        "wb",
                    ) as stream:
                        stream.write(b'{"fixture":true}')
            access._prepare_bridge_access(store, sid)
            with (
                closing(
                    open_directory(
                        store,
                        (),
                        final_access=windows.READ | windows.READ_CONTROL | windows.SYNCHRONIZE,
                    )
                ) as directory,
                ExitStack() as stack,
            ):
                entries = access._context_tree(directory.native_handles[-1], store, stack)
                for handle, required in entries:
                    with access.security_snapshot(handle) as (snapshot, _):
                        self.assertFalse(access.needs_access(snapshot, principal, required))
                        masks = [
                            mask
                            for kind, flags, who, mask in snapshot.entries
                            if who == principal and kind == windows.ALLOW_ACE
                        ]
                        self.assertTrue(masks)
                        self.assertTrue(all(not mask & ~access.READ_EXECUTE for mask in masks))
                with patch.object(access, "grant_access", wraps=access.grant_access) as grant:
                    access._prepare_bridge_access(store, sid)
                    self.assertTrue(grant.called)

    def test_native_bridge_traversal_is_non_inheriting_and_idempotent(self) -> None:
        sid = access.local_group_sid("CodexSandboxUsers")
        principal = windows.sid_text(sid)
        with tempfile.TemporaryDirectory() as temporary, ExitStack() as stack:
            root = Path(temporary) / "store"
            root.mkdir()
            for name in ("own", "peer"):
                scope = root / name
                scope.mkdir()
                (scope / "context.json").write_text("fixture", encoding="utf-8")
            directory = open_directory(
                root, (), final_access=windows.READ | windows.SECURITY_ACCESS | windows.SYNCHRONIZE
            )
            stack.callback(directory.close)
            handle = directory.native_handles[-1]
            windows.protect_private(handle)
            entries = access._asset_tree(handle, root, stack)
            before = {}
            for entry, path in entries:
                with access.security_snapshot(entry) as (snapshot, _):
                    before[path] = snapshot
            self.assertTrue(access.grant_access(handle, sid, windows.DIRECTORY_SEARCH_ACCESS))
            for entry, path in entries:
                with access.security_snapshot(entry) as (after, _):
                    if path == root:
                        access.verify_increment(
                            before[path], after, principal, windows.DIRECTORY_SEARCH_ACCESS
                        )
                    else:
                        self.assertEqual(before[path], after)
            self.assertFalse(access.grant_access(handle, sid, windows.DIRECTORY_SEARCH_ACCESS))

    def test_unc_cwd_and_account_are_never_repaired(self) -> None:
        account = Path(r"\\server\share\user")
        self.assertEqual(access.cwd_ancestors(account / "Documents" / "project", account), ())
        self.assertEqual(access.cwd_ancestors(Path(r"D:\project"), Path(r"C:\Users\user")), ())

    def test_resource_port_never_traverses_fixed_assets_with_native_metadata(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "tool.txt").write_text("fixture", encoding="utf-8")
            principal = windows.sid_text(access.local_group_sid("CodexSandboxUsers"))
            resources = ToolResources(
                (ToolResource("fixture", root),), workspace=root, principal=principal
            )

            async def prepare_twice():
                await resources.prepare("CodexSandboxUsers", cwd=root)
                await resources.prepare("CodexSandboxUsers", cwd=root)

            with (
                patch(
                    "service.platform.toolchain.prepare_tool_access",
                    wraps=access.prepare_tool_access,
                ) as prepare,
                patch(
                    "service.platform.access._asset_tree",
                    side_effect=AssertionError("fixed tree scan"),
                ),
            ):
                asyncio.run(prepare_twice())
            self.assertTrue(all(call.args[0] == () for call in prepare.call_args_list))
            self.assertEqual(prepare.call_count, 2)

    def test_cwd_ancestor_grants_preserve_siblings_and_are_idempotent(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            account = Path(temporary)
            cwd = account / "Documents" / "project" / "session"
            cwd.mkdir(parents=True)
            sibling = account / "Documents" / "other"
            sibling.mkdir()
            principal = windows.sid_text(access.local_group_sid("CodexSandboxUsers"))
            paths = (account, account / "Documents", cwd.parent, cwd, sibling)
            with ExitStack() as stack:
                handles = {}
                before = {}
                for path in paths:
                    pinned = open_directory(
                        path,
                        (),
                        final_access=windows.READ | windows.READ_CONTROL | windows.SYNCHRONIZE,
                    )
                    stack.callback(pinned.close)
                    handles[path] = pinned.native_handles[-1]
                    with access.security_snapshot(handles[path]) as (snapshot, _):
                        before[path] = snapshot
                with patch("service.platform.access.account_directory", return_value=str(account)):
                    access.prepare_tool_access((), "CodexSandboxUsers", cwd=cwd)
                    after = {}
                    for path, handle in handles.items():
                        with access.security_snapshot(handle) as (snapshot, _):
                            after[path] = snapshot
                        if path in (account / "Documents", cwd.parent):
                            access.verify_increment(
                                before[path], after[path], principal, access.DIRECTORY_ATTRIBUTES
                            )
                        else:
                            self.assertEqual(before[path], after[path])
                    access.prepare_tool_access((), "CodexSandboxUsers", cwd=cwd)
                    for path, handle in handles.items():
                        with access.security_snapshot(handle) as (snapshot, _):
                            self.assertEqual(snapshot, after[path])

    def test_reparse_cwd_never_grants_ancestors(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            account = Path(temporary)
            target = account / "target"
            target.mkdir()
            link = account / "linked"
            link.symlink_to(target, target_is_directory=True)
            try:
                with patch("service.platform.access.account_directory", return_value=str(account)):
                    with self.assertRaisesRegex(OSError, "reparse"):
                        access.prepare_tool_access((), "CodexSandboxUsers", cwd=link / "child")
            finally:
                link.unlink()

    def test_missing_actual_cwd_does_not_grant_earlier_ancestors(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            account = Path(temporary)
            parent = account / "Documents"
            parent.mkdir()
            with closing(
                open_directory(
                    parent,
                    (),
                    final_access=windows.READ | windows.READ_CONTROL | windows.SYNCHRONIZE,
                )
            ) as pinned:
                with access.security_snapshot(pinned.native_handles[-1]) as (before, _):
                    pass
                with patch("service.platform.access.account_directory", return_value=str(account)):
                    with self.assertRaises(FileNotFoundError):
                        access.prepare_tool_access((), "CodexSandboxUsers", cwd=parent / "missing")
                with access.security_snapshot(pinned.native_handles[-1]) as (after, _):
                    self.assertEqual(before, after)

    def test_compiler_cache_inherits_workdir_acl_without_private_protection(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            resources = CompilerResources((str(root / "vendor"),))
            environment = resources.prepare_environment(root)
            configuration = Path(environment["FONTCONFIG_FILE"])
            for path in (
                root / ".tool-cache",
                root / ".tool-cache" / "texlive",
                root / ".tool-cache" / "texlive" / "fontconfig",
                configuration.parent,
            ):
                directory = open_directory(
                    path, (), final_access=windows.READ | windows.READ_CONTROL | windows.SYNCHRONIZE
                )
                try:
                    with access.security_snapshot(directory.native_handles[-1]) as (snapshot, _):
                        self.assertFalse(
                            snapshot.control & 0x1000, "cache must inherit sandbox permissions"
                        )
                finally:
                    directory.close()
            directory = open_directory(configuration.parent, ())
            try:
                handle = windows.open_relative(
                    directory.native_handles[-1],
                    configuration.name,
                    directory=False,
                    access=windows.READ | windows.READ_CONTROL | windows.SYNCHRONIZE,
                )
                try:
                    with access.security_snapshot(handle) as (snapshot, _):
                        self.assertFalse(snapshot.control & 0x1000)
                finally:
                    windows.close(handle)
            finally:
                directory.close()

    def test_native_rx_is_idempotent_and_preserves_original_security(self) -> None:
        for auto_inherited in (False, True):
            with self.subTest(auto_inherited=auto_inherited):
                self._verify_native_security(auto_inherited)

    def _verify_native_security(self, auto_inherited: bool) -> None:
        sid = access.local_group_sid("CodexSandboxUsers")
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "nested").mkdir()
            (root / "nested" / "probe.txt").write_text("public tool fixture", encoding="utf-8")
            principal = windows.sid_text(sid)
            with ExitStack() as stack:
                pinned = open_directory(
                    root, (), final_access=windows.READ | windows.READ_CONTROL | windows.SYNCHRONIZE
                )
                stack.callback(pinned.close)
                if auto_inherited:
                    writable = windows.open_relative(
                        pinned.native_handles[-1],
                        "",
                        directory=None,
                        private=False,
                        access=windows.READ
                        | windows.READ_CONTROL
                        | windows.WRITE_DAC
                        | windows.SYNCHRONIZE,
                        share=windows.SHARE_READ | windows.SHARE_WRITE,
                    )
                    try:
                        with access.security_snapshot(writable) as (_, dacl):
                            code = windows._native(windows.SECURITY).SetSecurityInfo(
                                writable,
                                windows.FILE_OBJECT,
                                windows.DACL_INFORMATION,
                                None,
                                None,
                                dacl,
                                None,
                            )
                            self.assertEqual(code, 0)
                        with access.security_snapshot(writable) as (snapshot, _):
                            self.assertTrue(snapshot.control & access.DACL_AUTO_INHERITED)
                    finally:
                        windows.close(writable)
                assets = access._asset_tree(pinned.native_handles[-1], root, stack)
                before = {}
                for handle, path in assets:
                    with access.security_snapshot(handle) as (snapshot, _):
                        before[path] = snapshot
                access.prepare_tool_access((ToolResource("fixture", root),), "CodexSandboxUsers")
                for handle, path in assets:
                    with access.security_snapshot(handle) as (after, _):
                        access.verify_increment(before[path], after, principal)
                    # Already-prepared resources need no writable ACL handle.
                    self.assertFalse(access.grant_access(handle, sid))
            access.prepare_tool_access((ToolResource("fixture", root),), "CodexSandboxUsers")
            directory = open_directory(
                root, (), final_access=windows.READ | windows.READ_CONTROL | windows.SYNCHRONIZE
            )
            try:
                self.assertFalse(access.grant_access(directory.native_handles[-1], sid))
            finally:
                directory.close()
            access.prepare_tool_access((ToolResource("fixture", root),), "CodexSandboxUsers")

    def test_container_metadata_does_not_propagate_to_children(self) -> None:
        principal = windows.sid_text(access.local_group_sid("CodexSandboxUsers"))
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            workspace, installation = root / "Projects", root / "installation"
            home = root / "home"
            home.mkdir()
            workspace.mkdir()
            installation.mkdir()
            for parent, required in (
                (workspace, access.DIRECTORY_ATTRIBUTES),
                (installation, access.DIRECTORY_LOOKUP),
                (home, access.DIRECTORY_ATTRIBUTES),
            ):
                child = parent / "unrelated"
                child.mkdir()
                with (
                    closing(
                        open_directory(
                            parent,
                            (),
                            final_access=windows.READ | windows.READ_CONTROL | windows.SYNCHRONIZE,
                        )
                    ) as pinned,
                    closing(
                        open_directory(
                            child,
                            (),
                            final_access=windows.READ | windows.READ_CONTROL | windows.SYNCHRONIZE,
                        )
                    ) as nested,
                ):
                    with access.security_snapshot(pinned.native_handles[-1]) as (before, _):
                        pass
                    with access.security_snapshot(nested.native_handles[-1]) as (child_before, _):
                        pass
                    access.prepare_tool_access(
                        (),
                        "CodexSandboxUsers",
                        (installation,) if parent == installation else (),
                        workspace if parent == workspace else None,
                        metadata_directories=(
                            ((home, access.DirectoryKind.PRODUCT_HOME),) if parent == home else ()
                        ),
                    )
                    with access.security_snapshot(pinned.native_handles[-1]) as (after, _):
                        access.verify_increment(before, after, principal, required)
                    with access.security_snapshot(nested.native_handles[-1]) as (child_after, _):
                        self.assertEqual(child_before, child_after)
                    self.assertFalse(
                        access.grant_access(
                            pinned.native_handles[-1],
                            access.local_group_sid("CodexSandboxUsers"),
                            required,
                        )
                    )

    def test_hardlinked_asset_is_rejected_before_any_acl_grant(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            first = root / "first.txt"
            first.write_text("fixture", encoding="utf-8")
            os.link(first, root / "second.txt")
            with patch.object(access, "grant_access", wraps=access.grant_access) as grant:
                with self.assertRaisesRegex(OSError, "multiple-link"):
                    access.prepare_tool_access(
                        (ToolResource("fixture", root),), "CodexSandboxUsers"
                    )
                grant.assert_not_called()


def _cid_probe_pdf(*, include_chinese: bool = True, pages: int = 1) -> bytes:
    stream = BytesIO()
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    canvas = Canvas(stream)
    canvas.setFont("STSong-Light", 12)
    canvas.drawString(30, 100, "书深")
    canvas.save()
    document = PdfReader(stream)
    page = document.pages[0]
    fonts = page["/Resources"]["/Font"]
    cid_name = next(name for name in fonts if fonts[name]["/Subtype"] == "/Type0")
    fonts[cid_name][NameObject("/Encoding")] = NameObject("/Identity-H")
    contents = DecodedStreamObject()
    chinese = f"{cid_name} 12 Tf <0d800d27> Tj" if include_chinese else ""
    contents.set_data(f"BT 30 100 Td {chinese} /F1 12 Tf ( ACL 2026) Tj ET".encode())
    page[NameObject("/Contents")] = contents
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_page(page)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


class ToolProbePdfContracts(unittest.TestCase):
    def test_cid_chinese_without_tounicode_passes_content_validation(self):
        payload = _cid_probe_pdf()
        self.assertNotIn("书深", PdfReader(BytesIO(payload)).pages[0].extract_text())
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory).resolve() / "probe.pdf"
            path.write_bytes(payload)
            _validate_probe_pdf(path)

    def test_invalid_size_page_count_and_missing_chinese_remain_rejected(self):
        for payload in (
            b"not a PDF",
            b"%PDF-" + b"0" * PROBE_OUTPUT_LIMIT,
            _cid_probe_pdf(include_chinese=False),
            _cid_probe_pdf(pages=2),
        ):
            with self.subTest(size=len(payload)), tempfile.TemporaryDirectory() as directory:
                path = Path(directory).resolve() / "probe.pdf"
                path.write_bytes(payload)
                with self.assertRaises(PermissionError):
                    _validate_probe_pdf(path)


class ToolVerificationContracts(unittest.IsolatedAsyncioTestCase):
    async def test_verification_stays_inside_unicode_workspace_with_relative_compiler_paths(self):
        resources = ToolResources(
            parse_tool_resources(
                json.dumps(
                    RESOURCES
                    + [{"kind": "texlive", "path": r"C:\Runtime\texlive\reviewed\texlive"}]
                )
            )
        )
        original = DirectoryHandle.mkdir
        creations = []

        def mkdir(directory, name, *arguments, **keywords):
            creations.append((directory.child(name), keywords.get("inherit_acl")))
            return original(directory, name, *arguments, **keywords)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve() / "中文 项目"
            root.mkdir()
            with (
                patch.object(DirectoryHandle, "mkdir", mkdir),
                patch("service.platform.toolchain.open_directory", wraps=open_directory) as opened,
            ):
                async with resources.verification(root, writable=True) as probes:
                    verification = root / ".tool-cache" / "verification"
                    self.assertEqual(
                        creations[:2], [(root / ".tool-cache", True), (verification, True)]
                    )
                    self.assertTrue(all(inherit_acl is True for _, inherit_acl in creations))
                    compiler = next(probe for probe in probes if probe.artifact is not None)
                    artifact = compiler.artifact
                    assert artifact is not None
                    self.assertEqual(artifact.parent.parent, verification)
                    source = artifact.with_suffix(".tex")
                    self.assertEqual(source.read_text(encoding="utf-8"), PROBE_TEX_SOURCE)
                    self.assertEqual(
                        compiler.command[-2:],
                        (
                            "-output-directory=" + artifact.parent.relative_to(root).as_posix(),
                            source.relative_to(root).as_posix(),
                        ),
                    )
                    environment = dict(compiler.environment)
                    self.assertTrue(all(value.isascii() for value in environment.values()))
                    self.assertEqual(environment["FONTCONFIG_FILE"], "fonts.conf")
                    self.assertTrue(
                        (root / environment["FONTCONFIG_PATH"] / "fonts.conf").is_file()
                    )
            self.assertFalse(artifact.parent.exists())
        self.assertTrue(opened.call_args_list)
        self.assertTrue(
            all(
                call.kwargs.get("final_access") == DIRECTORY_ACL_READ_ACCESS
                for call in opened.call_args_list
            )
        )

    async def test_compiler_exit_is_not_a_permission_diagnosis_and_retains_output(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            probe = SandboxProbe("texlive", ("xelatex.exe",), artifact=root / "probe.pdf")
            result = {"exitCode": 5, "stdout": "engine output", "stderr": "编译失败" * 30000}
            with (
                self.assertLogs("service.platform.toolchain", level="WARNING") as logs,
                self.assertRaisesRegex(RuntimeError, "bundled_tool_probe_failed") as raised,
            ):
                await ToolResources(()).validate_probe(probe, result)
            self.assertNotIsInstance(raised.exception, PermissionError)
            evidence = json.loads((root / "scholarseed-probe-result.json").read_text("utf-8"))
            self.assertEqual(evidence["exit_code"], 5)
            self.assertEqual(evidence["stdout"], "engine output")
            self.assertFalse(evidence["stdout_truncated"])
            self.assertTrue(evidence["stderr_truncated"])
            self.assertLessEqual(len(evidence["stderr"].encode("utf-8")), 64 * 1024)
            self.assertNotIn("command", evidence)
            self.assertNotIn("engine output", " ".join(logs.output))
            self.assertNotIn("编译失败", " ".join(logs.output))

    async def test_pdf_validation_failure_retains_output_but_success_does_not(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            probe = SandboxProbe("texlive", ("xelatex.exe",), artifact=root / "probe.pdf")
            probe.artifact.write_bytes(_cid_probe_pdf())
            result = {"exitCode": 0, "stdout": "compiled", "stderr": ""}
            await ToolResources(()).validate_probe(probe, result)
            self.assertFalse((root / "scholarseed-probe-result.json").exists())
            probe.artifact.write_bytes(b"not a PDF")
            with self.assertRaisesRegex(PermissionError, "bundled_tool_probe_pdf_invalid"):
                await ToolResources(()).validate_probe(probe, result)
            evidence = json.loads((root / "scholarseed-probe-result.json").read_text("utf-8"))
            self.assertEqual(evidence["exit_code"], 0)
            self.assertEqual(evidence["stdout"], "compiled")

    async def test_malformed_result_retains_no_fabricated_exit_or_stream(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            probe = SandboxProbe("texlive", ("xelatex.exe",), artifact=root / "probe.pdf")
            with self.assertRaisesRegex(RuntimeError, "bundled_tool_probe_failed"):
                await ToolResources(()).validate_probe(probe, {"exitCode": True, "stderr": []})
            evidence = json.loads((root / "scholarseed-probe-result.json").read_text("utf-8"))
            self.assertIsNone(evidence["exit_code"])
            self.assertIsNone(evidence["stdout"])
            self.assertIsNone(evidence["stderr"])

    async def test_failure_diagnostics_never_overwrite_an_existing_leaf(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            evidence = root / "scholarseed-probe-result.json"
            evidence.write_text("preserve", encoding="utf-8")
            probe = SandboxProbe("texlive", ("xelatex.exe",), artifact=root / "probe.pdf")
            with self.assertRaisesRegex(RuntimeError, "bundled_tool_probe_failed"):
                await ToolResources(()).validate_probe(probe, {"exitCode": 5})
            self.assertEqual(evidence.read_text("utf-8"), "preserve")

    @unittest.skipIf(sys.platform == "win32", "symlink fixture requires POSIX")
    async def test_failure_diagnostics_refuse_a_linked_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            destination = root / "foreign"
            destination.mkdir()
            linked = root / "linked"
            linked.symlink_to(destination, target_is_directory=True)
            probe = SandboxProbe("texlive", ("xelatex.exe",), artifact=linked / "probe.pdf")
            with self.assertRaisesRegex(RuntimeError, "bundled_tool_probe_failed"):
                await ToolResources(()).validate_probe(probe, {"exitCode": 5})
            self.assertEqual(list(destination.iterdir()), [])

    async def test_manifest_covers_packaged_resources_without_read_only_writes(self):
        resources = ToolResources(
            parse_tool_resources(
                json.dumps(
                    RESOURCES
                    + [
                        {
                            "kind": "powershell",
                            "path": r"C:\Runtime\powershell\reviewed\powershell",
                        },
                        {"kind": "electron", "path": r"C:\Runtime\electron\reviewed"},
                        {"kind": "texlive", "path": r"C:\Runtime\texlive\reviewed\texlive"},
                    ]
                )
            )
        )
        resources = replace(
            resources,
            electron_executable=Path(r"C:\Runtime\electron\reviewed\ScholarSeedEngine.exe"),
        )
        with tempfile.TemporaryDirectory() as directory:
            cwd = Path(directory)
            async with resources.verification(cwd, writable=False) as probes:
                electron = next(probe for probe in probes if probe.kind == "electron")
                self.assertEqual(electron.command[0], str(resources.electron_executable))
                self.assertEqual(
                    {probe.kind for probe in probes},
                    {"python", "libraries", "launchers", "powershell", "electron", "texlive"},
                )
                self.assertTrue(all(probe.artifact is None for probe in probes))
                self.assertTrue(
                    all(probe.command[0].endswith((".exe", ".cmd")) for probe in probes)
                )
                self.assertEqual(list(cwd.iterdir()), [])

    async def test_dependencies_use_interpreter_site_packages_not_application_root(self):
        libraries = Path(__file__).resolve().parents[1]
        result = subprocess.run(
            [sys.executable, "-I", "-B", "-c", PROBE_LIBRARIES_CODE, str(libraries)],
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        value = json.loads(result.stdout)
        self.assertEqual(value["event"], "libraries_ready")
        self.assertEqual(Path(value["root"]), libraries)

    async def test_dependencies_reject_shadow_package_in_application_libraries(self):
        with tempfile.TemporaryDirectory() as directory:
            libraries = Path(directory)
            (libraries / "service").mkdir()
            (libraries / "service" / "__init__.py").write_text("")
            (libraries / "pydantic").mkdir()
            (libraries / "pydantic" / "__init__.py").write_text(
                "class TypeAdapter:\n"
                " def __init__(self, value): pass\n"
                " def validate_python(self, value): return value\n"
            )
            result = subprocess.run(
                [sys.executable, "-I", "-B", "-c", PROBE_LIBRARIES_CODE, str(libraries)],
                capture_output=True,
                text=True,
                timeout=30,
            )
            self.assertNotEqual(result.returncode, 0)

    async def test_probe_result_requires_real_exit_and_expected_origin(self):
        resources = ToolResources(())
        probe = SandboxProbe(
            "python", ("frozen.exe",), expected=(("event", "ready"), ("root", "frozen"))
        )
        await resources.validate_probe(
            probe, {"exitCode": 0, "stdout": '{"event":"ready","root":"frozen"}'}
        )
        for result, error_type in (
            ({"exitCode": True, "stdout": "{}"}, RuntimeError),
            ({"exitCode": 0, "stdout": "{}"}, PermissionError),
            ({"exitCode": 0, "stdout": '{"event":"ready","root":"host"}'}, PermissionError),
            ({"exitCode": 1, "stdout": '{"event":"ready","root":"frozen"}'}, RuntimeError),
        ):
            with self.subTest(result=result), self.assertRaises(error_type):
                await resources.validate_probe(probe, result)

    async def test_probe_cleanup_refuses_a_replaced_owned_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            owned = root / "probe"
            owned.mkdir()
            with closing(open_directory(root, ("probe",))) as handle:
                expected = handle.identity()
            owned.rename(root / "old-probe")
            owned.mkdir()
            (owned / "preserve").write_text("foreign content")
            with self.assertRaises(OSError):
                remove_tree(root, ("probe",), expected=expected)
            self.assertEqual((owned / "preserve").read_text(), "foreign content")


if __name__ == "__main__":
    unittest.main()
