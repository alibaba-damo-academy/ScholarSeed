//go:build darwin || linux

package files

import (
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

func canonicalRoot(path string) (string, error) {
	if path == string(filepath.Separator) {
		return path, nil
	}
	parent, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return "", err
	}
	return filepath.Join(parent, filepath.Base(path)), nil
}

func privateFD(fd int, mode uint32) error {
	var stat unix.Stat_t
	if err := unix.Fstat(fd, &stat); err != nil {
		return err
	}
	if uint32(stat.Mode)&07777 != mode || stat.Uid != uint32(os.Getuid()) ||
		(mode == 0600 && stat.Nlink != 1) {
		return errPrivate
	}
	return privateACL(fd)
}

func open(anchor string, parts []string, private bool) (*os.File, error) {
	flags := unix.O_NOFOLLOW | unix.O_CLOEXEC
	parent, err := unix.Open(anchor, searchDirectory|unix.O_DIRECTORY|flags, 0)
	if err != nil {
		return nil, err
	}
	defer func() { unix.Close(parent) }()
	for index, part := range parts[:len(parts)-1] {
		access := searchDirectory
		if private && index == len(parts)-2 {
			access = unix.O_RDONLY
		}
		child, err := unix.Openat(parent, part, access|unix.O_DIRECTORY|flags, 0)
		if err != nil {
			return nil, err
		}
		unix.Close(parent)
		parent = child
	}
	if private {
		if err := privateFD(parent, 0700); err != nil {
			return nil, err
		}
	}
	fd, err := unix.Openat(parent, parts[len(parts)-1], unix.O_RDONLY|unix.O_NONBLOCK|flags, 0)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(fd), parts[len(parts)-1])
	info, err := file.Stat()
	if err == nil && !info.Mode().IsRegular() {
		err = errFileType
	}
	if err == nil && private {
		err = privateFD(fd, 0600)
	}
	if err != nil {
		file.Close()
		return nil, err
	}
	return file, nil
}
