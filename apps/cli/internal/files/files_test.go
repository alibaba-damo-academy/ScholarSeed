package files

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestRequestBoundary(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "notes")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	valid := filepath.Join(dir, "input.json")
	invalid := filepath.Join(root, "invalid.json")
	for name, data := range map[string][]byte{valid: []byte(`{"text":"证据"}`), invalid: {255}} {
		if err := os.WriteFile(name, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	got, err := Request(root, valid)
	if err != nil || string(got) != `{"text":"证据"}` {
		t.Fatalf("%s, %v", got, err)
	}
	parent := dir + string(filepath.Separator) + ".." + string(filepath.Separator) + "invalid.json"
	for _, path := range []string{"", parent, filepath.Join(t.TempDir(), "elsewhere.json")} {
		if _, err := Request(root, path); !errors.Is(err, InvalidPath) {
			t.Errorf("accepted out-of-scope path %q: %v", path, err)
		}
	}
	if _, err := Request(root, invalid); !errors.Is(err, InvalidEncoding) {
		t.Errorf("UTF-8 failure: %v", err)
	}
	if _, err := Request(root, dir); err == nil {
		t.Error("opened directory as request")
	}
	if runtime.GOOS != "windows" {
		link := filepath.Join(root, "substituted")
		if err := os.Symlink(dir, link); err != nil {
			t.Fatal(err)
		}
		if _, err := Request(root, filepath.Join(link, "input.json")); err == nil {
			t.Error("followed an ancestor symlink")
		}
		if err := os.Symlink(valid, filepath.Join(root, "linked.json")); err != nil {
			t.Fatal(err)
		}
		if _, err := Request(root, filepath.Join(root, "linked.json")); err == nil {
			t.Error("followed a leaf symlink")
		}
	}
}

func TestPrivateFilePermissions(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(root, 0700); err != nil {
		t.Fatal(err)
	}
	input := filepath.Join(root, "grant.json")
	if err := os.WriteFile(input, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	if raw, err := Private(input, 16); err != nil || string(raw) != "{}" {
		t.Fatalf("private load failed: %q %v", raw, err)
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(input, 0644); err != nil {
			t.Fatal(err)
		}
		if _, err := Private(input, 16); !errors.Is(err, errPrivate) {
			t.Fatalf("private read accepted a public mode: %v", err)
		}
	}
}
