package command

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/catalog"
	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/client"
	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/files"
)

const (
	renderLaunchEnv    = "SCHOLARSEED_COMPONENT_CHECK_LAUNCH"
	renderTimeout      = 30 * time.Second
	renderMaxOutput    = 64 << 20
	renderArchiveLimit = 20 << 20
	renderRequestLimit = 10 << 20
	renderHostTimeout  = 50
	renderHostRoute    = "/api/internal/bridge/plugin/verify_render"
	renderMinSelectors = 2
)

type renderRequest struct {
	Package       string          `json:"package"`
	Component     string          `json:"component"`
	Data          json.RawMessage `json:"data"`
	ReadySelector string          `json:"readySelector"`
	Checks        json.RawMessage `json:"checks"`
	Viewport      json.RawMessage `json:"viewport,omitempty"`
	Status        string          `json:"status,omitempty"`
	Draft         json.RawMessage `json:"draft,omitempty"`
}

var renderValidStatuses = map[string]bool{
	"pending":    true,
	"submitting": true,
	"resolved":   true,
	"cancelled":  true,
	"stale":      true,
	"unknown":    true,
}

type renderCandidate struct {
	Valid    bool            `json:"valid"`
	SHA256   string          `json:"sha256"`
	Snapshot json.RawMessage `json:"snapshot"`
	Issues   json.RawMessage `json:"issues"`
}

func renderCommand(wire catalog.Wire, exit *int) *cobra.Command {
	var requestFile, outputDir string
	cmd := &cobra.Command{
		Use:   "verify-render",
		Short: "Verify an executable plugin component in hidden Desktop Electron.",
		Long: "Verify an executable plugin component in hidden Desktop Electron.\n\n" +
			"Run in a current ScholarSeed Desktop turn. Pass a JSON " +
			"request containing package, component, data, readySelector, and optional checks and viewport. " +
			"Each alignment check needs at least two CSS selectors in checks[].selectors, " +
			"for example [\".first-stage\", \".last-stage\"]. " +
			"Use a fresh output directory. Inspect component.png and result.json there and the receipt on stdout.\n" +
			"Exit status 0 means the checks passed, 1 means they failed, and 2 means verification could not run.",
		Example: "  scholarseed-cli plugin verify-render --request-file work/render.json --output-dir work/render-result",
		Args:    cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			contextFile := cmd.Flags().Lookup(contextFileFlag)
			contextPath := contextFile.Value.String()
			if !contextFile.Changed {
				contextPath = os.Getenv(wire.ContextEnv)
			}
			var receipt map[string]json.RawMessage
			var status int
			var err error
			if contextPath != "" || contextFile.Changed {
				receipt, status, err = verifyHostedRender(cmd.Context(), wire, contextPath, requestFile, outputDir)
			} else {
				receipt, status, err = verifyRender(cmd.Context(), requestFile, outputDir)
			}
			if err != nil {
				fmt.Fprintln(cmd.ErrOrStderr(), err)
				*exit = 2
				return nil
			}
			*exit = status
			encoder := json.NewEncoder(cmd.OutOrStdout())
			encoder.SetEscapeHTML(false)
			return encoder.Encode(receipt)
		},
	}
	cmd.Flags().StringVar(&requestFile, "request-file", "", "Read the render request from a UTF-8 JSON file.")
	cmd.Flags().StringVar(&outputDir, "output-dir", "", "Write rendering evidence to a new directory.")
	_ = cmd.MarkFlagRequired("request-file")
	_ = cmd.MarkFlagRequired("output-dir")
	return cmd
}

