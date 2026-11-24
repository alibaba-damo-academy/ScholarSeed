package files

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestRequestRejectsWindowsJunction(t *testing.T) {
	root := t.TempDir()
	target := t.TempDir()
	if err := os.WriteFile(filepath.Join(target, "input.json"), []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	junction := filepath.Join(root, "substituted")
	command := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", junction, target)
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("fixture could not create a junction: %s (%v)", output, err)
	}
	if _, err := Request(root, filepath.Join(junction, "input.json")); err == nil {
		t.Fatal("followed a reparse-point ancestor")
	}
	if _, err := Private(filepath.Join(junction, "input.json"), 16); err == nil {
		t.Fatal("followed a reparse-point ancestor for a context file")
	}
}

func TestContextTraversesSearchOnlyWindowsAncestor(t *testing.T) {
	root := t.TempDir()
	ancestor := filepath.Join(root, "search-only")
	if err := os.Mkdir(ancestor, 0700); err != nil {
		t.Fatal(err)
	}
	contextPath := filepath.Join(ancestor, "context.json")
	if err := os.WriteFile(contextPath, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	setAccess := func(path, access string) {
		t.Helper()
		security, err := windows.SecurityDescriptorFromString(
			"D:P(A;;" + access + ";;;" + user.User.Sid.String() + ")",
		)
		if err != nil {
			t.Fatal(err)
		}
		dacl, _, err := security.DACL()
		if err != nil {
			t.Fatal(err)
		}
		if err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT,
			windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
			nil, nil, dacl, nil); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { setAccess(ancestor, "FA") })
	setAccess(contextPath, "FA")
	setAccess(ancestor, "0x20") // FILE_TRAVERSE only, without attribute or synchronization rights.
	raw, err := Private(contextPath, 16)
	if err != nil || string(raw) != "{}" {
		t.Fatalf("context read through a search-only ancestor got %q, %v", raw, err)
	}
}
