// Package command provides the offline help and execution entry points.
package command

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/spf13/cobra"

	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/catalog"
	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/client"
	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/files"
)

const (
	name            = "scholarseed-cli"
	contextFileFlag = "context-file"
)

type input struct {
	inline string
	file   string
	stdin  bool
	callID string
}

type usageError struct {
	message string
	command *cobra.Command
}

func (err usageError) Error() string { return err.message }

func Run(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	registry := catalog.Load()
	root := group(name, "Run ScholarSeed product operations in the current turn.")
	root.Long = root.Short + "\n\nUse scholarseed-cli <capability> --help to list operations and scholarseed-cli <capability> <operation> --help for the request. Help works offline."
	root.CompletionOptions.DisableDefaultCmd = true
	root.SilenceUsage = true
	root.SilenceErrors = true
	root.SetArgs(args)
	root.SetIn(stdin)
	root.SetOut(stdout)
	root.SetErr(stderr)
	root.PersistentFlags().String(contextFileFlag, "",
		"Absolute path to the host-issued context file for a live turn (defaults to "+registry.Wire.ContextEnv+").")
	root.SetHelpCommand(&cobra.Command{
		Use:   "help [capability] [operation]",
		Short: "Show offline help for a command.",
		RunE: func(_ *cobra.Command, args []string) error {
			current, remaining, err := root.Find(args)
			if err != nil || len(remaining) != 0 {
				return usageError{"Unknown help topic.", current}
			}
			current.InitDefaultHelpFlag()
			return current.Help()
		},
	})

	groups := make(map[string]*cobra.Command, len(registry.Groups))
	for capability, summary := range registry.Groups {
		groups[capability] = group(capability, summary)
		root.AddCommand(groups[capability])
	}
	exit := 0
	for _, op := range registry.Operations {
		groups[op.Capability].AddCommand(operation(registry.Wire, op, &exit))
	}
	groups["plugin"].AddCommand(renderCommand(registry.Wire, &exit))

	current, err := root.ExecuteContextC(ctx)
	if err == nil {
		return exit
	}
	var usage usageError
	if errors.As(err, &usage) && usage.command != nil {
		current = usage.command
	}
	if current == nil {
		current = root
	}
	fmt.Fprintf(stderr, "Invalid command: %s\nRun %s.\n", err, help(current))
	return 2
}

func group(name, summary string) *cobra.Command {
	return &cobra.Command{
		Use:   name,
		Short: summary,
		Args: func(command *cobra.Command, args []string) error {
			if len(args) > 0 {
				return usageError{"Unknown command " + fmt.Sprintf("%q", args[0]) + ".", command}
			}
			return nil
		},
		RunE: func(command *cobra.Command, _ []string) error { return command.Help() },
	}
}

func help(command *cobra.Command) string {
	return command.CommandPath() + " --help"
}

func operation(wire catalog.Wire, op catalog.Operation, exit *int) *cobra.Command {
	var values input
	command := &cobra.Command{
		Use:   op.Name,
		Short: op.Summary,
		Long:  describe(op),
		Args:  cobra.NoArgs,
		RunE: func(command *cobra.Command, _ []string) error {
			callID, err := invocation(values.callID, command.Flags().Changed("call-id"))
			if err != nil {
				return usageError{err.Error(), command}
			}
			result := run(command, wire, op, values, callID)
			if !bytes.Equal(result["ok"], []byte("true")) {
				*exit = 1
			}
			encoder := json.NewEncoder(command.OutOrStdout())
			encoder.SetEscapeHTML(false)
			return encoder.Encode(result)
		},
	}
	flags := command.Flags()
	flags.StringVar(&values.inline, "json", "", "Business request as JSON (defaults to {}).")
	flags.StringVar(&values.file, "request-file", "", "Read UTF-8 JSON from a regular workspace file relative to the shell directory or by absolute path.")
	flags.BoolVar(&values.stdin, "stdin", false, "Read UTF-8 business JSON from standard input.")
	flags.StringVar(&values.callID, "call-id", "", "Optional stable invocation UUID for correlation.")
	command.MarkFlagsMutuallyExclusive("json", "request-file", "stdin")
	return command
}

func invocation(value string, supplied bool) (string, error) {
	if !supplied {
		var raw [16]byte
		if _, err := rand.Read(raw[:]); err != nil {
			return "", errors.New("could not generate an invocation UUID")
		}
		raw[6] = raw[6]&0x0f | 0x40
		raw[8] = raw[8]&0x3f | 0x80
		return hex.EncodeToString(raw[:]), nil
	}
	value = strings.TrimPrefix(value, "urn:uuid:")
	value = strings.Trim(value, "{}")
	value = strings.ReplaceAll(value, "-", "")
	if _, err := hex.DecodeString(value); err != nil || len(value) != 32 {
		return "", errors.New("--call-id requires a UUID")
	}
	return strings.ToLower(value), nil
}

