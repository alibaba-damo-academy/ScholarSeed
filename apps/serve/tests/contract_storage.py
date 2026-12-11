"""Cross-platform contracts for the pinned product filesystem boundary."""

from __future__ import annotations

import ctypes
import errno
import os
import stat
import subprocess
import tempfile
import unittest
from contextlib import closing
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from unittest.mock import Mock, patch

from service.platform import storage, windows
from service.platform.storage import (
    NOFOLLOW,
    NONBLOCK,
    FilePublicationConflict,
    WorkspaceRootLocationError,
    filesystem_path,
    grant_current_user_directory_access,
    open_directory,
    preserve_mode,
    publish_exact_bytes,
    restrict_private_directory,
    stable_read_matches,
    verify_workspace_root_access,
)

PAYLOAD = b"storage-contract"
FILE_MODE = 0o600
DEVICE = 1
INODE = 2
REPLACEMENT_INODE = 9
MODIFIED_AT = 3
CREATED_AT = 4
CHANGED_AT = 5


@dataclass(frozen=True)
class StatIdentity:
    st_dev: int = DEVICE
    st_ino: int = INODE
    st_size: int = len(PAYLOAD)
    st_mtime_ns: int = MODIFIED_AT
    st_ctime_ns: int = CREATED_AT


def _identity(
    *, inode: int = INODE, size: int = len(PAYLOAD), changed_at: int = CREATED_AT
) -> StatIdentity:
    return StatIdentity(st_ino=inode, st_size=size, st_ctime_ns=changed_at)


