---
name: scholarseed-product-operations
version: "2026.11.27+2"
description: >-
  Use ScholarSeed product operations, conversation components, local code execution
  and project edits, including document translation. Covers resources/PDFs,
  retrieval, history, delivery/imports, memory recall and explicit requests to
  remember, plans, schedules, MCP, webpages, problem feedback
  and permission recovery. Load for requests to report a conversation problem, workbench
  how-to and operation requests, or choosing displayed rows even if no card was requested.
  Also load for independent assessments of multiple supplied items followed by a shared conclusion.
  Skip for self-contained text answers outside these tasks.
metadata:
  version: "2026.11.27+2"
---

# ScholarSeed Product Operations

**English** · [简体中文](SKILL.zh.md)

Load only the reference needed for the next action. Do not preload all linked guides.
Read one language version, not both.
Reuse unchanged guidance still in context; reread after change or context loss.
Do not load Bridge merely to run local code or use the native plan tool.

| Intent | Read directly |
| --- | --- |
| Run code or install dependencies, including research/data work | [Execution](references/execution.md) |
| Translate multiple documents into separate deliverables | [Translation](references/translation.md) |
| Analyze several supplied items independently for a combined conclusion, delegate independent work, or coordinate a bounded subagent queue | [Delegation](references/delegation.md) |
| Edit project files, test or maintain a repository | [Project](references/project.md) |
| Recover a denied tool call | [Recovery](references/recovery.md) |
| Read/manage project resources | [Resources](references/scholarseed-cli/guides/resources.md) |
| Interpret PDFs or retrieve evidence | [Evidence](references/scholarseed-cli/guides/retrieval.md) |
| Read earlier/attached conversations | [History](references/scholarseed-cli/guides/history.md) |
| Prepare or submit problem feedback about the current conversation | [Feedback](#problem-feedback) |
| Inspect memory state, recall evidence or explicitly remember a preference | [Memory](references/scholarseed-cli/guides/memory.md) |
| Transfer/process/publish files or directories | [Artifacts](references/scholarseed-cli/guides/artifacts.md) |
| Explicitly import into a library | [Imports](references/scholarseed-cli/guides/imports.md) |
| Manage a product plan | [Plans](references/scholarseed-cli/guides/plans.md) |
| Create, inspect or manage scheduled tasks in the current project | [Scheduled tasks](references/schedules.md) |
| Explore hot papers and related papers | [Paper discovery](references/scholarseed-cli/guides/discovery.md) |
| Inspect/change MCP servers | [MCP](references/scholarseed-cli/guides/mcp.md) |
| Open a webpage, including external-browser requests | [Browser](references/scholarseed-cli/guides/browser.md) |
| Provide a clickable source/result/file entry | [Links](references/scholarseed-frontend/README.md) |
| Use native artifact previews or the workbench | [Workbench](references/scholarseed-chat-ui/guides/workbench.md) |
| Explain how to use literature and desktop settings, or perform an explicit workbench action | [Workbench operations](references/workbench-operations.md) |
| Show ordinary charts or tables | [Display](references/scholarseed-chat-ui/guides/conversation.md) |
| Let the user pick rows and continue | [Selection](references/scholarseed-chat-ui/guides/selection.md) |
| Create/edit a task Canvas | [Canvas](references/scholarseed-chat-ui/guides/canvas.md) |
| Author an executable custom card/plugin | [Authoring](references/scholarseed-chat-ui/guides/authoring.md) |

Before a Bridge call, read the short [protocol](references/scholarseed-cli/README.md)
once and run the selected operation's `--help`. For an unclear UI choice use the
[UI chooser](references/scholarseed-chat-ui/README.md), not every UI guide.

For file-only transfer or processing, use the artifacts guide; File bytes are not
research evidence. Do not load retrieval or library workflows just because a file
is a PDF. Evidence tasks route to `pdf-evidence`, `web-search` or `project-literature`;
research reasoning remains with `academic-research-guidance`.
Use text when clearer. Input, progress, clarification, authorization and recovery
remain native product flows. This skill grants no access or write permission.

## Problem feedback

For an explicit feedback request, invoke `feedback prepare` with an empty request.
Describe the observed behavior and expected result in the user's language, using
the previous turn and returned diagnostics. Mark missing evidence or a suspected
cause as uncertain. Include only relevant details and evidence references.
If the user asked to send feedback, invoke `feedback submit` with the description.
Desktop opens the editable form and waits for the user's submission decision.
Use the returned status and ID as the receipt. Do not retry an unconfirmed submission.

For remembered file attention or annotations, use `perception.search` in the current
project, then `perception.detail` or `perception.evidence` when the injected file
memories are insufficient. These file memories complement the existing conversation
`memory.*` tools. Use the selected operation's `--help`. A paper comment
is evidence of local attention, not a universal user belief; archived fragments
are historical and must not be presented as current file contents.
