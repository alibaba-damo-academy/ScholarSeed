package files

import "github.com/ebitengine/purego"

const (
	// Darwin fcntl.h search-only open flags; x/sys does not export O_SEARCH.
	searchDirectory = 0x40100000
	fileSecACL      = 5
)

var (
	allocate func() uintptr
	stat     func(int32, *[64]uint64, uintptr) int32
	query    func(uintptr, int32, *int32) int32
	free     func(uintptr)
)

func init() {
	system, err := purego.Dlopen("/usr/lib/libSystem.B.dylib", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		panic("cannot load Darwin ACL API")
	}
	purego.RegisterLibFunc(&allocate, system, "filesec_init")
	purego.RegisterLibFunc(&stat, system, "fstatx_np")
	purego.RegisterLibFunc(&query, system, "filesec_query_property")
	purego.RegisterLibFunc(&free, system, "filesec_free")
}

func privateACL(fd int) error {
	security := allocate()
	if security == 0 {
		return errPrivate
	}
	defer free(security)
	var metadata [64]uint64
	var present int32
	if stat(int32(fd), &metadata, security) != 0 ||
		query(security, fileSecACL, &present) != 0 || present != 0 {
		return errPrivate
	}
	return nil
}
