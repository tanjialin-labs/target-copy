# Architecture

Target Copy runs its complete conversion pipeline locally inside Obsidian.

## Conversion flow

~~~text
editor, reading selection, or note
  -> CopyInput
  -> source-preservation transforms
  -> inert Obsidian Markdown rendering
  -> DOM safety and semantic normalization
  -> destination adapter
  -> text/html and text/plain clipboard representations
~~~

## Modules

### Plugin interface

- **src/main.ts**: lifecycle, commands, menus, picker, notices, and copy queue.
- **src/settings.ts**: destination order, per-target preferences, language, source, image, and notice settings.
- **src/i18n.ts**: English, Simplified Chinese, Traditional Chinese, Japanese,
  and German strings.
- **src/types.ts**: target definitions, settings, inputs, and adapter results.

### Core pipeline

- **src/core/input.ts**: reads the active selection or note as conversion input.
- **src/core/references.ts**: collects reference-link and footnote definitions used by editor selections and note fragments.
- **src/core/source.ts**: shared lexical boundaries for code, HTML, math, and comments, with list and quote container indentation.
- **src/core/markdown.ts**: opt-in cleanup and hidden-source preservation.
- **src/core/diagrams.ts**: shields every fenced block from postprocessor execution.
- **src/core/math.ts**: retains editable LaTeX when source is available.
- **src/core/render.ts**: performs bounded rendering in an inert document with cancellation and timeout status.
- **src/core/render-note.ts**: resolves local transclusions with per-copy caching, cycle detection, and optional expansion limits.
- **src/core/dom.ts**: keeps safe source structure and makes executable content inert.
- **src/core/assets.ts**: embeds original bytes by default, with opt-in WebP conversion for oversized raster images.
- **src/core/image-paths.ts**: shared Vault image resolution, URL decoding, and portable references for source and rendered input.
- **src/core/visuals.ts**: preserves SVG and Canvas markup.
- **src/core/converter.ts**: orchestrates the pipeline.
- **src/core/clipboard.ts**: writes rich and plain clipboard representations.
- **src/core/latest-task.ts**: serializes writes so the newest request wins.

### Destination adapters

- **src/adapters/rich-html.ts**: Google Docs, Word/WPS, Notion, email, Slack,
  and WeChat HTML profiles.
- **src/adapters/markdown.ts**: semantic Markdown with HTML preservation for complex structures.
- **src/adapters/text.ts**: readable text and aligned text tables.
- **src/adapters/index.ts**: selects the adapter and adds compatibility warnings.

- **src/core/scope.ts** holds a Reading view selection while a command search owns focus and finds the current editor section, table or code block.
- **src/preview.ts** displays the prepared text, limited HTML structure, counts and warnings. Confirmation reuses the prepared result.
- **src/core/export.ts** plans relative asset paths and creates a new folder in the vault only after confirmation.

## Local data flow

The selected note or selection enters the conversion pipeline, referenced Vault
images are resolved when embedding is enabled, and the result is written to the
system clipboard. Source notes remain unchanged. A separate export action creates a
new Markdown file and copies referenced local images under an assets directory.
It uses vault APIs, leaves remote references in place and never writes to the clipboard.
Copy cancellation ends before the clipboard write. Saving the last destination
does not delay feedback or keep cancellation available.

These properties are checked by tests, static scans, and the official Obsidian
ESLint configuration.

## Source-preservation model

Destination wrappers and styles may change because applications accept different
clipboard formats. User-authored content and editable source are preserved by
default. Optional removal or conversion settings represent explicit user choices.

Executable HTML and plugin code blocks remain visible, inert source throughout
conversion. Original source bypasses transformations. HTML source writes markup as text.
Up to three image reads can run together unless a total budget requires sequential
allocation. The default retains original bytes. Opt-in WebP compression only affects
oversized local PNG, JPEG, BMP or WebP images in the clipboard payload.
Source ranges are captured before the picker opens. A new copy cancels the
previous conversion, and renderer components are disposed on completion,
cancellation, failure, and timeout.

The selected preset is applied after destination overrides. Nested notes use the
same property and comment filters as the parent. Independent first-level note
embeds run in groups of up to four when there is no shared count limit.
Embedded-note source reads and base renders are cached for one conversion. The
render cache holds up to 16 entries, each with at most 131,072 source characters and
131,072 HTML characters. Expansion limits are user-configurable; zero means
unlimited. Rendering yields periodically so cancellation can be handled while
expanding cached notes. Circular references preserve their source and produce a
compatibility notice.

Destination preferences inherit general settings unless explicitly overridden.
Settings snapshots are saved in order. Custom limit values are retained separately
when a limit is disabled, and settings renders preserve the focused control.
The copy-details view retains destination, scope, source file, actual clipboard
format, duration, image counts, and compatibility notices for the latest successful
copy in memory. Direct source paths do not count images. Its lifetime follows the
plugin instance.

## Dependencies and paths

Repository imports, documentation links, test fixtures, and build inputs use
repository-relative paths. Runtime Vault files are resolved dynamically through
the Obsidian API.

The production bundle keeps Obsidian and Electron host APIs external. Clipboard
writing uses the browser API and the available desktop host bridge.
See [DEPENDENCIES.md](DEPENDENCIES.md) for the dependency and license boundary.
