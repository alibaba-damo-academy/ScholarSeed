package command

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/catalog"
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
			for _, expected := range []string{operation.Summary, operation.Result, string(operation.Example), "Request JSON Schema", "Before running", "The product supplies turn authorization.", "--request-file", "--stdin"} {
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
		{[]string{"plugin", "verify-render", "--request-file", "render.json"}, "scholarseed-cli help plugin verify-render"},
	} {
		exit, stdout, stderr := invoke(tt.args...)
		if exit != 2 || stdout != "" || !strings.Contains(stderr, "Run "+tt.help+".") {
			t.Errorf("%v returned %d, %q, %q", tt.args, exit, stdout, stderr)
		}
	}
}

func TestRenderHelpAndHostRequirement(t *testing.T) {
	t.Setenv(catalog.Load().Wire.ContextEnv, "")
	t.Setenv(renderLaunchEnv, "")
	exit, help, stderr := invoke("plugin", "verify-render", "--help")
	if exit != 0 || stderr != "" ||
		!strings.Contains(help, "--request-file") || !strings.Contains(help, "--output-dir") {
		t.Fatalf("render help returned %d, %q, %q", exit, help, stderr)
	}
	exit, stdout, stderr := invoke("plugin", "verify-render", "--request-file", "render.json", "--output-dir", "result")
	if exit != 2 || stdout != "" || !strings.Contains(stderr, "Desktop component verification is unavailable") {
		t.Fatalf("render without Desktop returned %d, %q, %q", exit, stdout, stderr)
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
