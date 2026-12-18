import type { App, TFile } from "obsidian";
import { resolveLocalImage } from "./image-paths";
import { formatWikiImage } from "./markdown";
import { isEscaped, sourceSegments } from "./source";
import { parseSrcset, serializeSrcset } from "./srcset";
import { parseHtmlFragment } from "./html-fragment";
import { createDetachedEl, getActiveDocument } from "./dom-context";

const IMAGE = /^(avif|bmp|gif|jpe?g|png|svg|webp)$/i;

/** Build a portable copy without modifying the note or relying on a filesystem adapter. */
export function planExport(app: App, markdown: string, sourcePath: string) {
  const assets = new Map<string, { file: TFile; name: string }>();
  const missing = new Set<string>();
  const rewrite = (src: string): string => {
    if (!src || /^(?:https?:|data:|\/\/|#)/i.test(src)) return src;
    const resolved = resolveLocalImage(app, null, sourcePath, src);
    if (!resolved || !IMAGE.test(resolved.file.extension)) {
      missing.add(src.split("/").pop() || "image");
      return /^([a-z][a-z\d+.-]*:|\/)/i.test(src) ? "" : src;
    }
    const { file, fragment } = resolved;
    if (!assets.has(file.path)) {
      const name = String(assets.size + 1).padStart(3, "0") + "-" + file.name.replace(/[\\/:*?"<>|#%()[\]]/g, "_");
      assets.set(file.path, { file, name });
    }
    return "assets/" + encodeURIComponent(assets.get(file.path)!.name) + fragment;
  };
  const parts = sourceSegments(markdown);
  const references = new Set(parts.filter(p => p.kind === "image" && p.reference).map(p => p.reference!.trim().toLowerCase()));
  const output = parts.map(part => {
    if (part.kind === "image" && part.info) {
      const value = rewrite(part.info);
      if (value === part.info) return part.value;
      const title = part.title ? ' "' + part.title.replace(/"/g, "&quot;") + '"' : "";
      return "![" + part.body + "](" + value + title + ")";
    }
    if (part.kind === "html" && /^<(?:img|picture|table|source)\b/i.test(part.value) && /<(?:img|source)\b/i.test(part.value)) {
      const doc = getActiveDocument().implementation.createHTMLDocument("");
      const holder = createDetachedEl(doc, "div");
      holder.append(parseHtmlFragment(doc, part.value));
      for (const img of holder.querySelectorAll("img, source")) {
        const src = img.getAttribute("src");
        if (src) img.setAttribute("src", rewrite(src));
        const srcset = img.getAttribute("srcset");
        if (srcset) img.setAttribute("srcset", serializeSrcset(parseSrcset(srcset).map(c => ({ ...c, url: rewrite(c.url) })).filter(c => c.url)));
      }
      return holder.innerHTML;
    }
    if (part.kind !== "text") return part.value;
    const wiki = part.value.replace(/!\[\[([^\]|\n]+?\.(?:avif|bmp|gif|jpe?g|png|svg|webp))(#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/gi,
      (original: string, path: string, fragment: string, alias: string | undefined, offset: number) => {
        if (isEscaped(part.value, offset)) return original;
        const value = rewrite(path + (fragment || ""));
        return value.startsWith("assets/") ? formatWikiImage(path, alias, value) : original;
      });
    return wiki.replace(/^( {0,3}\[([^\]]+)\]:[ \t]*)(?:<([^>]+)>|(\S+))/gm,
      (all: string, prefix: string, ref: string, angle: string, plain: string) =>
        references.has(ref.trim().toLowerCase()) ? prefix + rewrite(angle || plain) : all);
  }).join("");
  return { output, assets: [...assets.values()], missing: [...missing] };
}

export async function exportMarkdown(app: App, sourcePath: string, title: string, plan: ReturnType<typeof planExport>) {
  const base = (title.replace(/[\\/:*?"<>|#^[\]]/g, "_").replace(/^\.+|[. ]+$/g, "").trim() || "Note").slice(0, 100);
  const folder = base + " - Target Copy";
  let path = folder;
  for (let number = 2; app.vault.getAbstractFileByPath(path) || path === sourcePath; number++) path = folder + " " + number;
  await app.vault.createFolder(path);
  if (plan.assets.length) await app.vault.createFolder(path + "/assets");
  for (const { file, name } of plan.assets) {
    await app.vault.createBinary(path + "/assets/" + name, await app.vault.readBinary(file));
  }
  return app.vault.create(path + "/" + base + ".md", plan.output);
}
