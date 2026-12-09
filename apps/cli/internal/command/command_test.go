package command

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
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
	exit, root, _ := invoke("--help")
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
		exit, group, stderr := invoke(name, "--help")
		if exit != 0 || stderr != "" || !strings.Contains(group, "Available Commands:") {
			t.Errorf("group help failed for %s: %s", name, stderr)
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
		{[]string{"missing"}, "scholarseed-cli --help"},
		{[]string{"history", "missing"}, "scholarseed-cli history --help"},
		{[]string{"help", "history", "missing"}, "scholarseed-cli history --help"},
		{[]string{"history", "list", "--bad"}, "scholarseed-cli history list --help"},
		{[]string{"history", "list", "--call-id", "invalid"}, "scholarseed-cli history list --help"},
		{[]string{"history", "list", "--stdin", "--json", "{}"}, "scholarseed-cli history list --help"},
		{[]string{"plugin", "verify-render", "--request-file", "render.json"}, "scholarseed-cli plugin verify-render --help"},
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

func TestHostedRenderRequiresItsGrantEvenWhenLegacyLauncherIsConfigured(t *testing.T) {
	t.Setenv(renderLaunchEnv, `["/launcher"]`)
	t.Setenv(catalog.Load().Wire.ContextEnv, filepath.Join(t.TempDir(), "missing.json"))
	exit, stdout, stderr := invoke("plugin", "verify-render", "--request-file", "render.json", "--output-dir", "result")
	if exit != 2 || stdout != "" || !strings.Contains(stderr, "bridge_context_unavailable") {
		t.Fatalf("render with missing turn grant returned %d, %q, %q", exit, stdout, stderr)
	}
}

func TestRenderRejectsSingleSelectorBeforeReadingPackage(t *testing.T) {
	wire := catalog.Load().Wire
	workspace, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(workspace, 0700); err != nil {
		t.Fatal(err)
	}
	grantPath := filepath.Join(workspace, "context.json")
	grant, err := json.Marshal(client.Grant{
		Version: wire.ContextVersion, SessionID: "render-test", Token: "test-token", Workdir: workspace,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(grantPath, grant, 0600); err != nil {
		t.Fatal(err)
	}
	request := filepath.Join(workspace, "render.json")
	if err := os.WriteFile(request, []byte(`{
        "package":"missing.zip","component":"card","data":{},"readySelector":"h1",
        "checks":[{"name":"alignment","selectors":[".stage"],"tolerance":1}]
    }`), 0600); err != nil {
		t.Fatal(err)
	}
	output := filepath.Join(workspace, "result")
	for _, entry := range []struct{ name, context string }{
		{"standalone", ""}, {"hosted", grantPath},
	} {
		t.Run(entry.name, func(t *testing.T) {
			t.Setenv(wire.ContextEnv, entry.context)
			launcher, err := json.Marshal([]string{filepath.Join(workspace, "unused-launcher.exe")})
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv(renderLaunchEnv, string(launcher))
			exit, stdout, stderr := invoke("plugin", "verify-render", "--request-file", request, "--output-dir", output)
			if exit != 2 || stdout != "" || !strings.Contains(stderr, "checks[0].selectors requires at least two CSS selectors (got 1)") {
				t.Fatalf("expected an actionable request error; got exit %d, stdout %q, stderr %q", exit, stdout, stderr)
			}
			if _, err := os.Stat(output); !os.IsNotExist(err) {
				t.Fatalf("invalid request should not create output: %v", err)
			}
		})
	}
}

func TestRenderRejectsHostRootSelectorAndInvalidStateBeforeReadingPackage(t *testing.T) {
	for _, tt := range []struct {
		name, body, want string
	}{
		{
			"host root id",
			`{"package":"missing.zip","component":"card","data":{},"readySelector":"#root"}`,
			"not #root itself",
		},
		{
			"host root tag selector",
			`{"package":"missing.zip","component":"card","data":{},"readySelector":"div#root"}`,
			"not #root itself",
		},
		{
			"invalid status",
			`{"package":"missing.zip","component":"card","data":{},"readySelector":".ready","status":"bogus"}`,
			"status must be one of",
		},
		{
			"non-object draft",
			`{"package":"missing.zip","component":"card","data":{},"readySelector":".ready","draft":[]}`,
			"draft must be a JSON object",
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := decodeRenderRequest([]byte(tt.body)); err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("expected error containing %q, got %v", tt.want, err)
			}
		})
	}
	// Descendant selectors scoped under #root remain valid.
	req, err := decodeRenderRequest([]byte(`{
		"package":"pkg.zip","component":"card","data":{},"readySelector":"#root > fieldset",
		"status":"pending","draft":{"selected":true}
	}`))
	if err != nil || req.Status != "pending" {
		t.Fatalf("expected valid descendant selector and state, got req=%+v err=%v", req, err)
	}
}

func TestFormatRenderFailureOmitsNullAndIncludesStageAndDetails(t *testing.T) {
	for _, tt := range []struct {
		name, raw   string
		mustContain []string
	}{
		{
			"stage and message with render errors",
			`{"ok":false,"error":"component_render_failed","stage":"ready_selector","message":"selector timed out","renderErrors":["TypeError: boom"]}`,
			[]string{"component_render_failed", "stage=ready_selector", "selector timed out", "renderErrors", "TypeError: boom"},
		},
		{
			"candidate issues",
			`{"ok":false,"error":"component_render_candidate_invalid","issues":[{"code":"bad_schema"}]}`,
			[]string{"component_render_candidate_invalid", "issues", "bad_schema"},
		},
		{
			"busy without details",
			`{"ok":false,"error":"component_renderer_busy"}`,
			[]string{"component_renderer_busy"},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var payload map[string]json.RawMessage
			if err := json.Unmarshal([]byte(tt.raw), &payload); err != nil {
				t.Fatal(err)
			}
			got := formatRenderFailure(payload).Error()
			if strings.Contains(got, "null") {
				t.Fatalf("formatted error must not contain null: %q", got)
			}
			for _, fragment := range tt.mustContain {
				if !strings.Contains(got, fragment) {
					t.Fatalf("formatted error %q missing %q", got, fragment)
				}
			}
		})
	}
}