func verifyHostedRender(
	ctx context.Context, wire catalog.Wire, contextPath, requestFile, outputDir string,
) (map[string]json.RawMessage, int, error) {
	grant, err := client.ReadGrant(wire, contextPath)
	if err != nil {
		return nil, 2, fmt.Errorf("%w: %s", err, client.ContextUnavailable.Next)
	}
	body, err := files.Binary(grant.Workdir, requestFile, renderRequestLimit)
	if err != nil {
		return nil, 2, fmt.Errorf("read render request in the current workspace: %w", err)
	}
	request, err := decodeRenderRequest(body)
	if err != nil {
		return nil, 2, err
	}
	archive, err := files.Binary(grant.Workdir, request.Package, renderArchiveLimit)
	if err != nil {
		return nil, 2, fmt.Errorf("read candidate package in the current workspace: %w", err)
	}
	if outputDir == "" {
		return nil, 2, errors.New("provide a fresh render output directory")
	}
	directory, err := filepath.Abs(outputDir)
	if err != nil {
		return nil, 2, fmt.Errorf("resolve render output directory: %w", err)
	}
	if _, err := os.Stat(directory); err == nil {
		return nil, 2, fmt.Errorf("create fresh render output directory: %s already exists", directory)
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, 2, fmt.Errorf("check render output directory: %w", err)
	}
	job := map[string]any{
		"archive": archive, "component": request.Component, "data": request.Data,
		"readySelector": request.ReadySelector, "checks": request.Checks,
	}
	if len(request.Viewport) != 0 {
		job["viewport"] = request.Viewport
	}
	if request.Status != "" {
		job["status"] = request.Status
	}
	if len(request.Draft) != 0 && !bytes.Equal(request.Draft, []byte("null")) {
		job["draft"] = request.Draft
	}
	payload, err := json.Marshal(job)
	if err != nil {
		return nil, 2, fmt.Errorf("encode render input: %w", err)
	}
	callID, err := invocation("", false)
	if err != nil {
		return nil, 2, err
	}
	ctx, cancel := context.WithTimeout(ctx, renderHostTimeout*time.Second)
	defer cancel()
	result, err := client.Execute(ctx, wire, grant,
		catalog.Operation{Route: renderHostRoute, Timeout: renderHostTimeout}, payload, callID, false)
	if err != nil {
		return nil, 2, fmt.Errorf("Desktop component verification is unavailable: %w", err)
	}
	if !bytes.Equal(result["ok"], []byte("true")) {
		return nil, 2, formatRenderFailure(result)
	}
	var receipt map[string]json.RawMessage
	var screenshot []byte
	var ok bool
	if json.Unmarshal(result["receipt"], &receipt) != nil ||
		json.Unmarshal(receipt["ok"], &ok) != nil ||
		!bytes.Equal(receipt["sha256"], jsonString(fmt.Sprintf("%x", sha256.Sum256(archive)))) ||
		json.Unmarshal(result["screenshot"], &screenshot) != nil || len(screenshot) == 0 {
		return nil, 2, errors.New("Desktop returned an invalid render result")
	}
	if err := checkRenderViewport(request, receipt); err != nil {
		return nil, 2, err
	}
	if err := os.Mkdir(directory, 0o700); err != nil {
		return nil, 2, fmt.Errorf("create fresh render output directory: %w", err)
	}
	receipt["screenshot"] = jsonString(filepath.Join(directory, "component.png"))
	if err := writeRenderFile(filepath.Join(directory, "component.png"), screenshot); err != nil {
		return nil, 2, fmt.Errorf("write component screenshot: %w", err)
	}
	encoded, err := json.Marshal(receipt)
	if err != nil {
		return nil, 2, fmt.Errorf("encode component receipt: %w", err)
	}
	if err := writeRenderFile(filepath.Join(directory, "result.json"), encoded); err != nil {
		return nil, 2, fmt.Errorf("write component receipt: %w", err)
	}
	if !ok {
		return receipt, 1, nil
	}
	return receipt, 0, nil
}

func writeRenderFile(path string, data []byte) error {
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, writeErr := file.Write(data)
	return errors.Join(writeErr, file.Close())
}

