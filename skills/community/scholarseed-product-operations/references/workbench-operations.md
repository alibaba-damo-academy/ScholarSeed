# Workbench Operations

**English** · [简体中文](workbench-operations.zh.md)

For a how-to question, explain the steps and leave the workbench unchanged:

- **Open the current project's literature.** Select the project, open its project files, and select the literature category. On a narrow workbench, choose that category from the category menu.
- **Open the global Literature Center.** Choose Literature in the main activity rail. To filter the list, enter a title, author, or identifier and use the PDF-availability filter.
- **Use the Skill Center.** Open Extensions in the activity rail, choose Skills, and search by skill name. The card shows whether it is enabled.
- **Open settings.** Open the account menu, choose Settings, and select General, AI Prompts, or Library files. Use the language control in the account menu to choose Chinese, English, or System. If the app asks to save unsaved files, review them and confirm or cancel in the app.
- **Turn on automatic saving for files.** Open Settings from the account menu, choose Library files, and turn on **Automatically save files**. This desktop preference applies across projects. The workbench automatically saves the focused editable file when focus leaves the workbench.

When the user asks you to do it, including a follow-up such as “Do it for me,” use `scholarseed-cli` with capability `workbench`. Discover only the relevant capability with `list_tools`, then call `invoke_tool` with the discovered name and input.

| Intent | Discovery input | Discovered tool and input |
|---|---|---|
| Open current-project literature | `{"capability":"literature"}` | `open_literature` with `{}` |
| Open global literature | `{"capability":"literature"}` | `open_global_literature` with `{}` |
| Filter the current literature list | `{"capability":"literature"}` | `filter_literature` with the requested `query` and optional `pdf` filter |
| Open a paper at a specific page | `{"capability":"literature"}` | Run `literature/search` or `literature/list` first. Pass the returned `ref_id` and exact PDF `attachment_id`, plus `page`, to `open_literature_item`. |
| Jump within the active PDF | `{"capability":"pdf"}` | `go_to_pdf_page` with the one-based `page` |
| Locate an installed skill and check enablement | `{"capability":"skills"}` | Use `skill/list`, then pass the stable `name` to `locate_skill`. |
| Open AI Prompts settings | `{"capability":"settings"}` | `open_settings_page` with `{"page":"prompts"}` |
| Use English in the interface | `{"capability":"settings"}` | `set_interface_language` with `{"mode":"en"}` |
| Turn on file auto-save | `{"capability":"settings"}` | `set_file_autosave` with `{"enabled":true}` |

When language switching returns `confirmation_required`, ask the user to review the existing unsaved-file dialog and act there. Report the change only after a completed receipt. Do not retry or approve an unsaved-file action on the user's behalf.

Use `scholarseed-cli workbench --help` to find operations and the selected operation's `--help` for its request.

If no project is active, ask the user to select one. If the project changes before the operation completes, tell the user and wait for a new request. Confirm a navigation or preference update after the tool returns `status: completed`. If the tool is unavailable, give the manual steps. If the write fails, explain the failed save even if the switch changed on screen. If the outcome is unconfirmed, report that uncertainty.
