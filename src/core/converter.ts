import { App } from "obsidian";

import { adaptForTarget } from "../adapters";
import { resolveLanguage, t } from "../i18n";
import type {
  AdapterResult,
  ConversionContext,
  CopyInput,
  TargetCopySettings,
  TargetId,
} from "../types";
import { inlineLocalImages } from "./assets";
import {
  preserveDiagramSourceForRendering,
  restorePreservedCodeLanguages,
} from "./diagrams";
import { normalizeRenderedDom, normalizeResponsiveImages } from "./dom";
import { createDetachedEl, getActiveDocument } from "./dom-context";
import { parseHtmlFragment } from "./html-fragment";
import { createInternalLinkResolver } from "./internal-links";
import {
  normalizeSoftBreaksForRichText,
  prepareMarkdown,
  preserveHiddenSourceForRendering,
  toPortableMarkdown,
} from "./markdown";
import {
  preserveLatexForRendering,
  replaceRenderedMathWithLatex,
  restorePreservedLatexSource,
} from "./math";
import { sourceSegments } from "./source";
import { renderNote } from "./render-note";
import type { RenderSession } from "./render";
import { getElementSourcePath } from "./source-context";
import { materializeImageDimensions, processRenderedVisuals } from "./visuals";
import { getTarget, settingsForTarget } from "../types";
import { portableImagePath, resolveLocalImage } from "./image-paths";

export class TargetConverter {
  constructor(private readonly app: App) {}

  async convert(
    input: CopyInput,
    target: TargetId,
    settings: TargetCopySettings,
    signal?: AbortSignal,
    progress?: (message: string) => void,
  ): Promise<AdapterResult> {
    signal?.throwIfAborted();
    settings = settingsForTarget(settings, target);
    const targetDefinition = getTarget(target);
    const language = resolveLanguage(settings.language);
    if (target === "original-source") {
      if (input.renderedHtml !== undefined) throw new Error(t(language, "originalSelectionUnavailable"));
      return { text: input.markdown, warnings: [] };
    }
    const removed = { properties: 0, comments: 0 };
    const preparedMarkdown = prepareMarkdown(input.referenceDefinitions
      ? { ...input, markdown: `${input.markdown}\n\n${input.referenceDefinitions}` }
      : input, settings, removed);
    const resolveInternalLink = createInternalLinkResolver(
      this.app,
      input.sourcePath,
    );
    const context: ConversionContext = {
      target,
      title: input.title,
      sourcePath: input.sourcePath,
      isSelection: input.isSelection,
      settings,
      resolveInternalLink,
      getSourcePathForElement: (element) =>
        getElementSourcePath(this.app, element, input.sourcePath),
      resolveImagePath: (element, src, useMetadata) => {
        const resolved = resolveLocalImage(this.app, element,
          getElementSourcePath(this.app, element, input.sourcePath), src, useMetadata);
        return resolved ? portableImagePath(resolved.file.path, input.sourcePath, resolved.fragment) : null;
      },
    };

    const expandMarkdown = target === "markdown" && settings.preset === "share" &&
      sourceSegments(preparedMarkdown).some(s => s.kind === "text" && /!\[\[(?![^\]|]+\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:\||\]))/i.test(s.value));
    if (!expandMarkdown && target === "markdown" && input.renderedHtml === undefined && input.sourceFormat !== "html") {
      const issues: string[] = [];
      const pathFor = (targetPath: string) => {
        const resolved = resolveLocalImage(this.app, null, input.sourcePath, targetPath);
        if (!resolved) {
          issues.push(t(language, "imageResolveWarning", { name: targetPath }));
          return null;
        }
        return portableImagePath(resolved.file.path, input.sourcePath, resolved.fragment);
      };
      return {
        text: toPortableMarkdown(preparedMarkdown, settings, resolveInternalLink, pathFor),
        warnings: unique(issues), imageIssues: unique(issues), removed,
      };
    }

