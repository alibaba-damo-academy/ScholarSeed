//go:build windows

package handoff

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
)

func TestInstallationLookupMatchesBundledResourceParents(t *testing.T) {
	root := filepath.Join(t.TempDir(), "书深安装")
	manifest := Runtime{Components: []Component{
		{Kind: "python", Version: "3.14-r2", Entry: "python/python.exe"},
		{Kind: "powershell", Version: "7.6-r2", Entry: "powershell/pwsh.exe"},
		{Kind: "texlive", Version: "2026-r5", Entry: "texlive/bin/windows"},
		{Kind: "electron", Version: "44.3-r2", Entry: "ScholarSeedEngine.exe"},
		{Kind: "codex", Version: "0.171-r1", Entry: "bin/codex.exe"},
	}}
	application, err := applicationRoots(root, manifest)
	if err != nil {
		t.Fatal(err)
	}
	got, err := installationLookupDirectories(root, manifest, application)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{root}
	for _, relative := range []string{
		"current", "current/resources", "current/resources/backend", "runtime",
		"runtime/python", "runtime/python/3.14-r2",
		"runtime/powershell", "runtime/powershell/7.6-r2",
		"runtime/texlive", "runtime/texlive/2026-r5",
		"runtime/electron",
	} {
		want = append(want, joinPath(root, relative))
	}
	slices.Sort(want)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("incorrect installation lookup paths: got %v, want %v", got, want)
	}
}

func TestInstallationLookupRepairsExistingAdmissionWithoutScanningTools(t *testing.T) {
	policy, manifest, root, files := applicationFixture(t)
	principal := policy.toolAdmission.principal
	parent := joinPath(root, "current/resources/backend")
	sibling := joinPath(root, "current/resources/backend/unrelated.txt")
	if err := os.WriteFile(sibling, []byte("unrelated"), 0644); err != nil {
		t.Fatal(err)
	}
	childBefore := applicationSnapshot(t, policy.toolAdmission, sibling)
	if err := policy.admitApplicationTools(root, manifest, policy.PackVersion); err != nil {
		t.Fatal(err)
	}
	lookup := applicationSnapshot(t, policy.toolAdmission, parent)
	if lookup.entries[applicationACE{principal: principal}] != installationLookupAccess {
		t.Fatal("lookup parent did not receive the exact non-inheriting directory grant")
	}
	if !reflect.DeepEqual(childBefore, applicationSnapshot(t, policy.toolAdmission, sibling)) {
		t.Fatal("directory grant changed an unrelated child")
	}

	// An earlier build could publish a valid fixed-tool receipt without granting
	// these directory rights. A denied descendant also detects a tree rescan.
	owner := policy.toolAdmission.owner
	admissionPermissions(t, parent, "D:P(A;OICI;FA;;;"+owner+")(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")
	admissionPermissions(t, files[0], "D:P(D;;FRFX;;;"+principal+")(A;;FA;;;"+owner+")(A;;FA;;;SY)(A;;FA;;;BA)")
	receipt := joinPath(root, "runtime/"+applicationReceiptPrefix+policy.PackVersion+".json")
	before, err := os.ReadFile(receipt)
	if err != nil {
		t.Fatal(err)
	}
	if ready, err := policy.applicationToolsReady(root, manifest, policy.PackVersion); err != nil || ready {
		t.Fatalf("missing directory grant should require preparation: ready=%v err=%v", ready, err)
	}
	if err := policy.admitApplicationTools(root, manifest, policy.PackVersion); err != nil {
		t.Fatalf("directory preparation should reuse the existing fixed-tool receipt: %v", err)
	}
	if ready, err := policy.applicationToolsReady(root, manifest, policy.PackVersion); err != nil || !ready {
		t.Fatalf("prepared installation should be ready: ready=%v err=%v", ready, err)
	}
	if after, err := os.ReadFile(receipt); err != nil || !reflect.DeepEqual(before, after) {
		t.Fatal("directory preparation replaced the fixed-tool receipt")
	}
}
