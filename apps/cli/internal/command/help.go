package command

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"strings"

	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/catalog"
)

type schemaOutline struct {
	Required   []string                   `json:"required"`
	Properties map[string]json.RawMessage `json:"properties"`
}

func describe(op catalog.Operation) string {
	var out strings.Builder
	fmt.Fprintf(&out, "%s\n", op.Summary)
	if op.Guidance != "" && op.Guidance != op.Summary {
		fmt.Fprintf(&out, "\n%s\n", op.Guidance)
	}
	fmt.Fprintln(&out, "\nBefore running\n  Use a current ScholarSeed turn. Serve checks access, current state and the requested resources when you execute the command.")
	if op.ContextEnv != "" {
		fmt.Fprintf(&out, "  This operation uses only the host-issued read-only context at %s (or --context-file). A generic Bridge context cannot authorize it.\n", op.ContextEnv)
	}
	if op.Scope == "current_project" {
		fmt.Fprintln(&out, "  Open a conversation in the target project.")
	} else if op.Scope != "domain_checked" {
		fmt.Fprintf(&out, "  Scope %s.\n", strings.ReplaceAll(op.Scope, "_", " "))
	}
	for _, prerequisite := range op.Prerequisites {
		fmt.Fprintf(&out, "  First use %s %s %s.\n", name, prerequisite.Capability, prerequisite.Operation)
	}
	if op.Effect != "domain_checked" {
		fmt.Fprintf(&out, "  Effect: %s.\n", op.Effect)
	}
	switch op.Approval {
	case "none":
		fmt.Fprintln(&out, "  Confirmation: none.")
	case "user_confirm":
		fmt.Fprintln(&out, "  User confirmation applies. Wait for the user's decision on any confirmation card.")
	default:
		fmt.Fprintln(&out, "  Serve determines whether confirmation is needed. Wait for the user's decision if a card appears.")
	}
	if len(op.Checkpoints) > 0 {
		fmt.Fprintf(&out, "  Checkpoints %s wait for the user's decision on the product card.\n", strings.Join(op.Checkpoints, ", "))
	}
	fmt.Fprintln(&out, "\nRequest\n  Send business fields only. The product supplies turn authorization.")
	writeFields(&out, op.Schema)
	fmt.Fprintf(&out, "\nExample\n  Save this JSON as request.json in the workspace and replace example IDs or paths with real values.\n  %s\n  %s %s %s --request-file request.json\n", op.Example, name, op.Capability, op.Name)
	fmt.Fprintf(&out, "\nReceipt\n  %s\n  Read ok, error, validation_errors and next_action from the JSON receipt when present.\n", op.Result)
	var formatted bytes.Buffer
	if json.Indent(&formatted, op.Schema, "", "  ") == nil {
		fmt.Fprintf(&out, "\nRequest JSON Schema\n%s\n", &formatted)
	}
	return out.String()
}

func writeFields(out *strings.Builder, schema json.RawMessage) {
	var fields schemaOutline
	_ = json.Unmarshal(schema, &fields)
	var names []string
	for field := range fields.Properties {
		names = append(names, field)
	}
	sort.Strings(names)
	for _, field := range names {
		presence := "optional"
		if slices.Contains(fields.Required, field) {
			presence = "required"
		}
		fmt.Fprintf(out, "  %s (%s) %s\n", field, presence, fieldShape(fields.Properties[field]))
	}
}

func fieldShape(schema json.RawMessage) string {
	var fields map[string]json.RawMessage
	_ = json.Unmarshal(schema, &fields)
	var shape, reference string
	_ = json.Unmarshal(fields["type"], &shape)
	_ = json.Unmarshal(fields["$ref"], &reference)
	if reference != "" {
		shape = strings.TrimPrefix(reference, "#/$defs/")
	}
	if shape == "array" && len(fields["items"]) != 0 {
		shape += " of " + fieldShape(fields["items"])
	}
	for _, key := range []string{"anyOf", "oneOf"} {
		var choices []json.RawMessage
		_ = json.Unmarshal(fields[key], &choices)
		if len(choices) > 0 {
			var shapes []string
			for _, choice := range choices {
				shapes = append(shapes, fieldShape(choice))
			}
			shape = strings.Join(shapes, " | ")
		}
	}
	if shape == "" {
		shape = "see Request JSON Schema"
	}
	var details []string
	for _, key := range []string{"enum", "const", "minimum", "maximum", "exclusiveMinimum",
		"exclusiveMaximum", "minLength", "maxLength", "pattern", "minItems", "maxItems", "format", "default"} {
		if value := fields[key]; len(value) != 0 {
			details = append(details, key+"="+string(value))
		}
	}
	if len(details) > 0 {
		shape += " [" + strings.Join(details, ", ") + "]"
	}
	return shape
}
