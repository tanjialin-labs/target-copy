import { Modal, type App } from "obsidian";
import { parseHtmlFragment } from "./core/html-fragment";
import { sourceSegments } from "./core/source";
import { t } from "./i18n";
import type { AdapterResult, TargetId, UiLanguage } from "./types";

export function hasOutput(result: AdapterResult, target: TargetId): boolean {
  if (target === "original-source") return result.text.length > 0;
  if (target !== "html-source" && result.text.trim()) return true;
  const html = target === "html-source" ? result.text : result.html;
  return !!html && (/<(?:img|hr|svg|table|input|math|audio|video)\b/i.test(html) ||
    !!html.replace(/<[^>]*>|&nbsp;|&#160;/gi, "").trim());
}

function imageCount(text: string): number {
  let count = 0;
  for (const part of sourceSegments(text)) {
    if (part.kind === "image") count++;
    if (part.kind === "html") count += part.value.match(/<img\b/gi)?.length ?? 0;
    if (part.kind === "text") count += part.value.match(/!\[\[[^\]\n|]+\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:\||\])/gi)?.length ?? 0;
  }
  return count;
}

// Only reproduce structure. Never insert a pasted document, its styles, links or remote media.
const allowed = new Set(["p", "br", "hr", "b", "i", "strong", "em", "s", "del", "u", "sup", "sub", "code", "pre",
  "mark", "blockquote", "ul", "ol", "li", "table", "tbody", "thead", "tr", "td", "th", "h1", "h2", "h3", "h4", "h5", "h6", "div"]);
function showStructure(parent: HTMLElement, html: string) {
  const doc = parent.ownerDocument.implementation.createHTMLDocument("");
  const append = (container: HTMLElement, node: Node) => {
    if (node.nodeType === 3) { container.appendText(node.textContent ?? ""); return; }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.localName;
    if (["script", "style", "template", "iframe", "object"].includes(tag)) return;
    if (tag === "img") {
      const source = element.getAttribute("src") ?? "";
      const alt = element.getAttribute("alt") || "🖼";
      if (/^data:image\/(?:png|gif|jpeg|webp|avif|bmp);base64,/i.test(source)) {
        container.createEl("img", { attr: { src: source, alt } });
      } else container.appendText("[" + alt + "]");
      return;
    }
    const child = allowed.has(tag) ? container.createEl(tag as keyof HTMLElementTagNameMap) : container;
    for (const item of node.childNodes) append(child, item);
  };
  for (const node of parseHtmlFragment(doc, html).childNodes) append(parent, node);
}

interface Preview {
  language: UiLanguage;
  scope: string;
  targetLabel: string;
  result: AdapterResult;
  exportCount?: number;
}

export function confirmOutput(app: App, info: Preview, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const { language, scope, result, targetLabel, exportCount } = info;
    const exporting = exportCount !== undefined;
    const modal = new Modal(app);
    const close = () => modal.close();
    const root = modal.contentEl;
    modal.setTitle(exporting ? t(language, "exportFile") : t(language, "preview") + " · " + targetLabel);
    root.addClass("target-copy-preview");
    root.createDiv({ text: scope });
    const { text, html } = result;
    root.createDiv({ text: t(language, "previewStats", {
      chars: text.length, size: (new Blob([text, html ?? ""]).size / 1024).toFixed(1),
      count: result.images?.total ?? imageCount(text),
    }) });
    if (result.removed) root.createDiv({ text: t(language, "removed", result.removed) });
    if (exporting) root.createEl("p", { text: t(language, "exportHint", { count: exportCount }) });
    const warnings = new Set(result.warnings);
    if (/\[\[|obsidian:\/\/|(?:\]\(|href=["'])(?![a-z]+:|#)[^)"'\n]+\.md\b/i.test(text + (html ?? ""))) {
      warnings.add(t(language, "vaultLinks"));
    }
    for (const warning of warnings) root.createDiv({ cls: "target-copy-notice__warning", text: warning });
    if (html) {
      const formatted = root.createEl("details", { attr: { open: "" } });
      formatted.createEl("summary", { text: t(language, "previewRich") });
      showStructure(formatted.createDiv({ cls: "target-copy-preview__body" }), html);
    }
    const plain = root.createEl("details");
    plain.open = !html;
    plain.createEl("summary", { text: t(language, "previewText") });
    plain.createEl("pre", { cls: "target-copy-preview__body", text });
    const actions = root.createDiv({ cls: "modal-button-container" });
    actions.createEl("button", { text: t(language, "cancelCopy") }).addEventListener("click", close);
    const confirm = actions.createEl("button", { text: t(language, exporting ? "exportFile" : "copyNow"), cls: "mod-cta" });
    confirm.addEventListener("click", () => { resolve(true); close(); });
    modal.onClose = () => { signal.removeEventListener("abort", close); resolve(false); root.empty(); };
    signal.throwIfAborted();
    signal.addEventListener("abort", close, { once: true });
    modal.open();
  });
}
