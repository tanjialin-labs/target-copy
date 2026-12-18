# Changelog

## 1.1.0 - 2026-12-18

### English

**Preview a copy, share a section or export a note with its images.** Existing settings carry over under **Custom**. The minimum desktop version remains Obsidian 1.13.7.

- Choose **Share externally** to remove note properties and Obsidian comments, show internal link labels and expand embedded notes. **Keep source markup** retains properties, comments, wikilinks and note references. Set a preset globally or per destination. Use **Original source** for an exact copy.
- Check the selection, file, output size, removed content, image counts and warnings before copying. The picker adds quick access to the default and last destinations, search aliases, and labels for apps and formats.
- Copy the current section with or without subsections, a code block or a table from the editor. Configure hotkeys directly from settings.
- Confirm **Export Markdown with images** to create a new folder in the current vault. The Markdown file uses relative links to local image copies. Remote images remain linked. Existing files and clipboard contents stay untouched.
- Track progress for embedded notes and images. Independent work runs in small batches. Optionally compress oversized local raster images to WebP. Images that still exceed the limits use placeholders. Last copy details lists image issues separately.
- Fixed Reading view selections turning into whole-note copies after a command search. Empty filtered results leave the clipboard intact. Cancellation ends when writing begins.
- Fixed empty YAML blocks removing body text, properties in nested notes and comments in footnotes surviving removal, duplicate titles, URL padding being treated as highlighting, and untitled callouts consuming the following line.
- Fixed cross-folder image paths and dimensions. Reading view copies no longer expose desktop image URLs when embedding is disabled or an image is over budget.
- Updated the development dependency lockfile without adding runtime packages.

### 中文

**支持复制前预览、按章节复制和带图导出。** 升级后沿用原有设置，归入「自定义」预设。最低版本仍为 Obsidian 桌面端 1.13.7。

- 新增「对外分享」「保留原文」「自定义」三种预设，可全局使用，也可按目标单独配置。对外分享会移除笔记属性和 Obsidian 注释、仅显示双链名称并展开内嵌笔记。保留原文会保留属性、注释、双链和笔记引用。逐字复制请用「原始源码」。
- 复制前可预览文件、选区、输出大小、移除内容的数量、图片统计和兼容性提醒。选择窗口新增默认和上次目标快捷入口、搜索别名，以及应用和格式标识。
- 编辑器可单独复制当前章节，选择是否包含子章节，也可直接复制当前代码块或表格。设置页新增快捷键入口。
- 确认「导出 Markdown 和图片」后，在当前仓库新建文件夹，将本地图片复制到其中并改用相对路径。远程图片保留链接，已有文件和剪贴板保持不变。
- 笔记展开和图片处理支持分批并行与进度提示。超限的本地位图可选择压缩为 WebP，仍超限时使用占位文字。「上次复制详情」会单独列出图片问题。
- 修复阅读视图选区在命令面板搜索后变成全文的问题。过滤后没有内容时保留剪贴板，开始写入后停止提供取消操作。
- 修复空 YAML 误删正文、嵌套笔记属性与脚注注释未按设置移除、标题重复、网址末尾等号被识别为高亮，以及无标题提示框吞掉下一行的问题。
- 修复跨目录图片路径和尺寸处理。阅读视图选中的图片关闭内嵌或超过限制时，复制结果不再带出本机图片地址。
- 更新开发工具依赖锁文件，未新增运行时依赖。

## 1.0.4 - 2026-11-20

### English

- Portable Markdown applies comment removal, internal-link conversion, and highlighting inside nested lists while preserving actual code blocks.
- Local images with URL-encoded filenames embed correctly. Reading view image selections retain usable Markdown references; unavailable references show a notice and a placeholder instead of a machine path.
- Included note titles retain literal filename characters. Links copied from HTML or Reading view to Markdown retain their title text.
- Rapid destination reordering retains every move. Settings saves run in order, report failures, and preserve input focus.
- Destinations show when they have individual preferences and offer a one-click reset to general settings.
- Advanced limits validate input immediately, show save status, and remember the last custom value when switching to unlimited and back.
- Last copy details include the source file, actual clipboard format, copy time, and retained/embedded image counts. Direct source copies retain image references without counting them.

### 中文

- Portable Markdown 会正确处理嵌套列表中的注释移除、内部链接和高亮，同时保留真正的代码块。
- 含 URL 编码文件名的本地图片可正确内嵌；阅读视图中的图片选区可保留为 Markdown 引用。无法恢复的引用会提供提示和占位文字，不再输出本机路径。
- 包含笔记标题时保留文件名的字面字符；HTML 或阅读视图转 Markdown 时保留链接的标题说明。
- 连续调整目标顺序时保留每次移动。设置按顺序保存，失败时明确提示，并保留输入焦点。
- 目标旁显示独立设置标记，并可一键恢复继承全局设置。
- 高级限制即时校验输入、显示保存状态；切换“不限”和“自定义”时记住上次设置的数值。
- “上次复制详情”显示源文件、实际剪贴板格式、耗时，以及图片引用保留数和内嵌数。直接复制源码时保留图片引用，不统计数量。

## 1.0.3 - 2026-11-17

- Plain-text copies, including the text supplied with rich copies, keep nested lists and the paragraphs that follow them in their original order.
- When copying a Reading view selection or an HTML file as Portable Markdown, literal heading, list, and divider markers remain visible as text. Actual headings, lists, and dividers keep their formatting.
- Responsive images retain complete image addresses when their paths or query parameters contain commas. Per-image and total image limits still apply.
- When you disable your default Quick Copy destination, Quick Copy switches to the first enabled destination in your menu order. Reordering destinations keeps your current default if it is still enabled.

## 1.0.2 - 2026-11-12

- Set the Quick Copy destination at the top of Settings → Target Copy. Use **Adjust order** to rearrange destinations, or open a destination’s gear to change its preferences. Inherited options now show the value they use.
- In Reading view, selecting only whitespace now leaves the clipboard untouched. The picker marks a destination as last used after the first successful copy.
- Opening the context menu no longer reads an inactive note or scans the current note for reference definitions. That work happens when you choose a destination that needs it.
- Image limits now cover embedded responsive image variants in rich text and HTML source. In **Advanced settings**, choose unlimited or set a cap for images and embedded notes.

## 1.0.1 - 2026-11-08

- Improved compatibility across Obsidian windows and desktop clipboard handoff.

## 1.0.0 - 2026-11-04

- Added destination-aware copying for Google Docs, Microsoft Word and WPS,
  Notion, Slack, email, WeChat Official Accounts, portable Markdown, and plain
  text.
- Added selection, whole-note, editor-menu, file-menu, picker, Quick Copy,
  repeat-target, and destination-specific command workflows.
- Added optional Original source and HTML source destinations, a context-menu submenu,
  configurable destination order, and per-destination preferences.
- Added local note embed expansion, Cancel copy, and Last copy details.
- Added rich HTML and plain-text clipboard representations tailored to each
  destination.
- Preserved YAML, Obsidian comments, wikilinks, formulas, fenced code, SVG,
  Canvas markup, external links, full table cells, and editable diagram source.
- Embedded referenced Vault images as original-byte data URLs, with optional
  user-configured image limits.
- Added destination visibility controls and interfaces in English, Simplified
  Chinese, Traditional Chinese, Japanese, and German.
- Added local processing, source-preserving conversion, inert executable source,
  and serialized clipboard writes.
- Published the complete plugin source, tests, public documentation, and CI
  configuration under the MIT License.
