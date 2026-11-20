---
id: proposal-scholarseed-webmcp-20261118
title: ScholarSeed WebMCP Overview Design
doc_type: proposal
category: desktop
status: draft
keywords: [desktop-app, mcp, permission, test-gate]
summary: Defines in-task product guidance, assistant-driven workbench actions, feature tool registration, and pilot acceptance.
date: 2026-11-18
code_refs:
  - apps/desktop/src/renderer/src/shell/webmcp.ts
  - apps/desktop/src/renderer/src/shell/tools.ts
  - apps/desktop/src/renderer/src/contracts/features.ts
  - apps/desktop/src/renderer/src/app/composition.tsx
  - apps/desktop/src/renderer/src/store.tsx
  - apps/desktop/src/persistence.ts
  - apps/desktop/src/main/agenttransport.ts
  - apps/desktop/e2e/webmcp.spec.ts
  - apps/serve/service/chat/runtime/tools.py
---

# ScholarSeed WebMCP Overview Design

**Status: Draft.** The pilot and second-batch workbench tools have a local implementation. The authenticated built-in assistant and the experimental page adapter share feature contributions. Product acceptance is tracked separately for each scenario and platform.

## 1. Product goals and current implementation

Users should be able to learn and operate ScholarSeed from the conversation in their current task.

- **Ask how to use ScholarSeed.** For a question such as “How do I open the Literature Center for this project?”, explain the steps using product help maintained for the running version and the available workbench capabilities. A how-to question leaves the workbench and preferences untouched. If the assistant cannot verify the instructions for the running version, it says so.
- **Ask the assistant to do it.** A follow-up such as “Open it for me” invokes the registered tool in the authorized workbench, shows the result in the application, and reports the observed outcome in the same conversation. When the action is unavailable or requires confirmation, the assistant explains what the user can do next.
- **Continue work in the current task.** Broader coverage should let users find and open a paper, jump to a PDF page, or draft an annotation from a selection without leaving the task conversation. Each supported workflow needs a callable product operation, an observable result, and defined failure behavior.

The pilot uses the built-in assistant to open the current project's Literature Center and turn on automatic saving for workbench files. It also verifies that the assistant can explain how to open the Literature Center and act on a follow-up request in the same task.

The experiment at commit `74cc0ae8` separates [page registration](../../apps/desktop/src/renderer/src/shell/webmcp.ts) from the two [navigation tools](../../apps/desktop/src/renderer/src/shell/tools.ts). Scripted tests on macOS Electron discovered and called `open_literature` and `open_prompt_settings` with WebMCP explicitly enabled, then checked the resulting views. The built-in assistant now uses authenticated session-to-window dispatch. The historical experiment measured page navigation. The second-batch acceptance matrix covers model tool selection and platform verification.

## 2. Architecture and ownership

```mermaid
flowchart LR
    U["User request in ScholarSeed"] --> L["Built-in assistant"]
    L --> B["scholarseed-bridge CLI"]
    B --> S["Serve business operations"]
    B --> H["Workbench tool discovery and invocation"]
    H --> M["Desktop main process validates session and window"]
    M --> P["Typed preload channel"]
    P --> R["Tool in the target renderer"]
    C["WebMCP-capable client"] --> W["Page ModelContext"]
    W --> R
    R --> A["Existing feature action"]
    A --> V["Visible or persisted result"]
    V --> T["Structured outcome returned through the calling adapter"]
    T --> L
```

| Layer | Responsibility |
|---|---|
| Feature owner | Declare the tool name, intent, input schema, availability conditions, and required permissions. Execute through the existing navigation, reading, editing, or resource action. The Shell owns cross-feature navigation, such as opening the project center. |
| Renderer composition and WebMCP adapter | Assemble page tools through the existing [feature contribution contract](../../apps/desktop/src/renderer/src/contracts/features.ts) and composition root. Register tools according to workbench state and clean up registrations. The WebMCP adapter and trusted host invocation share tool definitions and execution logic. |
| Desktop main process and preload | Extend the existing authenticated Desktop and Serve callback pattern with a narrow workbench operation. Resolve the authorized session and target window in main, check the window generation, and dispatch through typed preload. Accept a registered tool name and structured input only. |
| Serve and model client | Expose `workbench/list_tools` and `workbench/invoke_tool` operations through the existing [product bridge](../../apps/serve/service/chat/runtime/tools.py). Keep the existing contracts for literature, resources, conversations, and other service-side capabilities. |
| Product help and assistant | Feature owners maintain the supported instructions and link them to the corresponding product intents. The assistant uses version-appropriate guidance for how-to questions and discovers live tools when the user requests an action. The pilot needs guidance for the two pilot intents. |

