package command

import (
	"bytes"
	"context"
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
)

const (
	renderLaunchEnv = "SCHOLARSEED_COMPONENT_CHECK_LAUNCH"
	renderTimeout   = 30 * time.Second
	renderMaxOutput = 64 << 20
)

type renderRequest struct {
	Package       string          `json:"package"`
	Component     string          `json:"component"`
	Data          json.RawMessage `json:"data"`
	ReadySelector string          `json:"readySelector"`
	Checks        json.RawMessage `json:"checks"`
	Viewport      json.RawMessage `json:"viewport,omitempty"`
}

type renderCandidate struct {
	Valid    bool            `json:"valid"`
	SHA256   string          `json:"sha256"`
	Snapshot json.RawMessage `json:"snapshot"`
	Issues   json.RawMessage `json:"issues"`
}

func renderCommand(exit *int) *cobra.Command {
	var requestFile, outputDir string
	cmd := &cobra.Command{
		Use:   "verify-render",
		Short: "Verify an executable plugin component in hidden Desktop Electron.",
		Long: "Verify an executable plugin component in hidden Desktop Electron.\n\n" +
			"Run in a ScholarSeed Desktop shell with component verification available. Pass a JSON " +
			"request containing package, component, data, readySelector, and optional checks and viewport. " +
			"Use a fresh output directory. Inspect component.png and result.json there and the receipt on stdout.\n" +
			"Exit status 0 means the checks passed, 1 means they failed, and 2 means verification could not run.",
		Example: "  scholarseed-cli plugin verify-render --request-file work/render.json --output-dir work/render-result",
		Args:    cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			receipt, status, err := verifyRender(cmd.Context(), requestFile, outputDir)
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
	var request renderRequest
	if err := json.Unmarshal(body, &request); err != nil {
		return nil, 2, fmt.Errorf("decode render request: %w", err)
	}
	if request.Package == "" || request.Component == "" || len(request.Data) == 0 {
		return nil, 2, errors.New("render request requires package, component, and data")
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
	if len(request.Checks) == 0 || bytes.Equal(request.Checks, []byte("null")) {
		request.Checks = json.RawMessage("[]")
	}
	job := map[string]any{
		"snapshot": candidate.Snapshot, "component": request.Component, "data": request.Data,
		"readySelector": request.ReadySelector, "checks": request.Checks,
	}
	if len(request.Viewport) != 0 {
		job["viewport"] = request.Viewport
	}
	jobJSON, err := json.Marshal(job)
	if err != nil {
		return nil, 2, fmt.Errorf("encode render input: %w", err)
	}
	file, err := os.OpenFile(filepath.Join(directory, "input.json"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return nil, 2, fmt.Errorf("open render input: %w", err)
	}
	_, writeErr := file.Write(jobJSON)
	if err := errors.Join(writeErr, file.Close()); err != nil {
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
	if len(request.Viewport) != 0 {
		var requested, actual struct{ Width float64 }
		if json.Unmarshal(request.Viewport, &requested) != nil ||
			json.Unmarshal(receipt["viewport"], &actual) != nil || actual.Width != requested.Width {
			return nil, 2, fmt.Errorf("rendered viewport width %g CSS px did not match requested width %g", actual.Width, requested.Width)
		}
	}
	receipt["sha256"] = jsonString(candidate.SHA256)
	receipt["screenshot"] = jsonString(filepath.Join(directory, "component.png"))
	return receipt, status, nil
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