class StorageContract(unittest.TestCase):
    def test_windows_context_search_crosses_unreadable_ancestors_but_reads_leaf(self) -> None:
        root = PureWindowsPath(r"C:\Users\Administrator\.ss-debug\home\bridge-contexts\scope")
        selected_os = Mock(wraps=os)
        selected_os.name = storage.WINDOWS_PLATFORM
        kernel = Mock(CloseHandle=Mock(return_value=True))
        opened = []

        def relative(parent, name, **options):
            if name == "Administrator" and options["access"] != windows.DIRECTORY_SEARCH_ACCESS:
                raise PermissionError("ancestor permits traversal, not reading")
            opened.append((parent, name, options))
            return len(opened) + 1

        with (
            patch.object(storage, "os", selected_os),
            patch.object(storage, "Path", PureWindowsPath),
            patch.object(storage, "_KERNEL32", kernel),
            patch.object(storage, "_open_windows_directory", return_value=1),
            patch.object(windows, "open_relative", side_effect=relative),
            patch.object(windows, "close"),
        ):
            with self.assertRaises(PermissionError):
                storage.open_private_directory(root, ())
            opened.clear()
            kernel.CloseHandle.reset_mock()
            with closing(storage.open_private_directory(root, (), search_ancestors=True)) as handle:
                self.assertEqual(handle.path, root)
                self.assertEqual(handle.native_handles, tuple(range(1, len(root.parts) + 1)))
            for parent, name, options in opened:
                is_ancestor = name != "scope"
                self.assertEqual(options["search_only"], is_ancestor)
                self.assertEqual(
                    options["access"],
                    (
                        windows.DIRECTORY_SEARCH_ACCESS
                        if is_ancestor
                        else windows.READ | windows.SYNCHRONIZE
                    ),
                )
                self.assertEqual(parent, root.parts.index(name))
            self.assertEqual(
                [call.args[0] for call in kernel.CloseHandle.call_args_list],
                list(reversed(range(1, len(root.parts) + 1))),
            )
            with self.assertRaises(ValueError):
                storage.open_private_directory(root, ("new",), search_ancestors=True)

    def test_windows_search_handles_reject_reparses_at_open_without_attribute_reads(self) -> None:
        with patch.object(windows, "NT") as native, patch.object(windows, "KERNEL") as kernel:

            def create(
                handle,
                access,
                attributes,
                _status,
                _size,
                _attrs,
                share,
                disposition,
                options,
                *_args,
            ):
                actual = ctypes.cast(attributes, ctypes.POINTER(windows.ObjectAttributes)).contents
                self.assertEqual(actual.root, DEVICE)
                self.assertEqual(access, windows.TRAVERSE)
                self.assertEqual(disposition, windows.OPEN)
                self.assertEqual(
                    actual.attributes, windows.OBJECT_CASE_INSENSITIVE | windows.OBJECT_DONT_REPARSE
                )
                self.assertEqual(options, windows.DIRECTORY)
                self.assertEqual(share, windows.SHARE_READ | windows.SHARE_WRITE)
                ctypes.cast(handle, ctypes.POINTER(wintypes.HANDLE))[0] = INODE
                return 0

            native.NtCreateFile.side_effect = create
            handle = windows.open_relative(
                DEVICE,
                "ancestor",
                directory=True,
                private=False,
                access=windows.DIRECTORY_SEARCH_ACCESS,
                share=windows.SHARE_READ | windows.SHARE_WRITE,
                search_only=True,
            )
            self.assertEqual(handle, INODE)
            kernel.GetFileInformationByHandleEx.assert_not_called()
            kernel.GetFileInformationByHandle.assert_not_called()
            windows.close(handle)
            kernel.CloseHandle.assert_called_once_with(INODE)

    def test_windows_search_rejects_creation_and_preserves_open_failures(self) -> None:
        with patch.object(windows, "NT") as native, patch.object(windows, "KERNEL") as kernel:
            valid = {
                "directory": True,
                "access": windows.DIRECTORY_SEARCH_ACCESS,
                "search_only": True,
            }
            for invalid in (
                {"directory": False},
                {"directory": None},
                {"disposition": windows.OPEN_IF},
                {"disposition": windows.CREATE},
                {"inherit_acl": True},
                {"access": windows.READ},
                {"access": windows.TRAVERSE | windows.SYNCHRONIZE},
            ):
                with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                    windows.open_relative(DEVICE, "ancestor", **{**valid, **invalid})
            native.NtCreateFile.assert_not_called()
            # Access denied, encountered reparse, and unsupported native options
            # must all fail without retrying with broader rights or following links.
            for code in (5, 1920, 87):
                native.NtCreateFile.reset_mock()
                native.NtCreateFile.return_value = -1
                native.RtlNtStatusToDosError.return_value = code
                with self.subTest(code=code), self.assertRaises(OSError):
                    windows.open_relative(DEVICE, "ancestor", **valid)
                native.NtCreateFile.assert_called_once()
            kernel.GetFileInformationByHandleEx.assert_not_called()
            kernel.CloseHandle.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows search-only directory and junction admission")
    def test_windows_search_opens_own_file_and_rejects_linked_ancestors_and_leaf(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            target = root / "target"
            with closing(storage.open_private_directory(root, ("target", "scope"))) as directory:
                with os.fdopen(
                    directory.open_private("context.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL),
                    "wb",
                ) as stream:
                    stream.write(PAYLOAD)
            with closing(
                storage.open_private_directory(target / "scope", (), search_ancestors=True)
            ) as directory:
                with os.fdopen(directory.open_private("context.json", os.O_RDONLY), "rb") as stream:
                    self.assertEqual(stream.read(), PAYLOAD)
            alias = root / "alias"
            subprocess.run(
                ["cmd", "/d", "/c", "mklink", "/J", str(alias), str(target)],
                check=True,
                capture_output=True,
            )
            try:
                for path in (alias, alias / "scope"):
                    with self.subTest(path=path), self.assertRaises(OSError):
                        with closing(
                            storage.open_private_directory(path, (), search_ancestors=True)
                        ):
                            pass
            finally:
                alias.rmdir()

    @unittest.skipUnless(os.name == "posix", "POSIX search-only ancestor handles")
    def test_search_only_ancestors_preserve_no_follow_and_cannot_create(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            leaf = root / "private" / "own"
            leaf.mkdir(parents=True, mode=0o700)
            with closing(storage.open_private_directory(leaf, (), search_ancestors=True)) as handle:
                self.assertEqual(handle.path, leaf)
            alias = root / "alias"
            alias.symlink_to(leaf.parent, target_is_directory=True)
            with self.assertRaises(OSError):
                storage.open_private_directory(alias / leaf.name, (), search_ancestors=True)
            with self.assertRaises(ValueError):
                open_directory(root, ("new",), search_ancestors=True, create=True)
            self.assertFalse((root / "new").exists())

    def test_copy_tree_owns_independent_bytes_and_preserves_relative_names(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            source = root / "source"
            (source / "中文目录").mkdir(parents=True)
            original = source / "中文目录" / "data.bin"
            original.write_bytes(bytes(range(256)))
            target = root / "target"
            storage.copy_tree(source, target)
            copied = target / original.relative_to(source)
            self.assertEqual(copied.read_bytes(), original.read_bytes())
            copied.write_bytes(b"branch")
            self.assertEqual(original.read_bytes(), bytes(range(256)))
            storage.copy_tree(target, root / "grandchild")
            copied.unlink()
            self.assertEqual(
                (root / "grandchild" / original.relative_to(source)).read_bytes(), b"branch"
            )

    def test_copy_tree_preserves_an_existing_nonempty_destination(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            source, target = root / "source", root / "target"
            source.mkdir()
            target.mkdir()
            (target / "keep").write_bytes(b"existing")
            with self.assertRaises(FileExistsError):
                storage.copy_tree(source, target)
            self.assertEqual((target / "keep").read_bytes(), b"existing")

    def test_copy_tree_rejects_linked_directories_and_cleans_partial_destination(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            source, target = root / "source", root / "target"
            source.mkdir()
            (source / "first").write_bytes(b"copied before failure")
            if os.name == "nt":
                subprocess.run(
                    ["cmd", "/c", "mklink", "/J", str(source / "link"), str(root)],
                    check=True,
                    capture_output=True,
                )
            else:
                (source / "link").symlink_to(root, target_is_directory=True)
            with self.assertRaises(OSError):
                storage.copy_tree(source, target)
            self.assertFalse(target.exists())

    @unittest.skipIf(os.name == "nt", "POSIX descriptor readlink")
    def test_readlink_is_pinned_read_only_and_does_not_relax_regular_open(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            (root / "target").write_bytes(PAYLOAD)
            (root / "alias").symlink_to("target")
            with closing(open_directory(root, ())) as handle:
                self.assertEqual(handle.readlink("alias"), "target")
                with self.assertRaises(OSError):
                    handle.open_regular("alias")
                for name in ("../alias", "directory/alias", "/alias"):
                    with self.subTest(name=name), self.assertRaises((ValueError, OSError)):
                        handle.readlink(name)
                self.assertEqual((root / "target").read_bytes(), PAYLOAD)
            with self.assertRaises(OSError):
                handle.readlink("alias")

    def test_directory_rename_is_exclusive_and_preserves_contents(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            (root / "old").mkdir()
            (root / "old" / "data").write_bytes(PAYLOAD)
            (root / "occupied").mkdir()
            with closing(open_directory(root, ())) as directory:
                with self.assertRaises(OSError):
                    directory.rename_directory("old", "occupied")
                self.assertEqual((root / "old" / "data").read_bytes(), PAYLOAD)
                directory.rename_directory("old", "moved")
            self.assertFalse((root / "old").exists())
            self.assertEqual((root / "moved" / "data").read_bytes(), PAYLOAD)

    @unittest.skipIf(os.name == "nt", "Windows junction coverage requires the native fixture")
    def test_directory_rename_rejects_link_source_and_destination(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            (root / "owned").mkdir()
            (root / "external").mkdir()
            (root / "link").symlink_to(root / "external", target_is_directory=True)
            with closing(open_directory(root, ())) as directory:
                with self.assertRaises(OSError):
                    directory.rename_directory("link", "moved")
                with self.assertRaises(OSError):
                    directory.rename_directory("owned", "link")
            self.assertTrue((root / "owned").is_dir())
            self.assertTrue((root / "external").is_dir())

    def test_directory_handle_identity_matches_path_stat(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            observed = root.stat()
            with closing(open_directory(root, ())) as directory:
                self.assertEqual(directory.identity(), (observed.st_dev, observed.st_ino))

    def test_remove_nested_tree_preserves_sibling(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            nested = root / "task" / "outputs"
            nested.mkdir(parents=True)
            (nested / "result.txt").write_bytes(PAYLOAD)
            sibling = root / "keep.txt"
            sibling.write_bytes(PAYLOAD)
            storage.remove_tree(root, ("task",))
            self.assertFalse((root / "task").exists())
            self.assertEqual(sibling.read_bytes(), PAYLOAD)

    def test_remove_tree_rejects_changed_directory_identity(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            child = root / "task"
            child.mkdir()
            sentinel = child / "keep.txt"
            sentinel.write_bytes(PAYLOAD)
            with patch.object(storage.DirectoryHandle, "identity", return_value=(DEVICE, INODE)):
                with self.assertRaises(OSError) as caught:
                    storage.remove_tree(root, (child.name,))
            self.assertEqual(caught.exception.errno, errno.ESTALE)
            self.assertEqual(sentinel.read_bytes(), PAYLOAD)

    def test_inherited_directory_creation_uses_pinned_parent_and_closes_handle(self) -> None:
        parent = storage.DirectoryHandle(Path.cwd(), native_handles=(DEVICE,))
        with (
            patch.object(windows, "open_relative", return_value=INODE) as opened,
            patch.object(windows, "close") as closed,
            patch.object(storage.os, "mkdir") as mkdir,
        ):
            parent.mkdir("cache", inherit_acl=True)
            opened.assert_called_once_with(
                DEVICE,
                "cache",
                directory=True,
                disposition=windows.CREATE,
                inherit_acl=True,
                share=windows.SHARE_READ | windows.SHARE_WRITE,
            )
            closed.assert_called_once_with(INODE)
            mkdir.assert_not_called()

    def test_inherited_directory_creation_preserves_existing_and_denied_entries(self) -> None:
        parent = storage.DirectoryHandle(Path.cwd(), native_handles=(DEVICE,))
        for error in (FileExistsError("existing"), PermissionError("denied")):
            with self.subTest(error=type(error)):
                with (
                    patch.object(windows, "open_relative", side_effect=error),
                    patch.object(windows, "close") as closed,
                    patch.object(windows, "protect_private") as protected,
                ):
                    with self.assertRaises(type(error)) as caught:
                        parent.mkdir("cache", inherit_acl=True)
                    self.assertIs(caught.exception, error)
                    closed.assert_not_called()
                    protected.assert_not_called()

    def test_windows_inherited_creation_adds_only_host_grant_and_frees_descriptor(self) -> None:
        user = "S-1-5-21-1-2-3-1000"

        def convert(_text, _revision, pointer, _size):
            ctypes.cast(pointer, ctypes.POINTER(wintypes.LPVOID))[0] = INODE
            return True

        def parent_security(parent, kind, information, _owner, _group, _dacl, _sacl, pointer):
            self.assertEqual(
                (parent, kind, information), (DEVICE, windows.FILE_OBJECT, windows.DACL_INFORMATION)
            )
            ctypes.cast(pointer, ctypes.POINTER(wintypes.LPVOID))[0] = MODIFIED_AT
            return 0

        def process_token(_process, access, pointer):
            self.assertEqual(access, windows.TOKEN_QUERY | windows.TOKEN_DUPLICATE)
            ctypes.cast(pointer, ctypes.POINTER(wintypes.HANDLE))[0] = CREATED_AT
            return True

        def inherit(parent, creator, pointer, object_type, container, flags, token, mapping):
            self.assertEqual((parent.value, creator.value), (MODIFIED_AT, INODE))
            self.assertIsNone(object_type)
            self.assertTrue(container)
            self.assertEqual(flags, windows.SEF_DACL_AUTO_INHERIT)
            self.assertEqual(token.value, CREATED_AT)
            generic = ctypes.cast(mapping, ctypes.POINTER(windows.GenericMapping)).contents
            self.assertEqual(
                (generic.read, generic.write, generic.execute, generic.all),
                (0x120089, 0x120116, 0x1200A0, 0x1F01FF),
            )
            ctypes.cast(pointer, ctypes.POINTER(wintypes.LPVOID))[0] = REPLACEMENT_INODE
            return True

        for inherit_acl in (False, True):
            with (
                self.subTest(inherit_acl=inherit_acl),
                patch.object(windows, "current_sid", return_value=user),
                patch.object(windows, "SECURITY") as security,
                patch.object(windows, "NT") as native,
                patch.object(windows, "KERNEL") as kernel,
            ):
                security.ConvertStringSecurityDescriptorToSecurityDescriptorW.side_effect = convert
                security.GetSecurityInfo.side_effect = parent_security
                security.OpenProcessToken.side_effect = process_token
                security.CreatePrivateObjectSecurityEx.side_effect = inherit

                def create(_handle, _access, attributes, *_args):
                    actual = ctypes.cast(
                        attributes, ctypes.POINTER(windows.ObjectAttributes)
                    ).contents
                    self.assertEqual(actual.root, DEVICE)
                    self.assertEqual(actual.security, REPLACEMENT_INODE if inherit_acl else INODE)
                    return -1

                native.NtCreateFile.side_effect = create
                native.RtlNtStatusToDosError.return_value = windows.ERROR_ALREADY_EXISTS
                with self.assertRaises(FileExistsError):
                    windows.open_relative(
                        DEVICE,
                        "cache",
                        directory=True,
                        disposition=windows.CREATE,
                        inherit_acl=inherit_acl,
                    )
                descriptor = (
                    security.ConvertStringSecurityDescriptorToSecurityDescriptorW.call_args.args[0]
                )
                expected = (
                    f"O:{user}D:(A;OICI;FA;;;{user})"
                    if inherit_acl
                    else f"O:{user}D:P(A;;FA;;;{user})(A;;FA;;;SY)"
                )
                self.assertEqual(descriptor, expected)
                self.assertEqual(
                    [call.args[0].value for call in kernel.LocalFree.call_args_list],
                    [MODIFIED_AT, INODE] if inherit_acl else [INODE],
                )
                if inherit_acl:
                    security.CreatePrivateObjectSecurityEx.assert_called_once()
                    security.DestroyPrivateObjectSecurity.assert_called_once()
                    pointer = security.DestroyPrivateObjectSecurity.call_args.args[0]
                    self.assertEqual(
                        ctypes.cast(pointer, ctypes.POINTER(wintypes.LPVOID))[0], REPLACEMENT_INODE
                    )
                    kernel.CloseHandle.assert_called_once_with(CREATED_AT)
                else:
                    security.GetSecurityInfo.assert_not_called()
                    security.CreatePrivateObjectSecurityEx.assert_not_called()
                    security.DestroyPrivateObjectSecurity.assert_not_called()
                    kernel.CloseHandle.assert_not_called()

    def test_windows_inheritance_errors_never_fall_back_to_host_only_creation(self) -> None:
        for failed_stage in ("parent", "token", "inherit"):
            with (
                self.subTest(stage=failed_stage),
                patch.object(windows, "current_sid", return_value="S-1-5-21-1-2-3-1000"),
                patch.object(windows, "GET_LAST_ERROR", return_value=5),
                patch.object(windows, "SECURITY") as security,
                patch.object(windows, "NT") as native,
                patch.object(windows, "KERNEL") as kernel,
            ):

                def convert(_text, _revision, pointer, _size):
                    ctypes.cast(pointer, ctypes.POINTER(wintypes.LPVOID))[0] = INODE
                    return True

                def parent_security(*args):
                    if failed_stage == "parent":
                        return 5
                    ctypes.cast(args[-1], ctypes.POINTER(wintypes.LPVOID))[0] = MODIFIED_AT
                    return 0

                def process_token(_process, _access, pointer):
                    if failed_stage == "token":
                        return False
                    ctypes.cast(pointer, ctypes.POINTER(wintypes.HANDLE))[0] = CREATED_AT
                    return True

                security.ConvertStringSecurityDescriptorToSecurityDescriptorW.side_effect = convert
                security.GetSecurityInfo.side_effect = parent_security
                security.OpenProcessToken.side_effect = process_token
                security.CreatePrivateObjectSecurityEx.return_value = False
                with self.assertRaises(OSError):
                    windows.open_relative(
                        DEVICE,
                        "cache",
                        directory=True,
                        disposition=windows.CREATE,
                        inherit_acl=True,
                    )
                native.NtCreateFile.assert_not_called()
                security.SetSecurityInfo.assert_not_called()
                self.assertEqual(
                    [call.args[0].value for call in kernel.LocalFree.call_args_list],
                    [INODE] if failed_stage == "parent" else [MODIFIED_AT, INODE],
                )
                if failed_stage == "inherit":
                    kernel.CloseHandle.assert_called_once_with(CREATED_AT)
                else:
                    kernel.CloseHandle.assert_not_called()

    def test_windows_inherited_creation_rejects_existing_object_operations(self) -> None:
        for fields in (
            {"disposition": windows.OPEN},
            {"disposition": windows.OPEN_IF},
            {"directory": False},
            {"private": False},
        ):
            with self.subTest(fields=fields), patch.object(windows, "NT") as native:
                arguments = {"directory": True, "disposition": windows.CREATE, **fields}
                with self.assertRaises(ValueError):
                    windows.open_relative(DEVICE, "cache", inherit_acl=True, **arguments)
                native.NtCreateFile.assert_not_called()

    def test_windows_tree_deletion_enumerates_pinned_handle_and_releases_on_failure(self) -> None:
        parent = storage.DirectoryHandle(Path.cwd(), native_handles=(DEVICE,))
        identity = Mock(st_mode=stat.S_IFDIR, st_dev=DEVICE, st_ino=INODE)
        for stage in ("success", "enumeration", "deletion", "quota"):
            failure = PermissionError(stage)
            with (
                self.subTest(stage=stage),
                patch.object(storage.DirectoryHandle, "stat", return_value=identity),
                patch.object(windows, "open_relative", return_value=INODE) as opened,
                patch.object(windows, "identity", return_value=(DEVICE, INODE)),
                patch.object(windows, "entries", return_value=()) as entries,
                patch.object(windows, "remove") as removed,
                patch.object(storage, "_KERNEL32") as kernel,
                patch.object(
                    storage, "_open_windows_directory", side_effect=AssertionError("reopen")
                ),
                patch.object(storage, "TREE_ENTRY_LIMIT", 2),
            ):
                if stage == "quota":
                    entries.return_value = ("one", "two")
                    with self.assertRaises(OSError) as caught:
                        storage._remove_tree_child(parent, "task")
                    self.assertEqual(caught.exception.errno, errno.ENOSPC)
                elif stage != "success":
                    if stage == "enumeration":
                        entries.side_effect = failure
                    else:
                        removed.side_effect = failure
                    with self.assertRaises(PermissionError) as caught:
                        storage._remove_tree_child(parent, "task")
                    self.assertIs(caught.exception, failure)
                else:
                    storage._remove_tree_child(parent, "task")
                opened.assert_called_once_with(
                    DEVICE,
                    "task",
                    directory=True,
                    private=False,
                    access=windows.DELETE
                    | storage.FILE_READ_ATTRIBUTES
                    | storage._WIN_FILE_LIST_DIRECTORY
                    | storage.SYNCHRONIZE,
                    share=windows.SHARE_READ | windows.SHARE_WRITE,
                )
                entries.assert_called_once_with(INODE, storage.TREE_ENTRY_LIMIT)
                self.assertEqual(removed.call_count, int(stage in {"success", "deletion"}))
                kernel.CloseHandle.assert_called_once_with(INODE)

    @unittest.skipUnless(os.name == "nt", "Windows directory sharing contract")
    def test_windows_tree_deletion_releases_handles_after_external_occupation(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            nested = root / "task" / "outputs"
            nested.mkdir(parents=True)
            sentinel = nested / "result.txt"
            sentinel.write_bytes(PAYLOAD)
            with sentinel.open("rb"):
                with self.assertRaises(PermissionError) as caught:
                    storage.remove_tree(root, ("task",))
                self.assertEqual(caught.exception.winerror, 32)
                self.assertEqual(sentinel.read_bytes(), PAYLOAD)
            (root / "task").rename(root / "released")
            storage.remove_tree(root, ("released",))
            self.assertFalse((root / "released").exists())

    @unittest.skipUnless(os.name == "nt", "Windows junction deletion contract")
    def test_windows_tree_deletion_rejects_junction_and_preserves_target(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            task = root / "task"
            task.mkdir()
            outside = root / "outside"
            outside.mkdir()
            sentinel = outside / "keep.txt"
            sentinel.write_bytes(PAYLOAD)
            junction = task / "linked"
            subprocess.run(
                ["cmd", "/d", "/c", "mklink", "/J", str(junction), str(outside)],
                check=True,
                capture_output=True,
            )
            try:
                with self.assertRaises(OSError):
                    storage.remove_tree(root, ("task",))
                self.assertEqual(sentinel.read_bytes(), PAYLOAD)
            finally:
                junction.rmdir()
            storage.remove_tree(root, ("task",))
            self.assertEqual(sentinel.read_bytes(), PAYLOAD)

    def test_metadata_directory_enumeration_preserves_identity_acl_and_quota(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            (root / "one.txt").write_bytes(b"one")
            (root / "子目录").mkdir()
            before = (
                self.directory_dacl(root) if os.name == "nt" else stat.S_IMODE(root.stat().st_mode)
            )
            with closing(open_directory(root, ())) as directory:
                identity = directory.identity()
                self.assertEqual(set(directory.names(3)), {"one.txt", "子目录"})
                self.assertEqual(set(directory.names(3)), {"one.txt", "子目录"})
                self.assertEqual(directory.identity(), identity)
                with self.assertRaises(OSError) as caught:
                    directory.names(1)
                self.assertEqual(caught.exception.errno, errno.ENOSPC)
            after = (
                self.directory_dacl(root) if os.name == "nt" else stat.S_IMODE(root.stat().st_mode)
            )
            self.assertEqual(before, after)

    def test_posix_root_keeps_owner_mode_and_descriptor_validation(self) -> None:
        root = Path.cwd()
        for owner in (True, False):
            with (
                patch.object(storage, "os", wraps=os) as posix,
                patch.object(storage, "open_directory") as opened,
                patch.object(storage, "validate_private_descriptor") as validate,
                patch.object(windows, "restrict_private") as restrict,
            ):
                posix.name = "posix"
                posix.getuid = Mock(return_value=1)
                posix.fstat.return_value = Mock(st_uid=1 if owner else 2, st_mode=0o40755)
                posix.fchmod = Mock()
                if owner:
                    restrict_private_directory(root)
                    posix.fchmod.assert_called_once_with(opened.return_value.fileno(), 0o700)
                    validate.assert_called_once_with(opened.return_value.fileno(), directory=True)
                else:
                    with self.assertRaises(PermissionError):
                        restrict_private_directory(root)
                    posix.fchmod.assert_not_called()
                    validate.assert_not_called()
                opened.assert_called_once_with(storage.canonical_root(root), ())
                opened.return_value.close.assert_called_once()
                restrict.assert_not_called()

    def directory_dacl(self, path: Path) -> bytes:
        with closing(open_directory(path, (), final_access=windows.READ_CONTROL)) as directory:
            query = windows.NT.NtQuerySecurityObject
            query.argtypes = [
                wintypes.HANDLE,
                wintypes.DWORD,
                wintypes.LPVOID,
                wintypes.DWORD,
                ctypes.POINTER(wintypes.DWORD),
            ]
            query.restype = ctypes.c_long
            length = wintypes.DWORD()
            query(
                directory.native_handles[-1],
                windows.DACL_INFORMATION,
                None,
                0,
                ctypes.byref(length),
            )
            self.assertGreater(length.value, 0)
            descriptor = ctypes.create_string_buffer(length.value)
            self.assertEqual(
                query(
                    directory.native_handles[-1],
                    windows.DACL_INFORMATION,
                    descriptor,
                    length.value,
                    ctypes.byref(length),
                ),
                0,
            )
            return descriptor.raw

    @unittest.skipUnless(os.name == "nt", "Windows private root ACL migration")
    def test_product_root_restricts_acl_without_rewriting_children_or_content(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            parent = Path(temporary).resolve()
            root = parent / "home"
            root.mkdir()
            # Host TEMP may already inherit a private DACL. Establish the migration
            # precondition explicitly on this disposable fixture, before its children.
            subprocess.run(
                ["icacls", str(root), "/grant", "*S-1-1-0:(OI)(CI)M"],
                check=True,
                capture_output=True,
            )
            with closing(open_directory(root, (), final_access=windows.READ_CONTROL)) as directory:
                with self.assertRaises(PermissionError):
                    windows.validate_private(directory.native_handles[-1])
            content = root / "existing.txt"
            content.write_bytes(PAYLOAD)
            child = root / "workspace"
            child.mkdir()
            untouched = {path: self.directory_dacl(path) for path in (parent, child)}
            identities = {path: path.stat().st_ino for path in (root, content, child)}
            with closing(
                open_directory(parent, (), final_access=windows.READ_CONTROL)
            ) as directory:
                parent_identity = windows.identity(directory.native_handles[-1])
            with patch.object(windows, "protect_private", wraps=windows.protect_private) as protect:
                restrict_private_directory(root)
                with closing(storage.open_private_directory(root, ())):
                    pass
                restrict_private_directory(root)
                protect.assert_called_once()
            self.assertEqual(content.read_bytes(), PAYLOAD)
            for path, identity in identities.items():
                self.assertEqual(path.stat().st_ino, identity)
            for path, dacl in untouched.items():
                with self.subTest(path=path):
                    self.assertEqual(self.directory_dacl(path), dacl)
            with closing(
                open_directory(parent, (), final_access=windows.READ_CONTROL)
            ) as directory:
                self.assertEqual(windows.identity(directory.native_handles[-1]), parent_identity)

    @unittest.skipUnless(os.name == "nt", "Windows private root ACL idempotence")
    def test_product_root_keeps_an_already_private_acl_unchanged(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            with closing(
                open_directory(root, (), final_access=windows.SECURITY_ACCESS | windows.SYNCHRONIZE)
            ) as directory:
                windows.protect_private(directory.native_handles[-1], propagate=False)
            before = self.directory_dacl(root)
            identity = root.stat().st_ino
            with patch.object(windows, "protect_private", wraps=windows.protect_private) as protect:
                restrict_private_directory(root)
                restrict_private_directory(root)
                with closing(storage.open_private_directory(root, ())):
                    pass
                protect.assert_not_called()
            self.assertEqual(self.directory_dacl(root), before)
            self.assertEqual(root.stat().st_ino, identity)

    @unittest.skipUnless(os.name == "nt", "Windows private root ownership")
    def test_product_root_refuses_foreign_owner_without_setting_acl(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            with (
                patch.object(windows, "_private_owner", return_value=False),
                patch.object(windows, "protect_private") as protect,
                self.assertRaises(PermissionError),
            ):
                restrict_private_directory(Path(temporary).resolve())
            protect.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows private root reparse boundary")
    def test_product_root_rejects_junction_without_changing_target_acl(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            parent = Path(temporary).resolve()
            target, junction = parent / "target", parent / "junction"
            target.mkdir()
            before = self.directory_dacl(target)
            subprocess.run(
                [
                    str(Path(os.environ["SystemRoot"]) / "System32" / "cmd.exe"),
                    "/d",
                    "/c",
                    "mklink",
                    "/J",
                    str(junction),
                    str(target),
                ],
                capture_output=True,
                check=True,
            )
            try:
                with self.assertRaises(OSError):
                    restrict_private_directory(junction)
                self.assertEqual(self.directory_dacl(target), before)
            finally:
                junction.rmdir()

    @unittest.skipIf(os.name == "nt", "POSIX directory modes")
    def test_product_root_restricts_legacy_mode_without_changing_content(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            content = root / "existing.txt"
            content.write_text("keep", encoding="utf-8")
            root.chmod(0o755)
            restrict_private_directory(root)
            self.assertEqual(stat.S_IMODE(root.stat().st_mode), 0o700)
            self.assertEqual(content.read_text(encoding="utf-8"), "keep")

    @unittest.skipIf(os.name == "nt", "POSIX directory modes")
    def test_product_root_rejects_symlink_without_rewriting_target(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            target = root / "target"
            target.mkdir(mode=0o755)
            target.chmod(0o755)
            alias = root / "alias"
            alias.symlink_to(target, target_is_directory=True)
            with self.assertRaises(OSError):
                restrict_private_directory(alias)
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o755)

    def test_private_child_does_not_require_or_rewrite_private_parent(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            if os.name != "nt":
                root.chmod(0o755)
            parent_mode = stat.S_IMODE(root.stat().st_mode)
            with closing(storage.open_private_child(root, "bodies", create=True)) as directory:
                self.assertIsNotNone(directory.owned_parent)
                assert directory.owned_parent is not None
                self.assertFalse(directory.owned_parent.closed)
                descriptor = directory.open_private("record", os.O_WRONLY | os.O_CREAT | os.O_EXCL)
                os.close(descriptor)
                parent = directory.owned_parent
            self.assertTrue(parent.closed)
            self.assertEqual(stat.S_IMODE(root.stat().st_mode), parent_mode)
            with closing(storage.open_private_child(root, "bodies")) as directory:
                descriptor = directory.open_private("record", os.O_RDONLY)
                os.close(descriptor)

    def test_private_child_read_never_creates_and_links_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            with self.assertRaises(FileNotFoundError):
                storage.open_private_child(root, "absent")
            self.assertFalse((root / "absent").exists())
            with closing(storage.open_private_child(root, "target", create=True)):
                pass
            try:
                (root / "alias").symlink_to(root / "target", target_is_directory=True)
            except OSError:
                self.skipTest("directory symlink creation unavailable")
            for create in (False, True):
                with self.assertRaises(OSError):
                    storage.open_private_child(root, "alias", create=create)

    @unittest.skipIf(os.name == "nt", "POSIX private directory mode contract")
    def test_private_child_preserves_and_rejects_broad_existing_mode(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            broad = root / "broad"
            broad.mkdir(mode=0o755)
            broad.chmod(0o755)
            for create in (False, True):
                with self.assertRaises(PermissionError):
                    storage.open_private_child(root, "broad", create=create)
                self.assertEqual(stat.S_IMODE(broad.stat().st_mode), 0o755)

    def test_unlink_readonly_file_preserves_other_hardlink_attributes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            target = root / "target.bin"
            alias = root / "alias.bin"
            target.write_bytes(PAYLOAD)
            os.link(target, alias)
            target.chmod(stat.S_IREAD)
            before = alias.stat()
            directory = open_directory(root, ())
            try:
                directory.unlink(target.name, expected=before)
                self.assertFalse(target.exists())
                self.assertEqual(alias.read_bytes(), PAYLOAD)
                self.assertEqual(stat.S_IMODE(alias.stat().st_mode), stat.S_IMODE(before.st_mode))
            finally:
                directory.close()
                alias.chmod(stat.S_IREAD | stat.S_IWRITE)

    def test_unlink_rejects_replacement_identity(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            target = root / "target.bin"
            target.write_bytes(PAYLOAD)
            before = target.stat()
            target.rename(root / "original.bin")
            target.write_bytes(b"replacement")
            directory = open_directory(root, ())
            try:
                with self.assertRaises(OSError) as caught:
                    directory.unlink(target.name, expected=before)
                self.assertEqual(caught.exception.errno, errno.ESTALE)
                self.assertEqual(target.read_bytes(), b"replacement")
                self.assertEqual((root / "original.bin").read_bytes(), PAYLOAD)
            finally:
                directory.close()

    def test_unlink_rejects_directory_and_preserves_contents(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            child = root / "child"
            child.mkdir()
            (child / "keep.bin").write_bytes(PAYLOAD)
            directory = open_directory(root, ())
            try:
                with self.assertRaises((IsADirectoryError, PermissionError)):
                    directory.unlink(child.name)
                self.assertEqual((child / "keep.bin").read_bytes(), PAYLOAD)
            finally:
                directory.close()

    @unittest.skipUnless(os.name == "nt", "Windows handle deletion contract")
    def test_windows_unlink_rejects_reparse_leaf_without_touching_target(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            target = root / "target.bin"
            target.write_bytes(PAYLOAD)
            link = root / "link.bin"
            link.symlink_to(target)
            directory = open_directory(root, ())
            try:
                with self.assertRaises(OSError) as caught:
                    directory.unlink(link.name)
                self.assertEqual(caught.exception.errno, errno.ELOOP)
                self.assertTrue(link.is_symlink())
                self.assertEqual(target.read_bytes(), PAYLOAD)
                link.rename(root / "released-link.bin")
            finally:
                directory.close()

    @unittest.skipUnless(os.name == "nt", "Windows handle deletion contract")
    def test_windows_unlink_denies_replacement_while_handle_is_open(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            target = root / "target.bin"
            target.write_bytes(PAYLOAD)
            directory = open_directory(root, ())
            assert storage._KERNEL32 is not None
            native_delete = storage._KERNEL32.SetFileInformationByHandle

            def delete_while_pinned(*args):
                with self.assertRaises(PermissionError):
                    target.rename(root / "moved.bin")
                return native_delete(*args)

            try:
                with patch.object(
                    storage._KERNEL32, "SetFileInformationByHandle", side_effect=delete_while_pinned
                ) as called:
                    directory.unlink(target.name, expected=target.stat())
                    called.assert_called_once()
                self.assertFalse(target.exists())
                self.assertFalse((root / "moved.bin").exists())
            finally:
                directory.close()

    @unittest.skipUnless(os.name == "nt", "Windows handle deletion contract")
    def test_windows_unlink_failure_preserves_readonly_file_and_releases_handle(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            target = root / "target.bin"
            target.write_bytes(PAYLOAD)
            target.chmod(stat.S_IREAD)
            before = target.stat()
            directory = open_directory(root, ())
            try:
                with patch.object(
                    storage._KERNEL32,
                    "SetFileInformationByHandle",
                    side_effect=OSError(errno.ENOTSUP, "unsupported disposition"),
                ):
                    with self.assertRaises(OSError):
                        directory.unlink(target.name, expected=before)
                self.assertEqual(target.read_bytes(), PAYLOAD)
                self.assertEqual(stat.S_IMODE(target.stat().st_mode), stat.S_IMODE(before.st_mode))
                target.rename(root / "released.bin")
                directory.unlink("released.bin", expected=before)
            finally:
                directory.close()

    def test_filesystem_path_is_idempotent_and_does_not_create_directories(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            missing = Path(temporary) / "missing"
            selected = filesystem_path(missing)
            self.assertEqual(filesystem_path(selected), selected)
            self.assertFalse(selected.exists())
            if os.name == "nt":
                self.assertEqual(str(selected), "\\\\?\\" + str(missing))
                self.assertEqual(
                    filesystem_path(r"\\server\share\folder"),
                    Path(r"\\?\UNC\server\share\folder"),
                )
            else:
                self.assertEqual(selected, missing)

    def test_missing_file_preserves_native_error_classification(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = open_directory(Path(temporary).resolve(), ())
            try:
                with self.assertRaises(FileNotFoundError) as caught:
                    directory.open("missing.bin", os.O_RDONLY | NOFOLLOW)
                self.assertEqual(caught.exception.errno, errno.ENOENT)
                if os.name == "nt":
                    self.assertIsNotNone(caught.exception.winerror)
            finally:
                directory.close()

    def test_exclusive_creation_preserves_existing_file(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            (root / "existing.bin").write_bytes(PAYLOAD)
            directory = open_directory(root, ())
            try:
                with self.assertRaises(FileExistsError) as caught:
                    directory.open("existing.bin", os.O_WRONLY | os.O_CREAT | os.O_EXCL)
                self.assertEqual(caught.exception.errno, errno.EEXIST)
                self.assertEqual((root / "existing.bin").read_bytes(), PAYLOAD)
            finally:
                directory.close()

    def test_session_directory_preserves_host_access(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            target = Path(temporary).resolve() / "session"
            target.mkdir()
            grant_current_user_directory_access(target)
            child = target / "artifact.md"
            child.write_text("host-readable", encoding="utf-8")
            self.assertEqual(child.read_text(encoding="utf-8"), "host-readable")

    def test_verify_workspace_root_access_accepts_writable_directory_without_residue(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve() / "projects"
            root.mkdir()
            verified = verify_workspace_root_access(root)
            self.assertEqual(verified, root)
            self.assertEqual(list(root.iterdir()), [])

    def test_verify_workspace_root_access_rejects_missing_and_file_paths(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary).resolve()
            with self.assertRaises(FileNotFoundError):
                verify_workspace_root_access(base / "missing")
            regular_file = base / "file.txt"
            regular_file.write_text("not a dir", encoding="utf-8")
            with self.assertRaises(FileNotFoundError):
                verify_workspace_root_access(regular_file)

    def test_verify_workspace_root_access_rejects_installation_root_and_descendants(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary).resolve()
            install = base / "Scholarseed"
            nested = install / "projects"
            sibling = base / "Scholarseed-projects"
            nested.mkdir(parents=True)
            sibling.mkdir()
            for blocked in (install, nested):
                with self.assertRaises(WorkspaceRootLocationError):
                    verify_workspace_root_access(blocked, forbidden_roots=(install,))
            self.assertEqual(
                verify_workspace_root_access(sibling, forbidden_roots=(install,)),
                sibling,
            )

    def test_verify_workspace_root_access_rejects_windows_acl_denial_and_cleans_probe(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            target = Path(temporary).resolve() / "restricted"
            target.mkdir()
            with (
                patch.object(
                    storage,
                    "grant_current_user_directory_access",
                    side_effect=PermissionError(None, "Windows filesystem error 5", None, 5),
                ),
                self.assertRaises(PermissionError),
            ):
                verify_workspace_root_access(target)
            self.assertEqual(list(target.iterdir()), [])

    def test_verify_workspace_root_access_rejects_readonly_directory(self) -> None:
        if os.name == storage.WINDOWS_PLATFORM or (hasattr(os, "geteuid") and os.geteuid() == 0):
            self.skipTest("POSIX non-root chmod test")
        with tempfile.TemporaryDirectory() as temporary:
            readonly = Path(temporary).resolve() / "readonly"
            readonly.mkdir()
            os.chmod(readonly, 0o555)
            try:
                with self.assertRaises(PermissionError):
                    verify_workspace_root_access(readonly)
            finally:
                os.chmod(readonly, 0o700)

    def test_windows_cross_api_change_time_difference_is_not_source_change(self) -> None:
        handle = _identity()
        path = _identity(changed_at=CHANGED_AT)

        with patch("service.platform.storage.PATH_CHANGE_TIME_COMPARABLE", False):
            self.assertTrue(stable_read_matches(handle, handle, path, len(PAYLOAD)))

    def test_windows_cross_api_identity_change_is_source_change(self) -> None:
        handle = _identity()
        replacement = _identity(inode=REPLACEMENT_INODE, changed_at=CHANGED_AT)

        with patch("service.platform.storage.PATH_CHANGE_TIME_COMPARABLE", False):
            self.assertFalse(stable_read_matches(handle, handle, replacement, len(PAYLOAD)))

    def test_posix_cross_api_change_time_difference_is_source_change(self) -> None:
        handle = _identity()
        path = _identity(changed_at=CHANGED_AT)

        with patch("service.platform.storage.PATH_CHANGE_TIME_COMPARABLE", True):
            self.assertFalse(stable_read_matches(handle, handle, path, len(PAYLOAD)))

    def test_handle_or_payload_change_is_source_change_on_every_platform(self) -> None:
        before = _identity()
        after = _identity(size=len(PAYLOAD) + 1, changed_at=CHANGED_AT)

        for comparable in (False, True):
            with self.subTest(path_change_time_comparable=comparable):
                with patch("service.platform.storage.PATH_CHANGE_TIME_COMPARABLE", comparable):
                    self.assertFalse(stable_read_matches(before, after, after, len(PAYLOAD)))
                    self.assertFalse(stable_read_matches(before, before, before, len(PAYLOAD) - 1))

    def test_directory_create_file_read_and_cleanup(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            directory = open_directory(root, ("nested",), create=True)
            try:
                descriptor = directory.open(
                    "payload.bin",
                    os.O_RDWR | os.O_CREAT | os.O_EXCL | NOFOLLOW,
                    FILE_MODE,
                )
                with os.fdopen(descriptor, "wb") as stream:
                    stream.write(PAYLOAD)
                    stream.flush()
                    preserve_mode(stream.fileno(), FILE_MODE)
                    os.fsync(stream.fileno())
                identity = directory.stat("payload.bin")
                self.assertEqual(identity.st_size, len(PAYLOAD))
                descriptor = directory.open("payload.bin", os.O_RDONLY | NOFOLLOW | NONBLOCK)
                with os.fdopen(descriptor, "rb") as stream:
                    self.assertEqual(stream.read(), PAYLOAD)
                directory.unlink("payload.bin")
                self.assertFalse((root / "nested" / "payload.bin").exists())
            finally:
                directory.close()

    def test_exact_publication_creates_reuses_and_preserves_conflicting_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            parts = ("nested", "payload.bin")
            self.assertFalse(publish_exact_bytes(root, parts, PAYLOAD, FILE_MODE))
            self.assertTrue(publish_exact_bytes(root, parts, PAYLOAD, FILE_MODE))
            with self.assertRaises(FilePublicationConflict):
                publish_exact_bytes(root, parts, PAYLOAD + PAYLOAD, FILE_MODE)
            self.assertEqual((root / "nested" / "payload.bin").read_bytes(), PAYLOAD)

    def test_exact_publication_validates_all_parts_before_creating_directories(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            with self.assertRaises(ValueError):
                publish_exact_bytes(root, ("nested", ".."), PAYLOAD, FILE_MODE)
            self.assertFalse((root / "nested").exists())

    def test_linked_ancestor_is_rejected_when_host_can_create_links(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            outside = root / "outside"
            outside.mkdir()
            linked = root / "linked"
            try:
                linked.symlink_to(outside, target_is_directory=True)
            except OSError as error:
                self.skipTest(f"host cannot create directory symlinks: {error}")
            with self.assertRaises(OSError):
                open_directory(root, ("linked",))
            with self.assertRaises(OSError):
                publish_exact_bytes(root, ("linked", "payload.bin"), PAYLOAD, FILE_MODE)
            self.assertFalse((outside / "payload.bin").exists())

    def test_windows_directory_query_preserves_error_before_checked_close(self) -> None:
        kernel = Mock()
        kernel.CreateFileW.return_value = 7
        kernel.GetFileInformationByHandleEx.return_value = False
        original = OSError("original attribute query failed")
        with (
            patch.object(storage, "_KERNEL32", kernel),
            patch.object(storage, "_raise_windows_error", side_effect=original),
            patch.object(windows, "close") as close,
            self.assertRaises(OSError) as raised,
        ):
            storage._open_windows_directory(Path.cwd())
        self.assertIs(raised.exception, original)
        close.assert_called_once_with(7)

    def test_windows_directory_query_cleanup_failure_is_uncertain(self) -> None:
        kernel = Mock()
        kernel.CreateFileW.return_value = 7
        kernel.GetFileInformationByHandleEx.return_value = False
        kernel.CloseHandle.return_value = False
        with (
            patch.object(storage, "_KERNEL32", kernel),
            patch.object(windows, "KERNEL", kernel),
            patch.object(storage, "_raise_windows_error", side_effect=OSError("query failed")),
            patch.object(windows, "GET_LAST_ERROR", return_value=32),
            self.assertRaises(windows.ReleaseError),
        ):
            storage._open_windows_directory(Path.cwd())

    def test_windows_ancestor_cleanup_failure_is_uncertain(self) -> None:
        kernel = Mock(CloseHandle=Mock(return_value=False))
        selected_os = Mock(wraps=os)
        selected_os.name = storage.WINDOWS_PLATFORM
        root = Path(tempfile.gettempdir()).resolve() / "unopened"
        with (
            patch.object(storage, "os", selected_os),
            patch.object(storage, "_KERNEL32", kernel),
            patch.object(windows, "KERNEL", kernel),
            patch.object(windows, "GET_LAST_ERROR", return_value=32),
            patch.object(
                storage, "_open_windows_directory", side_effect=[7, OSError("open failed")]
            ),
            self.assertRaises(windows.ReleaseError),
        ):
            storage.open_directory(root, ())
        kernel.CloseHandle.assert_called_once_with(7)


if __name__ == "__main__":
    unittest.main()