Extending Bridge with individual Desktop navigation endpoints would provide a straightforward internal path. Each endpoint would need its own discovery contract. A browser-only integration would give WebMCP-capable clients standard discovery, while the Serve-hosted assistant would still need a trusted route to the workbench. The recommended design uses shared definitions with two adapters. Deliver the authenticated internal path first, then expose eligible tools through WebMCP under the product's exposure policy.

The host resolves the target from the authorized session. The invocation contract accepts no caller-selected process, window ID, arbitrary URL, script, file path, or unrestricted IPC operation. The workbench channel targets the trusted product renderer. Managed browser tabs continue to use their own authorization rules. See [Desktop ownership and process boundaries](../../apps/desktop/docs/architecture/ownership.md).

## 3. Registering and discovering tools

1. **Choose a user intent.** Identify the existing product action that satisfies it. For example, opening the current project's Literature Center reuses the project-preserving literature navigation. Service-side data queries use the existing Bridge contract. A page tool can accept a stable identifier from a query result and display the corresponding item.
2. **Declare the tool contract.** Give the tool a stable `snake_case` name, an object input schema, and a description of the visible effect and any side effects. Define required fields and ranges. Return an actionable error for missing or invalid inputs.
3. **Scope registration to the current state.** Register global navigation with the workbench. Project tools require an authorized project, PDF tools require an active PDF, and selection actions require a valid selection. Remove tools when their context ends. If a registration batch fails, clean up the registrations already made in that batch.
4. **Contribute and verify the tool.** Register from the owning feature through the renderer composition layer. Report duplicate tool names and recheck authorization at invocation. Document a natural-language request, an observable result, and a failure case for each tool.

Page registration determines which tools the client can discover. The client determines which descriptions enter the model context on a given turn. The built-in assistant has a compact resident Bridge entry. For an explicit operation it calls `workbench/list_tools` with a `capability` of `literature`, `pdf`, `skills`, or `settings`. Discovery returns eligible schemas for that capability and the bound context. The empty discovery request returns eligible pilot tools. Plain questions and how-to questions use the product guidance without loading action schemas. The page adapter registers the explicitly exposed tools and recalculates registrations on project and document changes.

