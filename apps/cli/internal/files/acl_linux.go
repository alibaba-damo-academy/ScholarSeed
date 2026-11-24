package files

import "golang.org/x/sys/unix"

const searchDirectory = unix.O_PATH

// The grant owner checks POSIX mode and ownership on Linux.
func privateACL(_ int) error { return nil }
