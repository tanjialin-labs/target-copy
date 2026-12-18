import { MarkdownView, type App, type Editor } from "obsidian";
import { captureCopyInput, type CopySnapshot } from "./input";
import { collectReferenceDefinitions } from "./references";
import { getReadingViewSelection } from "./selection";
import { sourceSegments } from "./source";

export type BlockKind = "sectionOnly" | "sectionTree" | "codeBlock" | "tableBlock";

export function blockAt(source: string, line: number, kind: BlockKind): string | null {
  const lines = source.split("\n");
  if (line < 0 || line >= lines.length) return null;
  const offset = lines.slice(0, line).reduce((sum, value) => sum + value.length + 1, 0);
  let pos = 0;
  const masked: string[] = [];
  for (const part of sourceSegments(source)) {
    if (kind === "codeBlock" && (part.kind === "fence" || part.block) &&
      offset >= pos && offset < pos + part.value.length) return part.value.trimEnd();
    pos += part.value.length;
    masked.push(part.kind === "text" ? part.value : part.value.replace(/[^\n]/g, "x"));
  }
  if (kind === "codeBlock") return null;
  const visible = masked.join("").split("\n");
  if (kind === "tableBlock") {
    const row = (i: number) => /(?<!\\)\|/.test(visible[i] ?? "");
    const delimiter = (i: number) => /^ *\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(visible[i] ?? "") && row(i);
    if (!row(line)) return null;
    let start = line, end = line;
    while (start && row(start - 1) && !delimiter(start + 1)) start--;
    if (!delimiter(start + 1)) return null;
    while (row(end + 1)) end++;
    return lines.slice(start, end + 1).join("\n");
  }
  const heading = (i: number) => visible[i]?.match(/^ {0,3}(#{1,6})(?:[ \t]|$)/)?.[1]?.length ?? 0;
  let start = line;
  while (start >= 0 && !heading(start)) start--;
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && (!heading(end) || (kind === "sectionTree" && heading(end) > heading(start)))) end++;
  return lines.slice(start, end).join("\n").trimEnd();
}

export function blockSnapshot(editor: Editor, sourcePath: string, title: string, kind: BlockKind): CopySnapshot | null {
  const source = editor.getValue();
  const markdown = blockAt(source, editor.getCursor().line, kind);
  if (!markdown) return null;
  return { title, sourcePath, isSelection: true, selectionLength: markdown.length, sourceFormat: "markdown", readMarkdown: () => markdown,
    readDefinitions: () => collectReferenceDefinitions(source, markdown) };
}

/** A palette search moves DOM selection into the search field before a command runs. */
export class ReadingScope {
  private saved: { view: MarkdownView; snapshot: CopySnapshot; prompt: Element } | undefined;
  private observer?: MutationObserver;
  private pending: { view: MarkdownView; path: string; ranges: Range[] } | undefined;
  track(doc: Document): void {
    if (doc.activeElement?.closest(".prompt")) return;
    this.pending = undefined;
    const selection = doc.getSelection();
    if (!selection || selection.isCollapsed) return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.file || view.containerEl.ownerDocument !== doc || view.getMode() !== "preview") return;
    const ranges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange());
    if (ranges.some(range => range.intersectsNode(view.containerEl))) {
      this.pending = { view, path: view.file.path, ranges };
    }
  }


  constructor(private readonly app: App) {}

  remember(doc: Document): void {
    const prompt = doc.activeElement?.closest(".prompt");
    if (!prompt || prompt.classList.contains("target-copy-picker")) return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || view.containerEl.ownerDocument !== doc || view.getMode() !== "preview") return;
    if (this.saved?.prompt === prompt) return;
    const pending = this.pending;
    this.clear();
    let snapshot = captureCopyInput(this.app);
    if (!snapshot?.isSelection && pending?.view === view && view.file?.path === pending.path) {
      const renderedHtml = getReadingViewSelection(view.containerEl, pending.ranges) ?? "";
      snapshot = { title: view.file.basename, sourcePath: pending.path, sourceFormat: "markdown",
        isSelection: true, renderedHtml, readMarkdown: () => "",
        selectionLength: pending.ranges.reduce((sum, range) => sum + range.toString().length, 0) };
    }
    if (!snapshot?.isSelection) return;
    this.saved = { view, snapshot, prompt };
    const Observer = doc.defaultView?.MutationObserver;
    if (!Observer) return;
    this.observer = new Observer(() => {
      if (!prompt.isConnected) {
        this.observer?.disconnect();
        doc.defaultView?.setTimeout(() => { if (this.saved?.prompt === prompt) this.clear(); }, 250);
      }
    });
    this.observer.observe(doc.body, { childList: true, subtree: true });
  }

  take(): CopySnapshot | null {
    const saved = this.saved;
    this.clear();
    if (saved) {
      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (view !== saved.view || view?.file?.path !== saved.snapshot.sourcePath || view.getMode() !== "preview") return null;
      return saved.snapshot;
    }
    return captureCopyInput(this.app);
  }

  clear(): void {
    this.pending = undefined;
    this.observer?.disconnect();
    this.saved = undefined;
  }
}