func TestHostedRenderDiagnosticsAndAlignmentExitCode(t *testing.T) {
	wire := catalog.Load().Wire
	workspace, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	pkgBytes := []byte("fake-zip-bytes")
	pkgPath := filepath.Join(workspace, "pkg.zip")
	if err := os.WriteFile(pkgPath, pkgBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	requestPath := filepath.Join(workspace, "render.json")
	if err := os.WriteFile(requestPath, []byte(fmt.Sprintf(`{
		"package":%q,"component":"annotator","data":{"label":"x"},
		"readySelector":".ready","status":"pending","draft":{"selected":true}
	}`, pkgPath)), 0o600); err != nil {
		t.Fatal(err)
	}
	grant := client.Grant{
		Version: wire.ContextVersion, SessionID: "render-session", Token: "tok", Workdir: workspace,
	}
	network, address := "tcp", "127.0.0.1:0"
	if runtime.GOOS == "darwin" {
		socketDir, err := os.MkdirTemp("/tmp", "ss-cli-")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.RemoveAll(socketDir) })
		network, address = "unix", filepath.Join(socketDir, "api.sock")
		grant.Socket = address
	}
	listener, err := net.Listen(network, address)
	if err != nil {
		t.Fatal(err)
	}
	if network == "tcp" {
		grant.BaseURL = "http://" + listener.Addr().String()
	}
	defer listener.Close()

	var mode string
	var received map[string]any
	server := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = json.NewDecoder(r.Body).Decode(&received)
			w.Header().Set("Content-Type", "application/json")
			if mode == "fail" {
				w.WriteHeader(http.StatusBadGateway)
				_, _ = w.Write([]byte(`{"ok":false,"error":"component_render_failed","stage":"script","message":"TypeError: broken"}`))
				return
			}
			w.WriteHeader(http.StatusOK)
			digest := fmt.Sprintf("%x", sha256.Sum256(pkgBytes))
			_, _ = fmt.Fprintf(
				w,
				`{"ok":true,"receipt":{"ok":false,"sha256":%q,"assertions":[{"ok":false}]},"screenshot":%q}`,
				digest,
				base64.StdEncoding.EncodeToString([]byte("png-data")),
			)
		}),
	}
	go func() { _ = server.Serve(listener) }()
	defer server.Close()

	grantPath := filepath.Join(workspace, "context.json")
	grantRaw, err := json.Marshal(grant)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(grantPath, grantRaw, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv(wire.ContextEnv, grantPath)

	mode = "fail"
	failOut := filepath.Join(workspace, "out-fail")
	exit, stdout, stderr := invoke("plugin", "verify-render", "--request-file", requestPath, "--output-dir", failOut)
	if exit != 2 || stdout != "" || !strings.Contains(stderr, "stage=script") ||
		!strings.Contains(stderr, "TypeError: broken") || strings.Contains(stderr, "null") {
		t.Fatalf("unexpected fail result: exit=%d stdout=%q stderr=%q", exit, stdout, stderr)
	}
	if _, err := os.Stat(failOut); !os.IsNotExist(err) {
		t.Fatalf("failed render should not leave empty output directory: %v", err)
	}
	if received["status"] != "pending" {
		t.Fatalf("expected status forwarded to host, got %v", received["status"])
	}

	mode = "align_fail"
	alignOut := filepath.Join(workspace, "out-align")
	exit, stdout, stderr = invoke("plugin", "verify-render", "--request-file", requestPath, "--output-dir", alignOut)
	if exit != 1 || stderr != "" || !strings.Contains(stdout, `"ok":false`) {
		t.Fatalf("expected exit 1 with receipt on alignment failure: exit=%d stdout=%q stderr=%q", exit, stdout, stderr)
	}
	if _, err := os.Stat(filepath.Join(alignOut, "component.png")); err != nil {
		t.Fatalf("expected component.png written on exit 1: %v", err)
	}
	if _, err := os.Stat(filepath.Join(alignOut, "result.json")); err != nil {
		t.Fatalf("expected result.json written on exit 1: %v", err)
	}
}

