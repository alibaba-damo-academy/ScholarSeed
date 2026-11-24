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
| 打开全局文献 | `{"capability":"literature"}` | `open_global_literature`，输入 `{}` |
| 筛选文献 | `{"capability":"literature"}` | `filter_literature`，传入搜索词 `query` 和可选的附件筛选项 `pdf` |
| 打开指定文献并跳页 | `{"capability":"literature"}` | 先用 `literature/search` 或 `literature/list`，再把原结果的 `ref_id`、PDF 的 `attachment_id` 和 `page` 传给 `open_literature_item` |
| 在当前 PDF 跳页 | `{"capability":"pdf"}` | `go_to_pdf_page`，`page` 从 1 开始 |
| 定位已安装技能并查看启用状态 | `{"capability":"skills"}` | 先用 `skill/list` 查询，再把技能的稳定标识 `name` 传给 `locate_skill` |
| 打开 AI 提示词设置 | `{"capability":"settings"}` | `open_settings_page`，输入 `{"page":"prompts"}` |
| 将界面切换为英文 | `{"capability":"settings"}` | `set_interface_language`，输入 `{"mode":"en"}` |
| 开启文件自动保存 | `{"capability":"settings"}` | `set_file_autosave`，输入 `{"enabled":true}` |

切换语言返回 `confirmation_required` 时，提示用户检查未保存文件并在软件内确认或取消。仅在回执确认已完成后报告成功。不要重试，也不要替用户确认保存。

用 `scholarseed-cli workbench --help` 查看操作，用目标操作的 `--help` 查看请求格式。

若没有活动项目，提示用户先选择项目。若操作完成前项目已变化，告知用户并等待新请求。收到 `status: completed` 后，再确认页面跳转或偏好更新。工具不可用时，给出手动步骤。即使界面开关已变化，写入失败时也要说明保存失败。结果未确认时，向用户说明不确定性。
