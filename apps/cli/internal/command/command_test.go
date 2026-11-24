package command

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/catalog"
	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/client"
)

func invoke(args ...string) (int, string, string) {
	var stdout, stderr bytes.Buffer
	exit := Run(context.Background(), args, strings.NewReader("{}"), &stdout, &stderr)
	return exit, stdout.String(), stderr.String()
}

func TestOfflineHelpForEveryOperation(t *testing.T) {
	registry := catalog.Load()
	t.Setenv(registry.Wire.ContextEnv, "")
	exit, root, _ := invoke("help")
	if exit != 0 {
		t.Fatal("root help failed")
	}
	if !strings.Contains(root, "--context-file") || !strings.Contains(root, registry.Wire.ContextEnv) {
		t.Fatal("root help omitted context file selection")
	}
	for name, summary := range registry.Groups {
		if !strings.Contains(root, summary) {
			t.Errorf("root help omitted %s", name)
		}
	}
	for _, operation := range registry.Operations {
		t.Run(operation.Capability+"/"+operation.Name, func(t *testing.T) {
			exit, first, stderr := invoke("help", operation.Capability, operation.Name)
			secondExit, second, _ := invoke(operation.Capability, operation.Name, "--help")
			if exit != 0 || secondExit != 0 || first != second || stderr != "" {
				t.Fatalf("operation help must work offline and match --help, got %d / %d: %s", exit, secondExit, stderr)
			}
			for _, expected := range []string{operation.Summary, operation.Result, string(operation.Example), "Request JSON Schema", "Before running", "The product supplies turn authorization.", "--context-file", "--request-file", "--stdin"} {
				if !strings.Contains(first, expected) {
					t.Errorf("operation help omitted %q", expected)
				}
			}
		})
	}
}

func TestUsageRecovery(t *testing.T) {
	for _, tt := range []struct {
		args []string
		help string
	}{
		{[]string{"missing"}, "scholarseed-cli help"},
		{[]string{"history", "missing"}, "scholarseed-cli help history"},
		{[]string{"help", "history", "missing"}, "scholarseed-cli help history"},
		{[]string{"history", "list", "--bad"}, "scholarseed-cli help history list"},
		{[]string{"history", "list", "--call-id", "invalid"}, "scholarseed-cli help history list"},
		{[]string{"history", "list", "--stdin", "--json", "{}"}, "scholarseed-cli help history list"},
	} {
		exit, stdout, stderr := invoke(tt.args...)
		if exit != 2 || stdout != "" || !strings.Contains(stderr, "Run "+tt.help+".") {
			t.Errorf("%v returned %d, %q, %q", tt.args, exit, stdout, stderr)
		}
	}
}

func TestInputAndMissingGrant(t *testing.T) {
	t.Setenv(catalog.Load().Wire.ContextEnv, "")
	for _, tt := range []struct{ input, code string }{
		{"{", "bridge_invalid_parameters"},
		{"[]", "bridge_invalid_parameters"},
		{"{}{}", "bridge_invalid_parameters"},
		{"{}", "bridge_context_unavailable"},
	} {
		exit, stdout, stderr := invoke("history", "list", "--json", tt.input)
		var result map[string]any
		if exit != 1 || stderr != "" || json.Unmarshal([]byte(stdout), &result) != nil ||
			result["error"] != tt.code || result["next_action"] == nil {
			t.Errorf("%q returned %d, %q, %q", tt.input, exit, stdout, stderr)
		}
	}
}

func TestContextFileSelection(t *testing.T) {
	wire := catalog.Load().Wire
	workspace, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(workspace, 0700); err != nil {
		t.Fatal(err)
	}
	contextPath := filepath.Join(workspace, "turn context.json")
	// An empty endpoint distinguishes a loaded grant without opening a connection.
	grant, err := json.Marshal(client.Grant{
		Version: wire.ContextVersion, SessionID: "test-turn", Token: "test-token", Workdir: workspace,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(contextPath, grant, 0600); err != nil {
		t.Fatal(err)
	}
	requestPath := filepath.Join(workspace, "request.json")
	if err := os.WriteFile(requestPath, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	missing := filepath.Join(workspace, "missing.json")

	for _, tt := range []struct {
		name, envPath, code string
		args                []string
	}{
		{"environment default", contextPath, "bridge_address_invalid", []string{"history", "list"}},
		{"explicit path wins", missing, "bridge_address_invalid", []string{"--context-file", contextPath, "history", "list"}},
		{"explicit path with request file", "", "bridge_address_invalid", []string{"history", "list", "--context-file", contextPath, "--request-file", requestPath}},
		{"missing explicit path", contextPath, "bridge_context_unavailable", []string{"history", "list", "--context-file", missing}},
		{"empty explicit path", contextPath, "bridge_context_unavailable", []string{"history", "list", "--context-file="}},
		{"relative explicit path", contextPath, "bridge_context_unavailable", []string{"history", "list", "--context-file", "turn context.json"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv(wire.ContextEnv, tt.envPath)
			exit, stdout, stderr := invoke(tt.args...)
			var result struct{ Error string }
			if exit != 1 || stderr != "" || json.Unmarshal([]byte(stdout), &result) != nil || result.Error != tt.code {
				t.Fatalf("want %q, got exit %d, stdout %q, stderr %q", tt.code, exit, stdout, stderr)
			}
		})
	}
}
