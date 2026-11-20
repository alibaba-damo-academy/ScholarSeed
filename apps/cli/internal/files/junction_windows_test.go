package files

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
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
}
