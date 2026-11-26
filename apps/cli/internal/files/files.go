// Package files opens only ordinary request and grant files.
package files

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

var (
	InvalidPath     = errors.New("invalid request path")
	InvalidEncoding = errors.New("invalid UTF-8")
	errFileType     = errors.New("unsupported file type")
	errPrivate      = errors.New("private context permissions required")
)

func components(path string) []string {
	return strings.FieldsFunc(path, func(r rune) bool {
		return r == '/' || runtime.GOOS == "windows" && r == '\\'
	})
}

func validName(name string) bool {
	if name == "" || name == "." || name == ".." || !utf8.ValidString(name) ||
		strings.ContainsAny(name, "/\\:\x00") || strings.HasSuffix(name, ".") ||
		strings.HasSuffix(name, " ") || len(utf16.Encode([]rune(name))) > 255 {
		return false
	}
	base, _, _ := strings.Cut(strings.ToUpper(name), ".")
	switch base {
	case "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$":
		return false
	}
	for _, prefix := range []string{"COM", "LPT"} {
		suffix, matches := strings.CutPrefix(base, prefix)
		if matches && suffix != "" && strings.Contains("123456789¹²³", suffix) && utf8.RuneCountInString(suffix) == 1 {
			return false
		}
	}
	return true
}

func rooted(path string, private bool) (*os.File, error) {
	volume := filepath.VolumeName(path)
	if !filepath.IsAbs(path) || (runtime.GOOS == "windows" && !validVolume(volume)) {
		return nil, InvalidPath
	}
	parts := components(strings.TrimPrefix(path, volume))
	if len(parts) == 0 {
		return nil, InvalidPath
	}
	for _, part := range parts {
		if !validName(part) {
			return nil, InvalidPath
		}
	}
	return open(volume+string(filepath.Separator), parts, private)
}

func validVolume(volume string) bool {
	if len(volume) == 2 {
		return volume[1] == ':'
	}
	parts := components(volume)
	return len(parts) == 2 && parts[0] != "?" && validName(parts[0]) && validName(parts[1])
}

func Private(path string, limit int64) ([]byte, error) {
	file, err := rooted(path, true)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err == nil && (int64(len(raw)) > limit || !utf8.Valid(raw)) {
		return nil, InvalidEncoding
	}
	return raw, err
}

func relative(root, absolute string) (string, bool) {
	rel, err := filepath.Rel(root, absolute)
	return rel, err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func Request(workdir, path string) ([]byte, error) {
	file, err := openRequest(workdir, path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	raw, err := io.ReadAll(file)
	if err == nil && !utf8.Valid(raw) {
		return nil, InvalidEncoding
	}
	return raw, err
}

func Binary(workdir, path string, limit int64) ([]byte, error) {
	file, err := openRequest(workdir, path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err == nil && int64(len(raw)) > limit {
		return nil, errors.New("request file exceeds its size limit")
	}
	return raw, err
}

func openRequest(workdir, path string) (*os.File, error) {
	if path == "" || (!filepath.IsAbs(path) && filepath.VolumeName(path) != "") ||
		(runtime.GOOS == "windows" && !filepath.IsAbs(path) && os.IsPathSeparator(path[0])) {
		return nil, InvalidPath
	}
	for _, part := range components(strings.TrimPrefix(path, filepath.VolumeName(path))) {
		if part != "." && !validName(part) {
			return nil, InvalidPath
		}
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	canonical, err := canonicalRoot(workdir)
	if err != nil {
		return nil, err
	}
	rel, inside := relative(workdir, absolute)
	if !inside {
		rel, inside = relative(canonical, absolute)
	}
	if !inside {
		return nil, InvalidPath
	}
	return rooted(filepath.Join(canonical, rel), false)
}
