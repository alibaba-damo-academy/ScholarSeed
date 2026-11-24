package files

import (
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

func canonicalRoot(path string) (string, error) { return path, nil }

func inspect(handle windows.Handle, directory bool) error {
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		return err
	}
	attributes := info.FileAttributes
	if attributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 ||
		(attributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0) != directory ||
		(!directory && info.NumberOfLinks != 1) {
		return errFileType
	}
	return nil
}

func childHandle(parent windows.Handle, name string, directory, searchOnly bool) (windows.Handle, error) {
	wide, err := windows.NewNTUnicodeString(name)
	if err != nil {
		return 0, err
	}
	attributes := windows.OBJECT_ATTRIBUTES{
		RootDirectory: parent,
		ObjectName:    wide,
		Attributes:    windows.OBJ_CASE_INSENSITIVE,
	}
	attributes.Length = uint32(unsafe.Sizeof(attributes))
	options := uint32(windows.FILE_OPEN_REPARSE_POINT | windows.FILE_SYNCHRONOUS_IO_NONALERT)
	access := uint32(windows.FILE_READ_ATTRIBUTES | windows.SYNCHRONIZE)
	share := uint32(windows.FILE_SHARE_READ)
	if directory {
		options |= windows.FILE_DIRECTORY_FILE
		share |= windows.FILE_SHARE_WRITE
	} else {
		options |= windows.FILE_NON_DIRECTORY_FILE
		access |= windows.FILE_READ_DATA
	}
	if searchOnly {
		// Host-issued context ancestors may grant only traverse access. The
		// kernel rejects reparses and enforces directory type during this open.
		attributes.Attributes |= windows.OBJ_DONT_REPARSE
		options = windows.FILE_DIRECTORY_FILE
		access = windows.FILE_TRAVERSE
	}
	var handle windows.Handle
	var status windows.IO_STATUS_BLOCK
	err = windows.NtCreateFile(&handle, access, &attributes, &status, nil, 0, share, windows.FILE_OPEN, options, 0, 0)
	if err != nil {
		return 0, err
	}
	if searchOnly {
		return handle, nil
	}
	if err := inspect(handle, directory); err != nil {
		windows.CloseHandle(handle)
		return 0, err
	}
	return handle, nil
}

func open(anchor string, parts []string, private bool) (*os.File, error) {
	wide, err := windows.UTF16PtrFromString(anchor)
	if err != nil {
		return nil, err
	}
	root, err := windows.CreateFile(wide, windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, err
	}
	// Relative lookup against a pinned parent preserves Windows file ACL
	// checks and rejects reparse points without a check-then-open window.
	handles := []windows.Handle{root}
	defer func() {
		for index := len(handles) - 1; index >= 0; index-- {
			windows.CloseHandle(handles[index])
		}
	}()
	if err := inspect(root, true); err != nil {
		return nil, err
	}
	for _, name := range parts[:len(parts)-1] {
		child, err := childHandle(handles[len(handles)-1], name, true, private)
		if err != nil {
			return nil, err
		}
		handles = append(handles, child)
	}
	leaf := parts[len(parts)-1]
	file, err := childHandle(handles[len(handles)-1], leaf, false, false)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(file), leaf), nil
}
