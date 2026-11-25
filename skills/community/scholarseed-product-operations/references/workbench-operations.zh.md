# 工作台操作

[English](workbench-operations.md) · **简体中文**

用户询问用法时，说明步骤，保持工作台现状：

- **打开当前项目的文献。** 选择项目，打开该项目的文件页，再选择文献分类。工作台较窄时，在分类菜单中选择文献。
- **打开全局文献中心。** 在主活动栏选择「文献」。可按题名、作者、标识符或 PDF 附件状态筛选。
- **使用技能中心。** 从活动栏打开扩展中心，进入「技能」并按名称搜索。卡片显示技能是否启用。
- **打开系统设置。** 从账户菜单进入「设置」，选择「通用」「AI 提示词」或「资料库文件」。通过账户菜单的语言控件选择中文、英文或跟随系统。若提示有未保存的文件，先检查文件，再在软件内确认或取消。
- **开启文件自动保存。** 从账户菜单打开设置，进入「资料库文件」，开启「文件自动保存」。此桌面偏好适用于各项目。焦点离开工作台时，工作台会自动保存当前聚焦的可编辑文件。

用户请求代操作时，包括追问「帮我打开」，使用 `scholarseed-cli` 的 `workbench` 能力。先按请求的功能分类调用 `list_tools`，再根据返回的工具名和输入格式调用 `invoke_tool`。

