# Workbench Operations

**English** · [简体中文](workbench-operations.zh.md)

For a how-to question, explain the steps and leave the workbench unchanged:

- **Open the current project's literature.** Select the project, open its project files, and select the literature category. On a narrow workbench, choose that category from the category menu.
- **Open the global Literature Center.** Choose Literature in the main activity rail. To filter the list, enter a title, author, or identifier and use the PDF-availability filter.
- **Use the Skill Center.** Open Extensions in the activity rail, choose Skills, and search by skill name. The card shows whether it is enabled.
- **Open settings.** Open the account menu, choose Settings, and select the requested visible settings page. Use the language control in the account menu to choose Chinese, English, or System. If the app asks to save unsaved files, review them and confirm or cancel in the app.
- **Turn on automatic saving for files.** Open Settings from the account menu, choose Library files, and turn on **Automatically save files**. This desktop preference applies across projects. The workbench automatically saves the focused editable file when focus leaves the workbench.

When the user asks you to do it, including a follow-up such as “Do it for me,” use `scholarseed-cli` with capability `workbench`. Discover only the relevant capability with `list_tools`, then call `invoke_tool` with the discovered name and input.

| Intent | Discovery input | Discovered tool and input |
|---|---|---|
| Open current-project literature | `{"capability":"literature"}` | `open_literature` with `{}` |
| Open Project Center overview | `{"capability":"project"}` | `open_project_center` with `{}` |
| Open the browser workspace | `{"capability":"browser"}` | Call `open_browser_workspace` when the built-in browser is enabled. |
| Show browser history | `{"capability":"browser"}` | Call `open_browser_history` to show the panel to the user. |
| Configure download confirmation | `{"capability":"browser"}` | Read `get_browser_download_preferences`. With browser settings closed, call `set_browser_download_confirmation` with the requested `enabled` value. Directory selection uses the native UI. |
| List archived projects | `{"capability":"project"}` | Call `list_archived_projects` for project IDs and names. Use `offset` for later pages. |
| Restore an archived project | `{"capability":"project"}` | On an explicit request, call `restore_archived_project` with the exact ID returned by `list_archived_projects`. |
| Restore archived projects in a batch | `{"capability":"project"}` | Call `restore_archived_projects` with 2–20 distinct IDs explicitly requested by the user. Check returned IDs and failures. |
| Prepare project creation | `{"capability":"project"}` | Call `prepare_project_creation` with `{}`, then let the user review and submit the normal form. |
| Open a known project | `{"capability":"project"}` | `open_project` with its exact `project_id`. |
| Open current-project files | `{"capability":"project"}` | Use `open_project_files` with `category` set to `materials`, `literature`, or `outputs`. |
| Open global literature | `{"capability":"literature"}` | `open_global_literature` with `{}` |
| Open Paper Discovery | `{"capability":"discovery"}` | `open_paper_discovery` with `{}` |
| Browse and open a hot-topic paper | `{"capability":"discovery"}` | On the Paper Discovery tab, use `list_hot_papers` with an optional zero-based `offset`. Pass an exact returned ID as `paper_id` to `open_hot_paper`. |
| Prepare paper-topic tracking | `{"capability":"discovery"}` | From Paper Discovery, call `prepare_paper_topic_tracking`. Let the user select a project and confirm creation in the UI. |
| Submit a paper search | `{"capability":"discovery"}` | For a project-bound workflow, open Paper Discovery with `{"preserve_project":true}` from the already selected project. Rediscover `search_papers`, and pass `query`. A completed receipt confirms the search tab opened; read the task results separately. |
| Read completed search results | `{"capability":"discovery"}` | Keep the search tab active and call `list_paper_search_results` with the returned `search_id` and optional zero-based `offset`. Use the exact result ID for later actions. |
| Save a completed discovery result to a project | `{"capability":"discovery"}` | With the search tab active, pass the exact `search_id`, `paper_id`, and requested `project_id` to `save_paper_search_result`. Keep the returned literature reference. |
| Filter the current literature list | `{"capability":"literature"}` | `filter_literature` with the requested `query` and optional `pdf` filter |
| Open literature details | `{"capability":"literature"}` | In the active list, call `open_literature_details` with its exact literature `ref_id`. |
| Find notes for a literature record | `{"capability":"literature"}` | In the active list, pass the exact literature `ref_id` to `list_literature_notes` to see note titles, IDs and source availability. |
| Prepare a new literature note | `{"capability":"literature"}` | Call `prepare_literature_note` with the exact literature reference. The user writes and saves through the normal note editor. |
| Update a literature note | `{"capability":"literature"}` | Use `update_literature_note` with the exact literature reference, note ID, and version from `list_literature_notes`, plus the requested title and text. Reread the note after a version conflict. |
| Browse literature collections | `{"capability":"literature"}` | Use `list_literature_collections` in the intended literature scope. Pass a returned `collection_id` to `open_literature_collection`. |
| Rename or move a literature collection | `{"capability":"literature"}` | Use `update_literature_collection` with an exact `collection_id` and the requested `name` or `parent_id` in the same scope. Pass an empty parent ID for the root. |
| Prepare an arXiv ID or DOI import | `{"capability":"literature"}` | In the intended literature list, call `prepare_literature_identifier_import`. The user enters the identifier and confirms the import in the UI. |
| Synchronize selected literature metadata | `{"capability":"literature"}` | Confirm the current selection and supply its exact comma-separated IDs as `literature_ids` to `synchronize_selected_literature_metadata`. A started receipt confirms dispatch; check the normal synchronization result separately. |
| Export selected literature as BibTeX | `{"capability":"literature"}` | Pass the exact current selection as comma-separated `literature_ids` to `export_selected_literature_bibtex`. The user chooses the destination in the native dialog. |
| Associate a paper with an explicit project | `{"capability":"literature"}` | In global Literature Center, pass the exact `ref_id` and requested `project_id` to `link_literature_to_project`. |
| Retrieve a project paper’s primary PDF | Literature Bridge `fulltext` | Use the exact literature ID and a fresh operation ID. Wait for the product’s download confirmation. After success, read back the primary attachment ID before opening it. |
| Open a paper at a specific page | `{"capability":"literature"}` | Run `literature/search` or `literature/list` first. Pass the returned `ref_id` and exact PDF `attachment_id`, plus `page`, to `open_literature_item`. |
| Jump within the active PDF | `{"capability":"pdf"}` | `go_to_pdf_page` with the one-based `page` |
| Locate an installed skill and check enablement | `{"capability":"skills"}` | Use `skill/list`, then pass the stable `name` to `locate_skill`. |
| Open Connectors | `{"capability":"skills"}` | Use `open_connector_center` to navigate to the Connectors tab. |
| List connector status | `{"capability":"skills"}` | In Connectors, call `list_connectors`. Use `installed_only` to filter and `offset` to page through results. |
| Enable or disable an installed Skill | `{"capability":"skills"}` | Pass the exact installed `name` and requested `enabled` boolean to `set_skill_enabled`. |
| Open a settings page | `{"capability":"settings"}` | Discover the allowed `page` values for `open_settings_page`; use `prompts` for AI Prompts. |
| Set follow-up handling | `{"capability":"settings"}` | Call `set_follow_up_mode` with the user-requested `queue` or `steer` mode. |
| Inspect session models | `{"capability":"settings"}` | Call `list_session_models` for the current choices and declared capabilities. Use `offset` for later pages. |
| Select a draft model | `{"capability":"settings"}` | For a new task, call `select_draft_model` with a model ID from the current menu. This also changes the desktop default. |
| Set notification sound | `{"capability":"settings"}` | Call `set_notification_sound` with the requested `enabled` value. System notification permission stays in OS settings. |
| Mark reminders as read | `{"capability":"settings"}` | On an explicit request to mark reminders read across all projects, call `get_reminder_status` and pass the returned epoch and revision to `mark_all_reminders_read`. A changed snapshot requires a new read. |
| Save a selection action prompt | `{"capability":"settings"}` | Call `set_selection_prompt` with the exact user-supplied `prompt` and requested `action`. The AI Prompts editor must be closed. |
| Use English in the interface | `{"capability":"settings"}` | `set_interface_language` with `{"mode":"en"}` |
| Change the interface theme | `{"capability":"settings"}` | Call `set_interface_theme` with `light`, `dark`, or `system`. |
| Turn on file auto-save | `{"capability":"settings"}` | `set_file_autosave` with `{"enabled":true}` |
| Set format on save | `{"capability":"settings"}` | Call `set_file_format_on_save` with the requested `enabled` value. The preference applies to supported file types. |
| Inspect file version policy | `{"capability":"settings"}` | Call `get_file_version_policy` to read the current version limits and scan status. |
| Configure file version limits | `{"capability":"settings"}` | Close the file settings form, then call `set_file_version_limits` with at least one requested limit. This configures future saves. |

When language switching returns `confirmation_required`, ask the user to review the existing unsaved-file dialog and act there. Report the change only after a completed receipt. Do not retry or approve an unsaved-file action on the user's behalf.

Use `scholarseed-cli workbench --help` to find operations and the selected operation's `--help` for its request.

If no project is active, ask the user to select one. If the project changes before the operation completes, tell the user and wait for a new request. Confirm a navigation or preference update after the tool returns `status: completed`. If the tool is unavailable, give the manual steps. If the write fails, explain the failed save even if the switch changed on screen. If the outcome is unconfirmed, report that uncertainty.