func TestContractCommandsRemoved(t *testing.T) {
	_, root, _ := invoke("--help")
	if strings.Contains(root, "\n  contract ") {
		t.Fatal("root help lists the retired contract group")
	}
	for _, args := range [][]string{{"contract"}, {"contract", "list"}, {"contract", "describe"}, {"help", "contract"}} {
		exit, stdout, stderr := invoke(args...)
		if exit != 2 || stdout != "" || !strings.Contains(stderr, "Run scholarseed-cli --help.") {
			t.Errorf("%v returned %d, %q, %q", args, exit, stdout, stderr)
		}
	}
}

func TestOperationHelpExplainsRequestAndPrerequisites(t *testing.T) {
	for _, tt := range []struct {
		group, operation string
		expected         []string
	}{
		{"history", "list", []string{"limit (optional) integer [minimum=1, maximum=20, default=5]"}},
		{"resource", "read-text", []string{"paths (required) array of string [minItems=1, maxItems=20]"}},
		{"schedule", "run", []string{"Open a conversation in the target project.", "User confirmation applies.", "revision (required) integer [minimum=1]"}},
		{"literature", "delete", []string{"First use scholarseed-cli literature detail.", "User confirmation applies."}},
	} {
		exit, stdout, stderr := invoke(tt.group, tt.operation, "--help")
		if exit != 0 || stderr != "" {
			t.Errorf("%s %s help returned %d: %s", tt.group, tt.operation, exit, stderr)
		}
		for _, expected := range tt.expected {
			if !strings.Contains(stdout, expected) {
				t.Errorf("%s %s help omitted %q", tt.group, tt.operation, expected)
			}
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

func TestObservationContextSelectionDoesNotFallBackToGeneric(t *testing.T) {
	registry := catalog.Load()
	var op catalog.Operation
	for _, candidate := range registry.Operations {
		if candidate.Capability == "task" && candidate.Name == "observe" {
			op = candidate
		}
	}
	workspace, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(workspace, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(workspace, "observe.json")
	raw, err := json.Marshal(client.Grant{Version: registry.Wire.ContextVersion,
		SessionID: "turn", Token: "read-only", Workdir: workspace, ContextEnv: op.ContextEnv})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, observation, generic, code string
		args                             []string
	}{
		{"dedicated default", path, "", "bridge_address_invalid", nil},
		{"no generic fallback", "", path, "bridge_context_unavailable", nil},
		{"explicit dedicated", "", "", "bridge_address_invalid", []string{"--context-file", path}},
		{"invalid explicit wins", path, "", "bridge_context_unavailable", []string{"--context-file", path + ".missing"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv(op.ContextEnv, tt.observation)
			t.Setenv(registry.Wire.ContextEnv, tt.generic)
			args := append([]string{"task", "observe"}, tt.args...)
			exit, stdout, stderr := invoke(args...)
			var result struct{ Error string }
			if exit != 1 || stderr != "" || json.Unmarshal([]byte(stdout), &result) != nil || result.Error != tt.code {
				t.Fatalf("want %q, got exit %d stdout %q stderr %q", tt.code, exit, stdout, stderr)
			}
		})
	}
}