    const protect = (markdown: string) => preserveDiagramSourceForRendering(
      preserveLatexForRendering(
        preserveHiddenSourceForRendering(
          normalizeSoftBreaksForRichText(markdown),
          settings,
        ),
      ),
    );
    let expanded = 0;
    const renderSession: RenderSession = input.renderedHtml !== undefined || input.sourceFormat === "html"
      ? createRenderedSelection(input.renderedHtml ?? input.markdown)
      : await renderNote(this.app, preparedMarkdown, input.sourcePath, protect, signal, [], new Map(),
        { remaining: settings.maxEmbedCount || Number.POSITIVE_INFINITY },
        { language, maxDepth: settings.maxEmbedDepth, expand: settings.expandEmbeds,
          prepareNested: (markdown, fragment) => prepareMarkdown({ markdown, title: "", sourcePath: "", isSelection: fragment }, settings, removed),
          progress: count => progress?.(t(language, "progressNotes", { count: expanded += count })),
        });

    try {
      const totalImages = renderSession.root.querySelectorAll("img").length;
      if (input.sourceFormat === "html" && !input.isSelection && settings.includeTitle && input.title &&
          renderSession.root.querySelector(":scope > h1:first-child")?.textContent?.trim() !== input.title.trim()) {
        const heading = createDetachedEl(renderSession.root.ownerDocument, "h1");
        heading.textContent = input.title;
        renderSession.root.prepend(heading);
      }
      const warnings: string[] = [...renderSession.warnings || []];
      if (renderSession.timedOut) warnings.push(t(language, "renderTimeout"));
      signal?.throwIfAborted();
      restorePreservedLatexSource(renderSession.root);
      restorePreservedCodeLanguages(renderSession.root);
      if (input.renderedHtml !== undefined) {
        warnings.push(...replaceRenderedMathWithLatex(renderSession.root, language));
      }
      normalizeResponsiveImages(renderSession.root);
      const imageStart = warnings.length;
      if (settings.embedLocalImages && (targetDefinition.richText || target === "html-source")) {
        warnings.push(
          ...(await inlineLocalImages(
            this.app,
            renderSession.root,
            input.sourcePath,
            settings.maxImageSizeMb,
            settings.maxTotalImageSizeMb,
            language,
            signal, settings.compressOversize,
            (done, total) => progress?.(t(language, "progressImages", { done, total })),
          )),
        );
      }
      if (targetDefinition.richText) {
        await materializeImageDimensions(renderSession.root);
      }
      warnings.push(...normalizeRenderedDom(renderSession.root, context));
      signal?.throwIfAborted();
      const visuals = await processRenderedVisuals(
        renderSession.root,
        targetDefinition.richText || target === "html-source" || target === "markdown",
        language,
        {
          maxImageSizeMb: settings.maxImageSizeMb,
          maxTotalImageSizeMb: settings.maxTotalImageSizeMb,
        },
      );
      const imageIssues = unique([...warnings.slice(imageStart), ...visuals.imageIssues]);
      warnings.push(...visuals.warnings);

      const result = adaptForTarget(
        target,
        renderSession.root,
        input.sourceFormat === "html" || expandMarkdown ? "" : preparedMarkdown,
        context,
        unique(warnings),
      );
      result.warnings = unique(result.warnings);
      result.imageIssues = imageIssues;
      result.removed = removed;
      const images = [...renderSession.root.querySelectorAll("img")].filter(image =>
        image.getAttribute("src") || image.getAttribute("srcset") || image.closest("picture")?.querySelector("source[srcset]"));
      result.images = { total: totalImages, included: images.length,
        embedded: images.filter(image => /^data:image\//i.test(image.getAttribute("src") || "")).length };
      return result;
    } finally {
      renderSession.dispose();
    }
  }
}

function createRenderedSelection(html: string): { root: HTMLElement; dispose: () => void; timedOut?: boolean } {
  const ownerDocument = getActiveDocument().implementation.createHTMLDocument("");
  const root = createDetachedEl(ownerDocument, "div");
  root.className = "target-copy-render-root markdown-rendered";
  root.appendChild(parseHtmlFragment(ownerDocument, html));
  return { root, dispose: () => undefined };
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