| 用户意图 | 发现参数 | 工具及输入 |
|---|---|---|
| 打开当前项目文献 | `{"capability":"literature"}` | `open_literature`，输入 `{}` |
| 打开项目中心概览 | `{"capability":"project"}` | `open_project_center`，输入 `{}` |
| 打开内置浏览器 | `{"capability":"browser"}` | 浏览器启用时，调用 `open_browser_workspace`。 |
| 打开浏览器历史 | `{"capability":"browser"}` | 调用 `open_browser_history`，在界面中显示历史记录。 |
| 设置下载确认 | `{"capability":"browser"}` | 用 `get_browser_download_preferences` 读取偏好，关闭浏览器设置后调用 `set_browser_download_confirmation` 并传入所需的 `enabled`。目录选择使用原生界面。 |
| 查看归档项目 | `{"capability":"project"}` | 调用 `list_archived_projects` 获取项目 ID 与名称，可使用 `offset` 分页。 |
| 恢复归档项目 | `{"capability":"project"}` | 用户明确要求恢复时，将 `list_archived_projects` 返回的准确 ID 传给 `restore_archived_project`。 |
| 批量恢复归档项目 | `{"capability":"project"}` | 调用 `restore_archived_projects`，传入用户明确指定的 2–20 个不同项目 ID，并检查回执中的恢复和失败项。 |
| 打开新建项目表单 | `{"capability":"project"}` | 调用 `prepare_project_creation`，输入 `{}`，由用户在正常表单中核对并提交。 |
| 打开指定项目 | `{"capability":"project"}` | 向 `open_project` 传入准确的 `project_id`。 |
| 打开当前项目的文件 | `{"capability":"project"}` | 调用 `open_project_files`，`category` 为 `materials`、`literature` 或 `outputs`。 |
| 打开全局文献 | `{"capability":"literature"}` | `open_global_literature`，输入 `{}` |
| 打开论文发现 | `{"capability":"discovery"}` | `open_paper_discovery`，输入 `{}` |
| 浏览并打开热门论文 | `{"capability":"discovery"}` | 在论文发现标签页调用 `list_hot_papers`，可选从 0 开始的 `offset`，再向 `open_hot_paper` 传入返回的准确 `paper_id`。 |
| 准备论文主题追踪 | `{"capability":"discovery"}` | 在论文发现调用 `prepare_paper_topic_tracking`，由用户在界面选择项目并确认创建。 |
| 提交论文搜索 | `{"capability":"discovery"}` | 在项目内连贯执行时，先在已选项目调用 `open_paper_discovery` 并传入 `{"preserve_project":true}`。重新发现 `search_papers`，传入 `query`。完成回执确认搜索页已打开，检索结果另行读取。 |
| 读取已完成检索结果 | `{"capability":"discovery"}` | 保持检索标签页处于激活状态，用返回的 `search_id` 调用 `list_paper_search_results`，可选从 0 开始的 `offset`。后续操作使用返回的准确论文 ID。 |
| 保存论文发现结果到项目 | `{"capability":"discovery"}` | 在当前检索标签页向 `save_paper_search_result` 传入准确的 `search_id`、`paper_id` 和指定的 `project_id`，保留返回的文献引用。 |
| 筛选文献 | `{"capability":"literature"}` | `filter_literature`，传入搜索词 `query` 和可选的附件筛选项 `pdf` |
| 打开文献详情 | `{"capability":"literature"}` | 在当前列表中，向 `open_literature_details` 传入准确的文献 `ref_id`。 |
| 查找文献笔记 | `{"capability":"literature"}` | 在当前列表向 `list_literature_notes` 传入准确文献 `ref_id`，查看笔记标题、ID 和来源可用性。 |
| 准备新建文献笔记 | `{"capability":"literature"}` | 向 `prepare_literature_note` 传入准确文献引用，由用户在正常编辑器中录入并保存。 |
| 更新文献笔记 | `{"capability":"literature"}` | 向 `update_literature_note` 传入准确文献引用、笔记 ID、`list_literature_notes` 返回的版本，以及指定标题和正文。发生版本冲突后先重读。 |
| 浏览文献分类 | `{"capability":"literature"}` | 在目标文献范围调用 `list_literature_collections`，再向 `open_literature_collection` 传入返回的准确 `collection_id`。 |
| 重命名或移动文献分类 | `{"capability":"literature"}` | 在同一范围调用 `update_literature_collection`，传入准确的 `collection_id` 和指定的 `name` 或 `parent_id`。移动到根时传空父 ID。 |
| 准备按 arXiv ID 或 DOI 导入 | `{"capability":"literature"}` | 在目标文献列表调用 `prepare_literature_identifier_import`，由用户在界面输入标识符并确认导入。 |
| 同步选中文献的元数据 | `{"capability":"literature"}` | 确认当前选择，将准确的逗号分隔文献 ID 作为 `literature_ids` 传给 `synchronize_selected_literature_metadata`。启动回执只确认任务已开始，结果在同步界面查看。 |
| 将选中文献导出为 BibTeX | `{"capability":"literature"}` | 将当前选择的准确 ID 以逗号分隔，传给 `export_selected_literature_bibtex`。由用户在原生对话框选择保存位置。 |
| 将文献关联到指定项目 | `{"capability":"literature"}` | 在全局文献中心向 `link_literature_to_project` 传入准确的 `ref_id` 和用户指定的 `project_id`。 |
| 获取项目文献的主 PDF | Literature Bridge `fulltext` | 提供准确的文献 ID 和新的操作 ID，等待产品下载确认。完成后读回主附件 ID 再打开。 |
| 打开指定文献并跳页 | `{"capability":"literature"}` | 先用 `literature/search` 或 `literature/list`，再把原结果的 `ref_id`、PDF 的 `attachment_id` 和 `page` 传给 `open_literature_item` |
| 在当前 PDF 跳页 | `{"capability":"pdf"}` | `go_to_pdf_page`，`page` 从 1 开始 |
| 定位已安装技能并查看启用状态 | `{"capability":"skills"}` | 先用 `skill/list` 查询，再把技能的稳定标识 `name` 传给 `locate_skill` |
| 打开连接器 | `{"capability":"skills"}` | 调用 `open_connector_center` 进入扩展的连接器页。 |
| 查看连接器状态 | `{"capability":"skills"}` | 在连接器页调用 `list_connectors`，可通过 `installed_only` 筛选已添加项，用 `offset` 分页。 |
| 启用或停用已安装技能 | `{"capability":"skills"}` | 向 `set_skill_enabled` 传入准确的已安装技能 `name` 和用户要求的 `enabled`。 |
| 打开设置页 | `{"capability":"settings"}` | 发现 `open_settings_page` 支持的 `page`，例如 AI 提示词使用 `prompts`。 |
| 设置跟进处理方式 | `{"capability":"settings"}` | 调用 `set_follow_up_mode`，传入用户要求的 `queue` 或 `steer`。 |
| 查看会话模型 | `{"capability":"settings"}` | 调用 `list_session_models` 查看当前可选项与已声明能力。使用 `offset` 分页。 |
| 选择新任务模型 | `{"capability":"settings"}` | 新任务调用 `select_draft_model` 并传入当前菜单的模型 ID。该操作也会更新桌面默认模型。 |
| 设置通知声音 | `{"capability":"settings"}` | 调用 `set_notification_sound` 并传入所需的 `enabled` 值。桌面通知权限由系统设置管理。 |
| 标记提醒已读 | `{"capability":"settings"}` | 用户明确要求将所有项目的提醒标为已读时，先调用 `get_reminder_status`，再把返回的 epoch 和 revision 传给 `mark_all_reminders_read`。快照变化时重新读取。 |
| 保存选区动作提示词 | `{"capability":"settings"}` | 向 `set_selection_prompt` 传入用户提供的准确 `prompt` 和 `action`，调用前关闭 AI 提示词编辑器。 |
| 将界面切换为英文 | `{"capability":"settings"}` | `set_interface_language`，输入 `{"mode":"en"}` |
| 切换界面主题 | `{"capability":"settings"}` | 调用 `set_interface_theme`，传入 `light`、`dark` 或 `system`。 |
| 开启文件自动保存 | `{"capability":"settings"}` | `set_file_autosave`，输入 `{"enabled":true}` |
| 设置保存时自动格式化 | `{"capability":"settings"}` | 调用 `set_file_format_on_save` 并传入所需的 `enabled` 值。该设置适用于支持的文件类型。 |
| 查看文件版本策略 | `{"capability":"settings"}` | 调用 `get_file_version_policy` 查看当前版本限制和扫描状态。 |
| 设置文件版本限制 | `{"capability":"settings"}` | 先关闭资料库文件设置表单，再调用 `set_file_version_limits`，传入至少一个需要调整的限制。配置影响之后的保存。 |

切换语言返回 `confirmation_required` 时，提示用户检查未保存文件并在软件内确认或取消。仅在回执确认已完成后报告成功。不要重试，也不要替用户确认保存。

用 `scholarseed-cli workbench --help` 查看操作，用目标操作的 `--help` 查看请求格式。

若没有活动项目，提示用户先选择项目。若操作完成前项目已变化，告知用户并等待新请求。收到 `status: completed` 后，再确认页面跳转或偏好更新。工具不可用时，给出手动步骤。即使界面开关已变化，写入失败时也要说明保存失败。结果未确认时，向用户说明不确定性。