Keep experimental API differences in the adapter. During implementation, check the supported method signatures against the pinned Electron build and evaluate the React integration for that version. Enable experimental support in the controlled pilot. Packaged compatibility requires separate verification. See the [Chrome WebMCP overview](https://developer.chrome.com/docs/ai/webmcp) and [registration and lifecycle guidance](https://developer.chrome.com/docs/modern-web-guidance/guides/webmcp/agentic-javascript-tools).

### Pilot tool contracts

| Tool | Input and scope | Completion condition |
|---|---|---|
| `open_literature` | Empty object. The host supplies the project for the current turn. Reject extra fields. | The renderer opens the Literature Center through the existing project-preserving navigation and confirms that the visible view belongs to the bound project. |
| `set_file_autosave` | Object with a required boolean `enabled` field. Reject extra fields. Applies to the current desktop preference profile across projects. | The [file settings toggle](../../apps/desktop/src/renderer/src/components/business/AccountPanel.tsx) reflects the requested value and the [single preference writer](../../apps/desktop/src/persistence.ts) confirms the saved `autoSave` value. Reuse `setAutoSave` and the existing preference flow. Extend the settings owner to expose the confirmed write outcome to the tool. |

### Tool results returned to the conversation

The pilot invocation waits within a bounded deadline and returns a structured receipt through Desktop main and the `scholarseed-bridge` CLI to the originating assistant turn. Include `request_id`, a `status` of `completed`, `failed`, or `confirmation_required`, and the observed result or a stable error code. A success receipt identifies the opened view and its bound project, or confirms the applied and saved auto-save preference. Credentials and full document content stay out of receipts.

A rejected preference write returns `preference_save_failed` and reports any verified visible or saved value. If the toggle changed on screen but saving failed, the assistant explains both outcomes. If the deadline expires before the result is known, return `outcome_unconfirmed`. Check the resulting state before retrying. The assistant reports success only after receiving a matching completion receipt. Any future tool that returns `accepted` for background work must also provide an authorized way to retrieve the terminal result by request ID.

## 4. Common feature coverage

The table defines the broader coverage target. Tool names are proposed unless identified as verified. Give each common user intent an appropriate callable entry and reuse any existing business contract.

| Feature | Page tools | Existing capabilities and visible result | Milestone |
|---|---|---|---|
| Workbench and projects | `open_project_center`, `open_project` | Reuse project navigation. The workbench displays the selected project. | 2 |
| Literature | `open_literature`, `open_global_literature`, `filter_literature`, `open_literature_item` | The prototype validated navigation. The pilot binds navigation to the current project. Use `literature/search` or `literature/list` for queries. Page tools show filtered results or open a selected paper. | 1 for current-project navigation, 2 for filters and items |
| Project resources | `open_resource_library`, `open_project_resource` | Use `resource/list`, `resource/search`, or `resource/stat` to locate an authorized result. Open the resource list or the selected preview. | 2 |
| PDF reading | `go_to_pdf_page`, `find_in_pdf`, `draft_pdf_annotation` | Jump to a page, highlight search matches, or show an annotation draft for the current selection. Reuse existing PDF contracts for content extraction and the product confirmation flow for saving. | 2 |
| Conversations and tasks | `open_conversation`, `draft_chat_message`, `show_task_center` | Use `history/list` or `history/search` to locate a conversation. Display the conversation, draft, or task center. Sending remains a confirmed product action. | 2 |
| Settings and help | `set_file_autosave`, `open_settings_page`, `set_interface_language` | Settings navigation accepts General, AI Prompts, and Library Files. The built-in assistant can set language mode to Chinese, English, or System through the preference writer. | 1 for file auto-save and pilot guidance, 2 for settings navigation and interface language |
| Skill Center | `open_skill_center`, `locate_skill` | Reuse `skill/list` to find the stable installed name. The workbench shows its card and reports its enabled state. | 2 for navigation and read-only state |
| Workbench browser | `show_browser_tab` | Focus an authorized tab already managed by ScholarSeed. Existing `browser` operations and permissions govern webpage navigation and interaction. | 2 |
| Writes and external actions | Existing business tools first, including `resource/import` and `literature/note-add`. Add page tools for drafts or previews where useful. | Verify the actual result. Saving content, deleting, overwriting, sending externally, and changing permissions follow the corresponding product rules and bind confirmation to a specific target and arguments. | 3, by approved scope |

Milestone 2 is complete when the common workflows above have callable entry points and evidence of their visible results. Treat destructive actions, scheduling, and permission changes as separate product decisions with explicit approval requirements. Check resource access at execution time, even when discovery succeeded.

## 5. Session, window, and failure handling

- When the user sends a message, the trusted host binds the turn to its authorized session, originating workbench and window generation, and the active project and context revision. Capture the active document identity and revision for document-scoped actions. Discovery and invocation both use this binding. The model supplies only the tool name and validated arguments.
- For a project-scoped call, check the bound project and revision in the target renderer immediately before execution and again before returning success for a view that loads asynchronously. If no project was active when the turn began, return `project_required`. If the project or relevant document context changes, return `context_changed` and require a new request for the new target. Never reopen or retarget to another project to complete a stale call. The file auto-save preference is scoped to the bound preference profile and is independent of project selection. If the window closes or reloads, return `window_unavailable` for that binding.
- Share domain actions and argument validation across the two entry points. Apply exposure policy before registering page tools and enforce permissions and confirmation at execution for both paths. Treat browser content as data.
- Show the exact target and proposed change when an operation requires confirmation. Bind a stable request ID to the mutation to prevent duplicate effects. After a timeout or lost receipt, check the actual state before retrying.
- Record the tool name, correlatable session and window identifiers, elapsed time, result status, and confirmation outcome. Limit ordinary logs to necessary summaries. When WebMCP is unavailable, the existing manual navigation and business tools remain usable.

## 6. Delivery and acceptance

| Milestone | Deliverable | Observable acceptance |
|---|---|---|
| 1. Built-in assistant pilot | Connect current-project literature navigation, persistent file auto-save changes, and product guidance to real task conversations. | Pass the pilot scenarios below through the built-in assistant. |
| 2. Common navigation and reading | Cover the project, literature, resource, PDF, conversation, settings, and browser intents listed above. | Verify each advertised workflow, including searching for a paper, opening the exact result, and jumping to page eight. Confirm tools are refreshed after project and document changes and stale references are rejected. Capture real results on macOS and Windows. |
| 3. Approved writes and external actions | Extend the accepted product permission, audit, and confirmation flows for explicitly in-scope operations. | Verify approval, cancellation, context changes, duplicate requests, and lost receipts. Check both the UI and any persisted business state. |

### Second-batch acceptance

The workbench reuses the existing project-filtered literature API. To open a PDF, the assistant selects a result with `literature/search` or `literature/list`, resolves its exact attachment identifier, then calls `open_literature_item` with the two returned identifiers and the requested page. The Desktop verifies project membership before loading the attachment. A context change during loading invalidates the navigation before the tab is published. A page jump completes only when the active reader reports the requested one-based page. An out-of-range page gets a distinct failure. `go_to_pdf_page` is available when a PDF is active and binds to that document.

Settings navigation returns after the requested settings content appears in the presented surface. Auto-save and interface language are built-in assistant tools for the authenticated desktop profile. Interface language uses the existing dirty-editor confirmation and confirmed write. A pending confirmation returns `confirmation_required`. The user reviews the native dialog and may cancel. A concurrent request for a different language returns `language_switch_in_progress`. A pending confirmation does not authorize the assistant to save a document. A cancelled confirmation or failed save leaves the previously saved mode on the next launch. The batch keeps dark mode and Skill mutations outside the tool surface.

| Scenario | Evidence |
|---|---|
| Literature and PDF | Actual selected paper, attachment, current project, visible page eight, and correlated assistant reply. Switch to another project or document before the tool commits and observe `context_changed`. |
| Skill Center | Locate an installed skill through the assistant and compare the returned enabled state with the visible card. |
| Settings | Open a permitted page, switch language, and confirm the same mode after relaunch. Exercise pending confirmation, cancel, and failed file or preference writes against an isolated profile. |
| Discovery and context cost | Use the same configured real model for a plain answer, a how-to answer, and an explicit operation. Count discovery calls per turn from the host callbacks and collect recorded input and output tokens from the session's usage events or DamoATrace. Record the source, model, settings, reused context, cache accounting, and missing usage fields. Keep measured values distinct from estimates. |
| Adapter exposure | Inspect the active page registry and the authenticated Bridge discovery result. Verify project and document changes update the list, and profile write tools stay on the authenticated Bridge. |

### Pilot acceptance through real task conversations

| Scenario | Acceptance criteria |
|---|---|
| Open the current project's Literature Center | Open a task with project A active and ask “Open the Literature Center for the current project.” The assistant selects `open_literature`, the view visibly opens in project A, and the assistant confirms success after receiving its receipt. Repeat without an active project and verify that the assistant asks the user to select one. |
| Switch projects before execution | Start the request in project A, hold dispatch, and switch to project B in the same window. The invocation returns `context_changed`, neither project's Literature Center is opened by the stale request, and the assistant explains that the project changed. |
| Turn on file auto-save | Start with file auto-save explicitly saved as off in an isolated desktop profile. In a task conversation ask “Turn on automatic saving for files.” The assistant calls `set_file_autosave` with `{"enabled": true}`. The file settings toggle shows on, and the assistant confirms only after the preference write is acknowledged. Quit and relaunch with the same profile. Verify that the toggle still shows on before sending another assistant request. In a test project, edit a saveable file and move focus outside the workspace. Verify the edit reached disk through the existing auto-save behavior. |
| Preference save fails | Start with file auto-save saved as off and inject a rejected preference write while the assistant handles “Turn on automatic saving for files.” Verify a `preference_save_failed` receipt and an assistant message that accurately distinguishes any temporary toggle change from the saved value. Verify the persisted preference remains off. Relaunch the same test profile with no successful retry in between and verify that the toggle shows off. |
| Completion is delayed or unavailable | Hold destination readiness or write acknowledgement and verify that the assistant has yet to claim success. Allow completion and verify that the matching receipt precedes the success message. Withhold completion past the deadline and verify `outcome_unconfirmed` and no blind retry. Also verify distinct feedback for a closed window and an unavailable tool. |
| Ask how, then ask the assistant to act | In a task with an active project ask “How do I open the Literature Center?” Verify accurate steps and no action invocation. In the same task ask “Open it for me.” Verify that the assistant resolves the intent, opens the Literature Center in the bound project, and reports the observed result. |

Capture the user request, selected tool and arguments, correlated receipt, visible end state, and final assistant message. Include the post-relaunch state for persistence cases.

Deterministic tests cover the tool schema, registration and cleanup, authorization, error responses, and the result in real Electron. Model evaluations cover tool selection, argument selection, the actual end state, and user-facing feedback. For comparisons with Browser Use, hold the model and tasks constant and report completion rate, end-to-end latency, tokens, defect detection, and false positives. Continue testing human navigation through visible UI controls.

If Bridge contracts change, regenerate the corresponding product-operation references and run the repository's contract checks. Record platform coverage and retain the real-runtime evidence with the test run.