func verifyRender(ctx context.Context, requestFile, outputDir string) (map[string]json.RawMessage, int, error) {
	var launch []string
	if json.Unmarshal([]byte(os.Getenv(renderLaunchEnv)), &launch) != nil ||
		len(launch) < 1 || len(launch) > 2 ||
		slices.ContainsFunc(launch, func(path string) bool { return !filepath.IsAbs(path) }) {
		return nil, 2, errors.New("Desktop component verification is unavailable in this shell")
	}
	if requestFile == "" || outputDir == "" {
		return nil, 2, errors.New("provide a render request file and a fresh output directory")
	}
	body, err := os.ReadFile(requestFile)
	if err != nil {
		return nil, 2, fmt.Errorf("read render request: %w", err)
	}
	request, err := decodeRenderRequest(body)
	if err != nil {
		return nil, 2, err
	}
	request.Package, err = filepath.Abs(request.Package)
	if err != nil {
		return nil, 2, fmt.Errorf("resolve candidate package: %w", err)
	}
	candidate, err := prepareRender(ctx, request)
	if err != nil {
		return nil, 2, err
	}
	directory, err := filepath.Abs(outputDir)
	if err != nil {
		return nil, 2, fmt.Errorf("resolve render output directory: %w", err)
	}
	if err := os.Mkdir(directory, 0o700); err != nil {
		return nil, 2, fmt.Errorf("create fresh render output directory: %w", err)
	}
	job := map[string]any{
		"snapshot": candidate.Snapshot, "component": request.Component, "data": request.Data,
		"readySelector": request.ReadySelector, "checks": request.Checks,
	}
	if len(request.Viewport) != 0 {
		job["viewport"] = request.Viewport
	}
	if request.Status != "" {
		job["status"] = request.Status
	}
	if len(request.Draft) != 0 && !bytes.Equal(request.Draft, []byte("null")) {
		job["draft"] = request.Draft
	}
	jobJSON, err := json.Marshal(job)
	if err != nil {
		return nil, 2, fmt.Errorf("encode render input: %w", err)
	}
	if err := writeRenderFile(filepath.Join(directory, "input.json"), jobJSON); err != nil {
		return nil, 2, fmt.Errorf("write render input: %w", err)
	}

	renderCtx, cancel := context.WithTimeout(ctx, renderTimeout)
	defer cancel()
	cmd := exec.CommandContext(renderCtx, launch[0], append(launch[1:], "--component-check", directory)...)
	hideRenderWindow(cmd)
	cmd.Env = slices.DeleteFunc(os.Environ(), func(entry string) bool {
		key, _, _ := strings.Cut(entry, "=")
		return strings.EqualFold(key, "ELECTRON_RUN_AS_NODE") || strings.EqualFold(key, "NODE_OPTIONS")
	})
	var stderr renderBuffer
	cmd.Stderr = &stderr
	cmd.WaitDelay = time.Second
	status := 0
	if err := cmd.Run(); err != nil {
		var exitErr *exec.ExitError
		if renderCtx.Err() != nil || !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
			return nil, 2, fmt.Errorf("Desktop component verification failed: %w %s", err, strings.TrimSpace(stderr.data.String()))
		}
		status = 1
	}
	body, err = os.ReadFile(filepath.Join(directory, "result.json"))
	if err != nil {
		return nil, 2, fmt.Errorf("read render result: %w", err)
	}
	var receipt map[string]json.RawMessage
	if err := json.Unmarshal(body, &receipt); err != nil || receipt == nil {
		return nil, 2, errors.New("Desktop returned an invalid render result")
	}
	if err := checkRenderViewport(request, receipt); err != nil {
		return nil, 2, err
	}
	receipt["sha256"] = jsonString(candidate.SHA256)
	receipt["screenshot"] = jsonString(filepath.Join(directory, "component.png"))
	return receipt, status, nil
}

func decodeRenderRequest(body []byte) (renderRequest, error) {
	var request renderRequest
	if err := json.Unmarshal(body, &request); err != nil {
		return renderRequest{}, fmt.Errorf("decode render request: %w", err)
	}
	if request.Package == "" || request.Component == "" || len(request.Data) == 0 {
		return renderRequest{}, errors.New("render request requires package, component, and data")
	}
	if strings.TrimSpace(request.ReadySelector) == "" {
		return renderRequest{}, errors.New("invalid render request: readySelector requires a non-empty CSS selector")
	}
	if isHostRootSelector(request.ReadySelector) {
		return renderRequest{}, errors.New("invalid render request: readySelector must target a visible element rendered inside #root, not #root itself")
	}
	if request.Status != "" && !renderValidStatuses[request.Status] {
		return renderRequest{}, errors.New("invalid render request: status must be one of pending, submitting, resolved, cancelled, stale, or unknown")
	}
	if len(request.Draft) != 0 && !bytes.Equal(request.Draft, []byte("null")) {
		var draft map[string]any
		if err := json.Unmarshal(request.Draft, &draft); err != nil || draft == nil {
			return renderRequest{}, errors.New("invalid render request: draft must be a JSON object")
		}
	}
	if len(request.Checks) == 0 || bytes.Equal(request.Checks, []byte("null")) {
		request.Checks = json.RawMessage("[]")
	}
	var checks []struct{ Selectors []string }
	if err := json.Unmarshal(request.Checks, &checks); err != nil {
		return renderRequest{}, fmt.Errorf("invalid render request: checks requires an array of alignment checks with CSS selectors: %w", err)
	}
	for index, check := range checks {
		if len(check.Selectors) < renderMinSelectors {
			return renderRequest{}, fmt.Errorf("invalid render request: checks[%d].selectors requires at least two CSS selectors (got %d)", index, len(check.Selectors))
		}
	}
	return request, nil
}

