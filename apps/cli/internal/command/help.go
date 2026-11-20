package command

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/alibaba-damo-academy/ScholarSeed/apps/cli/internal/catalog"
)

type schemaOutline struct {
	Required   []string `json:"required"`
	Properties map[string]struct {
		Default json.RawMessage `json:"default"`
	} `json:"properties"`
}

func describe(op catalog.Operation) string {
	var out strings.Builder
	fmt.Fprintf(&out, "%s\n", op.Summary)
	if op.Guidance != "" && op.Guidance != op.Summary {
		fmt.Fprintf(&out, "\n%s\n", op.Guidance)
	}
	fmt.Fprintln(&out, "\nBefore running\n  Use a current ScholarSeed turn. Run 'scholarseed-cli contract list' to inspect live availability.")
	if op.Scope == "current_project" {
		fmt.Fprintln(&out, "  Open a conversation in the target project.")
	}
	if len(op.Prerequisites) > 0 && string(op.Prerequisites) != "[]" {
		fmt.Fprintf(&out, "  Prior operations: %s\n", op.Prerequisites)
	}
	if op.Effect != "domain_checked" {
		fmt.Fprintf(&out, "  Effect: %s.\n", op.Effect)
	}
	switch {
	case op.Blocking || op.Approval == "user_confirm":
		fmt.Fprintln(&out, "  If Serve presents a confirmation, wait for the user to act on the card.")
	case len(op.Checkpoints) > 0:
		fmt.Fprintf(&out, "  Checkpoints %s wait for the user's decision on the product card.\n", strings.Join(op.Checkpoints, ", "))
	}
	var fields schemaOutline
	_ = json.Unmarshal(op.Schema, &fields)
	fmt.Fprintln(&out, "\nRequest\n  Send business fields only. The product supplies turn authorization.")
	if len(fields.Required) > 0 {
		fmt.Fprintf(&out, "  Required: %s.\n", strings.Join(fields.Required, ", "))
	}
	var defaults []string
	for field, property := range fields.Properties {
		if len(property.Default) != 0 {
			defaults = append(defaults, field+"="+string(property.Default))
		}
	}
	if len(defaults) > 0 {
		sort.Strings(defaults)
		fmt.Fprintf(&out, "  Defaults: %s.\n", strings.Join(defaults, ", "))
	}
	fmt.Fprintf(&out, "  Save this example JSON as request.json in the workspace and replace example IDs or paths with real values:\n  %s\n  %s %s %s --request-file request.json\n", op.Example, name, op.Capability, op.Name)
	fmt.Fprintf(&out, "\nReceipt\n  %s\n  A JSON object is written to stdout. Inspect ok and any error or next_action.\n", op.Result)
	var formatted bytes.Buffer
	if json.Indent(&formatted, op.Schema, "", "  ") == nil {
		fmt.Fprintf(&out, "\nRequest JSON Schema\n%s\n", &formatted)
	}
	return out.String()
}
