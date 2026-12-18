import type { App } from "obsidian";

import { t } from "../i18n";
import type { UiLanguage } from "../types";
import { blobToDataUrl, dataUrlByteLength } from "./data-url";
import { getElementSourcePath } from "./source-context";
import { parseSrcset, serializeSrcset } from "./srcset";
import { abortable } from "./cancellation";
import { createDetachedEl } from "./dom-context";
import { resolveLocalImage } from "./image-paths";

const MIME_TYPES: Record<string, string> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

export async function inlineLocalImages(
  app: App,
  root: HTMLElement,
  sourcePath: string,
  maxSizeMb: number,
  maxTotalSizeMb: number,
  language: UiLanguage = "en",
  signal?: AbortSignal,
  compress = false,
  progress?: (done: number, total: number) => void,
): Promise<string[]> {
  const warnings: string[] = [];
  const images = [...root.querySelectorAll<HTMLImageElement>("img")];
  const responsive: Array<{ element: Element; candidates: ReturnType<typeof parseSrcset> }> = [];
  const owners = new Map<HTMLImageElement, Element>();
  const commit = new Map<HTMLImageElement, (url: string) => void>();
  for (const element of root.querySelectorAll("img[srcset], picture > source[srcset]")) {
    const candidates = parseSrcset(element.getAttribute("srcset") || "");
    responsive.push({ element, candidates });
    for (const candidate of candidates) {
      const image = createDetachedEl(root.ownerDocument, "img");
      image.setAttribute("src", candidate.url);
      owners.set(image, element);
      commit.set(image, (url) => { candidate.url = url; });
      images.push(image);
    }
  }
  let embeddedBytes = 0;
  const encoded = new Map<string, Promise<string>>();

  const rejected = new Set<HTMLImageElement>();
  let done = 0;
  const processImage = async (image: HTMLImageElement, warnings: string[]) => {
    signal?.throwIfAborted();
    const src = image.getAttribute("src") || "";
    if (!src || /^(?:data:|https?:|blob:)/i.test(src)) return;

    const contextualSourcePath = getElementSourcePath(app, owners.get(image) || image, sourcePath);
    const resolved = resolveLocalImage(app, image, contextualSourcePath);
    const reject = () => {
      const update = commit.get(image);
      if (update) update("");
      else { image.removeAttribute("src"); rejected.add(image); }
    };
    if (!resolved) {
      reject();
      warnings.push(t(language, "imageResolveWarning", { name: image.alt || (/^(app|file|blob):/i.test(src) ? t(language, "diagramLabel") : src) }));
      return;
    }
    const { file, fragment } = resolved;

    const maxBytes = maxSizeMb === 0
      ? Number.POSITIVE_INFINITY
      : maxSizeMb * 1024 * 1024;
    const canShrink = compress && /^(png|jpe?g|bmp|webp)$/i.test(file.extension);
    if (!canShrink && file.stat.size > maxBytes) {
      reject();
      warnings.push(t(language, "imageTooLargeWarning", {
        name: file.name,
        size: maxSizeMb,
      }));
      return;
    }

    const maxTotalBytes = maxTotalSizeMb === 0
      ? Number.POSITIVE_INFINITY
      : maxTotalSizeMb * 1024 * 1024;
    if ((!canShrink || embeddedBytes >= maxTotalBytes) && embeddedBytes + file.stat.size > maxTotalBytes) {
      reject();
      warnings.push(t(language, "imageTotalWarning", {
        name: file.name,
        size: maxTotalSizeMb,
      }));
      return;
    }

    const mimeType = MIME_TYPES[file.extension.toLowerCase()];
    if (!mimeType) {
      reject();
      warnings.push(t(language, "imageTypeWarning", { name: file.name }));
      return;
    }

    try {
      const allowance = Math.floor(Math.min(maxBytes, maxTotalBytes - embeddedBytes));
      const resize = file.stat.size > allowance;
      const key = resize ? file.path + "\0" + allowance : file.path;
      let pending = encoded.get(key);
      if (!pending) {
        pending = app.vault.readBinary(file).then((bytes) => {
          signal?.throwIfAborted();
          const blob = new Blob([bytes], { type: mimeType });
          return resize ? compressImage(blob, allowance, signal) : blobToDataUrl(blob);
        });
        encoded.set(key, pending);
      }
      const dataUrl = await abortable(pending, signal);
      signal?.throwIfAborted();
      if (!dataUrl) {
        reject();
        warnings.push(t(language, file.stat.size > maxBytes ? "imageTooLargeWarning" : "imageTotalWarning",
          { name: file.name, size: file.stat.size > maxBytes ? maxSizeMb : maxTotalSizeMb }));
        return;
      }
      image.setAttribute("src", dataUrl + fragment);
      commit.get(image)?.(dataUrl + fragment);
      image.removeAttribute("data-path");
      image.removeAttribute("data-src");
      embeddedBytes += resize ? dataUrlByteLength(dataUrl) : file.stat.size;
    } catch {
      signal?.throwIfAborted();
      reject();
      warnings.push(t(language, "imageReadWarning", { name: file.name }));
    }
  };
  // A combined limit is allocated in document order. Otherwise overlap up to three reads.
  const width = maxTotalSizeMb ? 1 : 3;
  if (images.length) progress?.(0, images.length);
  for (let start = 0; start < images.length; start += width) {
    const batch = await Promise.allSettled(images.slice(start, start + width).map(async image => {
      const issues: string[] = [];
      await processImage(image, issues);
      progress?.(++done, images.length);
      return issues;
    }));
    for (const entry of batch) {
      if (entry.status === "rejected") throw entry.reason;
      warnings.push(...entry.value);
    }
  }

  for (const { element, candidates } of responsive) {
    const kept = candidates.filter(candidate => candidate.url);
    if (kept.length) element.setAttribute("srcset", serializeSrcset(kept));
    else element.removeAttribute("srcset");
  }
  for (const image of rejected) {
    if (image.hasAttribute("srcset") || image.closest("picture")?.querySelector("source[srcset]")) continue;
    const label = createDetachedEl(root.ownerDocument, "span");
    label.textContent = "[" + (image.alt || t(language, "diagramLabel")) + "]";
    image.replaceWith(label);
  }
  return warnings;
}

/** Only local raster files are decoded. The original attachment is never modified. */
export async function compressImage(blob: Blob, limit: number, signal?: AbortSignal): Promise<string> {
  if (limit <= 0) return "";
  const bitmap = await createImageBitmap(blob);
  try {
    let ratio = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 8; attempt++) {
      signal?.throwIfAborted();
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * ratio)), Math.max(1, Math.round(bitmap.height * ratio)));
      const context = canvas.getContext("2d");
      if (!context) return "";
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const output = await canvas.convertToBlob({ type: "image/webp", quality: Math.max(0.52, 0.88 - attempt * 0.06) });
      if (output.size <= limit) return blobToDataUrl(output);
      ratio *= Math.min(0.82, Math.sqrt(limit / output.size));
    }
    return "";
  } finally { bitmap.close(); }
}