func isHostRootSelector(selector string) bool {
	for _, part := range strings.Split(selector, ",") {
		switch strings.ToLower(strings.TrimSpace(part)) {
		case "#root", "div#root", "*#root":
			return true
		}
	}
	return false
}

func decodeRenderString(raw json.RawMessage) string {
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return ""
	}
	var value string
	if err := json.Unmarshal(raw, &value); err == nil {
		return strings.TrimSpace(value)
	}
	return strings.TrimSpace(string(raw))
}

func hasRenderList(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return false
	}
	var items []json.RawMessage
	if err := json.Unmarshal(trimmed, &items); err == nil {
		return len(items) > 0
	}
	return true
}

func formatRenderFailure(result map[string]json.RawMessage) error {
	code := decodeRenderString(result["error"])
	if code == "" {
		code = "component_render_failed"
	}
	stage := decodeRenderString(result["stage"])
	message := decodeRenderString(result["message"])
	var builder strings.Builder
	builder.WriteString("Desktop component verification failed (")
	builder.WriteString(code)
	if stage != "" {
		builder.WriteString(", stage=")
		builder.WriteString(stage)
	}
	builder.WriteString(")")
	if message != "" {
		builder.WriteString(": ")
		builder.WriteString(message)
	}
	if hasRenderList(result["renderErrors"]) {
		builder.WriteString("; renderErrors: ")
		builder.Write(bytes.TrimSpace(result["renderErrors"]))
	}
	if hasRenderList(result["issues"]) {
		builder.WriteString("; issues: ")
		builder.Write(bytes.TrimSpace(result["issues"]))
	}
	return errors.New(builder.String())
}

func checkRenderViewport(request renderRequest, receipt map[string]json.RawMessage) error {
	if len(request.Viewport) != 0 {
		var requested, actual struct{ Width float64 }
		if json.Unmarshal(request.Viewport, &requested) != nil ||
			json.Unmarshal(receipt["viewport"], &actual) != nil || actual.Width != requested.Width {
			return fmt.Errorf("rendered viewport width %g CSS px did not match requested width %g", actual.Width, requested.Width)
		}
	}
	return nil
}

func prepareRender(ctx context.Context, request renderRequest) (renderCandidate, error) {
	input, err := json.Marshal(map[string]any{
		"package": request.Package, "component": request.Component, "data": request.Data,
	})
	if err != nil {
		return renderCandidate{}, fmt.Errorf("encode candidate validation input: %w", err)
	}
	prepareCtx, cancel := context.WithTimeout(ctx, renderTimeout)
	defer cancel()
	executable, args := renderPython()
	cmd := exec.CommandContext(prepareCtx, executable, args...)
	hideRenderWindow(cmd)
	cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8")
	cmd.Stdin = bytes.NewReader(input)
	var stdout, stderr renderBuffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	cmd.WaitDelay = time.Second
	runErr := cmd.Run()
	var candidate renderCandidate
	decodeErr := json.Unmarshal(stdout.data.Bytes(), &candidate)
	if runErr == nil && decodeErr == nil && candidate.Valid && len(candidate.Snapshot) != 0 {
		return candidate, nil
	}
	if len(candidate.Issues) != 0 {
		return renderCandidate{}, fmt.Errorf("candidate validation failed: %s", candidate.Issues)
	}
	if runErr != nil {
		return renderCandidate{}, fmt.Errorf("candidate validation failed: %w %s", runErr, strings.TrimSpace(stderr.data.String()))
	}
	return renderCandidate{}, errors.New("candidate validation returned no usable component")
}

type renderBuffer struct{ data bytes.Buffer }

func (buffer *renderBuffer) Write(p []byte) (int, error) {
	if len(p) > renderMaxOutput-buffer.data.Len() {
		return 0, errors.New("component verification exceeded its process output limit")
	}
	return buffer.data.Write(p)
}