func readInput(command *cobra.Command, values input, grant client.Grant) ([]byte, error) {
	if command.Flags().Changed("request-file") {
		body, err := files.Request(grant.Workdir, values.file)
		switch {
		case errors.Is(err, files.InvalidPath):
			return nil, client.Failure{Code: "bridge_request_file_invalid", Next: "Pass a file inside the authorized workspace. Relative paths start at the shell directory. Remove parent traversal."}
		case errors.Is(err, files.InvalidEncoding):
			return nil, client.Failure{Code: "bridge_request_file_invalid_encoding", Next: "Save the request as UTF-8 JSON and retry."}
		case err != nil:
			return nil, client.Failure{Code: "bridge_request_file_unavailable", Next: "Use an existing readable regular file. Symlinks and reparse points are rejected."}
		}
		return body, nil
	}
	if values.stdin {
		body, err := io.ReadAll(command.InOrStdin())
		if err != nil {
			return nil, client.Failure{Code: "bridge_invalid_parameters", Next: "Provide a readable UTF-8 JSON object on standard input."}
		}
		return body, nil
	}
	if values.inline == "" {
		return []byte("{}"), nil
	}
	return []byte(values.inline), nil
}

func run(command *cobra.Command, wire catalog.Wire, op catalog.Operation, values input, callID string) map[string]json.RawMessage {
	contextFile := command.Flags().Lookup(contextFileFlag)
	contextPath := contextFile.Value.String()
	if !contextFile.Changed {
		contextEnv := wire.ContextEnv
		if op.ContextEnv != "" {
			contextEnv = op.ContextEnv
		}
		contextPath = os.Getenv(contextEnv)
	}
	var grant client.Grant
	var err error
	withFile := command.Flags().Changed("request-file")
	if withFile {
		grant, err = client.ReadGrant(wire, contextPath)
		if err != nil {
			return failure(err)
		}
	}
	body, err := readInput(command, values, grant)
	if err != nil {
		return failure(err)
	}
	var fields map[string]json.RawMessage
	if !utf8.Valid(body) || json.Unmarshal(body, &fields) != nil || fields == nil {
		return failure(client.Failure{Code: "bridge_invalid_parameters", Next: "Provide one UTF-8 JSON object. See " + help(command) + "."})
	}
	if !withFile {
		grant, err = client.ReadGrant(wire, contextPath)
		if err != nil {
			return failure(err)
		}
	}
	var checkpoint string
	_ = json.Unmarshal(fields["checkpoint"], &checkpoint)
	result, err := client.Execute(command.Context(), wire, grant, op, body, callID,
		op.Blocking || slices.Contains(op.Checkpoints, checkpoint))
	if err != nil {
		return failure(err)
	}
	addRecovery(result, command)
	return result
}

func jsonString(value string) json.RawMessage {
	raw, _ := json.Marshal(value)
	return raw
}

func failure(err error) map[string]json.RawMessage {
	var safe client.Failure
	if !errors.As(err, &safe) {
		safe = client.Failure{Code: "bridge_request_failed", Next: "Check the current ScholarSeed turn before trying again."}
	}
	return map[string]json.RawMessage{
		"ok": json.RawMessage("false"), "error": jsonString(safe.Code), "next_action": jsonString(safe.Next),
	}
}

func addRecovery(result map[string]json.RawMessage, command *cobra.Command) {
	var next, code, status string
	_ = json.Unmarshal(result["next_action"], &next)
	_ = json.Unmarshal(result["error"], &code)
	_ = json.Unmarshal(result["status"], &status)
	if next != "" || (bytes.Equal(result["ok"], []byte("true")) && status != "partial") {
		return
	}
	switch {
	case status == "partial" || len(result["retry_files"]) != 0:
		next = "Inspect the per-item receipts. Correct failures and retry only items identified by retry_files."
	case code == "bridge_access_denied" || code == "bridge_context_unavailable":
		next = client.ContextUnavailable.Next
	case code == "plan_not_enabled":
		next = "Use plan enable only when the user or an active workflow requires a structured plan. See scholarseed-cli plan enable --help."
	case code == "bridge_invalid_parameters" || len(result["validation_errors"]) != 0:
		next = "Correct the rejected fields against " + help(command) + "."
	case strings.Contains(code, "conflict") || strings.Contains(code, "stale_revision") || strings.Contains(code, "version_mismatch"):
		next = "Read the latest product state and revision. Re-evaluate the requested change before submitting again."
	case bytes.Equal(result["cancelled"], []byte("true")):
		next = "Respect the cancelled decision. Continue only after a new user request."
	default:
		next = "Read the receipt and check the prerequisites in " + help(command) + " before deciding whether to retry."
	}
	result["next_action"] = jsonString(next)
}
