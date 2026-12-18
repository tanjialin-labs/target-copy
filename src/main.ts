import {
  FuzzySuggestModal,
  type Command,
  type Editor,
  type FuzzyMatch,
  Menu,
  Modal,
  type MenuItem,
  Notice,
  Plugin,
  TFile,
} from "obsidian";

import { writeClipboard } from "./core/clipboard";
import { TargetConverter } from "./core/converter";
import { ReadingScope, blockSnapshot, type BlockKind } from "./core/scope";
import { planExport, exportMarkdown } from "./core/export";
import { confirmOutput, hasOutput } from "./preview";
import { getActiveDocument, getActiveWindow } from "./core/dom-context";
import { captureCopyInput, materializeCopyInput, type CopyScope, type CopySnapshot } from "./core/input";
import { LatestTaskQueue } from "./core/latest-task";
import { resolveLanguage, t, targetText } from "./i18n";
import { TargetCopySettingTab } from "./settings";
import {
  DEFAULT_SETTINGS,
  getTarget,
  normalizeSettings,
  type TargetCopySettings,
  type TargetDefinition,
  type TargetId,
  type UiLanguage,
} from "./types";

const blocks = { sectionOnly: "section", sectionTree: "section-tree", codeBlock: "code-block", tableBlock: "table" };
const blockKinds = Object.keys(blocks) as BlockKind[];
const aliases: Partial<Record<TargetId, string>> = {
  markdown: "md markdown", "wechat-official": "微信 微信公众号 公众号 微信公眾號 公眾號 wechat",
  "google-docs": "文档 文檔 谷歌 Google Docs", word: "文档 文檔 wps docx", email: "邮件 電郵 gmail outlook",
  "plain-text": "txt", "html-source": "html", "original-source": "raw 源码 原文",
};

interface CopyDetails {
  imageIssues?: string[];
  target: TargetId;
  isSelection: boolean;
  warnings: string[];
  sourcePath: string;
  richTextWritten: boolean;
  elapsedMs: number;
  images?: { total: number; included: number; embedded: number };
}

export default class TargetCopyPlugin extends Plugin {
  settings: TargetCopySettings = { ...DEFAULT_SETTINGS };
  private converter!: TargetConverter;
  private copySequence = 0;
  private activeConversion: AbortController | undefined;
  private clipboardWrites = new LatestTaskQueue();
  private dynamicCommandIds: string[] = [];
  private ribbonIcon?: HTMLElement;
  private readingScope?: ReadingScope;
  private lastCopyDetails: CopyDetails | undefined;
  private settingsWrites: Promise<void> = Promise.resolve();

  async onload(): Promise<void> {
    await this.loadSettings();
    this.converter = new TargetConverter(this.app);
    this.readingScope = new ReadingScope(this.app);
    const track = (doc: Document) => {
      this.registerDomEvent(doc, "selectionchange", () => this.readingScope?.track(doc));
      this.registerDomEvent(doc, "focusin", () => this.readingScope?.remember(doc), true);
      this.registerDomEvent(doc, "pointerdown", event => {
        if (!(event.target as Element | null)?.closest?.(".prompt")) this.readingScope?.clear();
      }, true);
      this.registerDomEvent(doc, "keydown", event => {
        if (event.key === "Escape") this.readingScope?.clear();
      }, true);
    };
    track(this.app.workspace.containerEl.ownerDocument ?? getActiveDocument());
    this.registerEvent(this.app.workspace.on("window-open", (_, win) => track(win.document)));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.readingScope?.clear()));
    this.addSettingTab(new TargetCopySettingTab(this.app, this));

    this.ribbonIcon = this.addRibbonIcon(
      "copy",
      t(this.getUiLanguage(), "copyForTarget"),
      () => this.openTargetPicker(),
    );
    this.refreshUserInterface();

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, info) => {
        this.addPickerMenuItem(menu, undefined, info.file ? { editor, file: info.file } : undefined);
      }),
    );

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (file instanceof TFile && /^(md|html?)$/i.test(file.extension)) {
          this.addPickerMenuItem(menu, file);
        }
      }),
    );
  }

  onunload(): void {
    this.readingScope?.clear();
    this.activeConversion?.abort();
    this.copySequence += 1;
    this.lastCopyDetails = undefined;
  }

  async loadSettings(): Promise<void> {
    this.settings = normalizeSettings(await this.loadData());
  }

  async saveSettings(): Promise<void> {
    const snapshot = normalizeSettings(this.settings);
    const pending = this.settingsWrites.then(() => this.saveData(snapshot));
    this.settingsWrites = pending.catch(() => undefined);
    await pending;
  }

  getUiLanguage(): UiLanguage {
    return resolveLanguage(this.settings.language);
  }

  getEnabledTargets(): TargetDefinition[] {
    return this.settings.targetOrder.filter((id) => this.isTargetEnabled(id)).map(getTarget);
  }

  isTargetEnabled(targetId: TargetId): boolean {
    return this.settings.enabledTargets.includes(targetId);
  }

  refreshUserInterface(): void {
    const language = this.getUiLanguage();
    const ribbonLabel = t(language, "copyForTarget");
    this.ribbonIcon?.setAttribute("aria-label", ribbonLabel);
    this.ribbonIcon?.setAttribute("title", ribbonLabel);
    this.refreshCommands();
  }

  private refreshCommands(): void {
    for (const commandId of this.dynamicCommandIds) this.removeCommand(commandId);
    this.dynamicCommandIds = [];

    const language = this.getUiLanguage();
    this.registerDynamicCommand({
      id: "cancel-copy",
      name: t(language, "cancelCopy"),
      checkCallback: (checking) => {
        const available = Boolean(this.activeConversion);
        if (!checking && available) this.cancelCopy();
        return available;
      },
    });
    this.registerDynamicCommand({
      id: "last-copy-details",
      name: t(language, "copyDetails"),
      callback: () => this.showCopyDetails(),
    });

    this.registerDynamicCommand({
      id: "choose-target",
      name: t(language, "copyForTarget"),
      checkCallback: (checking) => {
        const available = this.hasMarkdownFile();
        if (!checking && available) this.openTargetPicker();
        return available;
      },
    });

    this.registerDynamicCommand({
      id: "quick-copy",
      name: t(language, "quickCopy"),
      checkCallback: (checking) => {
        const available = this.hasMarkdownFile();
        if (!checking && available) void this.copyTo(this.settings.defaultTarget);
        return available;
      },
    });

    this.registerDynamicCommand({
      id: "repeat-last-copy",
      name: t(language, "repeatLast"),
      checkCallback: (checking) => {
        const available = this.hasMarkdownFile();
        const targetId = this.settings.lastTarget && this.isTargetEnabled(this.settings.lastTarget)
          ? this.settings.lastTarget
          : this.settings.defaultTarget;
        if (!checking && available) void this.copyTo(targetId);
        return available;
      },
    });

    for (const kind of blockKinds) {
      this.registerDynamicCommand({
        id: "copy-" + blocks[kind], name: t(language, kind),
        editorCheckCallback: (checking, editor, info) => {
          if (!info.file || info.file.extension !== "md") return false;
          if (!checking) this.pickBlock(editor, info.file, kind);
          return true;
        },
      });
    }
    for (const action of ["preview", "export"] as const) {
      this.registerDynamicCommand({
        id: action === "preview" ? "preview-copy" : "export-markdown",
        name: t(language, action === "preview" ? "preview" : "exportFile"),
        checkCallback: checking => {
          if (!this.hasMarkdownFile()) return false;
          if (!checking) void this.copyTo(action === "preview" ? this.settings.defaultTarget : "markdown", undefined, undefined, action);
          return true;
        },
      });
    }

    for (const target of this.getEnabledTargets()) {
      const label = targetText(language, target.id).label;
      this.registerDynamicCommand({
        id: `copy-for-${target.id}`,
        name: t(language, "copyFor", { target: label }),
        checkCallback: (checking) => {
          const available = this.hasMarkdownFile();
          if (!checking && available) void this.copyTo(target.id);
          return available;
        },
      });
    }
  }

  private registerDynamicCommand(command: Command): void {
    // Obsidian mutates command.id to include the plugin prefix in addCommand().
    // removeCommand() expects the original unprefixed ID and adds that prefix itself.
    const commandId = command.id;
    this.addCommand(command);
    this.dynamicCommandIds.push(commandId);
  }

  private pickBlock(editor: Editor, file: TFile, kind: BlockKind) {
    const snapshot = blockSnapshot(editor, file.path, file.basename, kind);
    if (snapshot) this.openTargetPicker(undefined, snapshot);
    else new Notice(t(this.getUiLanguage(), "noBlock"));
  }

  private addPickerMenuItem(menu: Menu, file?: TFile, context?: { editor: Editor; file: TFile }): void {
    const snapshot = captureCopyInput(this.app, file);
    menu.addItem((item) => {
      item
        .setTitle(t(this.getUiLanguage(), "copyForTarget"))
        .setIcon("copy");

      const submenu = this.createSubmenu(item);
      if (!submenu) {
        item.onClick(() => this.openTargetPicker(file, snapshot));
        return;
      }

      const language = this.getUiLanguage();
      submenu.addItem((scope) => {
        scope.setTitle(snapshot ? describeInput(snapshot, language) : t(language, "noNote")).setDisabled(true);
      });
      submenu.addSeparator();
      for (const target of this.getTargetsForPicker()) {
        submenu.addItem((targetItem) => {
          targetItem
            .setTitle(targetText(language, target.id).label)
            .onClick(() => void this.copyTo(target.id, file, snapshot));
          if (target.id === this.settings.lastTarget) targetItem.setIcon("history");
          if (snapshot?.renderedHtml === "") targetItem.setDisabled(true);
          if (target.id === "original-source" && snapshot?.renderedHtml !== undefined) {
            targetItem.setDisabled(true).setTitle(`${targetText(language, target.id).label} — ${t(language, "copySourceReading")}`);
          }
        });
      }
      if (context && context.file.extension === "md") {
        submenu.addSeparator();
        for (const kind of blockKinds) {
          submenu.addItem(row => row.setTitle(t(language, kind))
            .onClick(() => this.pickBlock(context.editor, context.file, kind)));
        }
      }
    });
  }

  private createSubmenu(item: MenuItem): Menu | undefined {
    const submenuItem = item as MenuItem & { setSubmenu?: () => Menu };
    return submenuItem.setSubmenu?.();
  }

  getTargetsForPicker(): TargetDefinition[] {
    return this.getEnabledTargets();
  }

  cancelCopy(): void {
    const current = this.activeConversion;
    if (!current) return;
    current.abort();
    this.copySequence += 1;
    this.activeConversion = undefined;
    if (this.settings.showNotices) new Notice(t(this.getUiLanguage(), "copyCancelled"));
  }

  showCopyDetails(): void {
    new CopyDetailsModal(this, this.lastCopyDetails).open();
  }

  private capture(file?: TFile) {
    return !file && this.readingScope ? this.readingScope.take() : captureCopyInput(this.app, file);
  }

  private openTargetPicker(file?: TFile, snapshot = this.capture(file)): void {
    new TargetPickerModal(this, file, snapshot).open();
  }

  private hasMarkdownFile(): boolean {
    return /^(md|html?)$/i.test(this.app.workspace.getActiveFile()?.extension || "");
  }

  async copyTo(targetId: TargetId, file?: TFile, snapshot?: CopySnapshot | null,
    action: "copy" | "preview" | "export" = "copy"): Promise<void> {
    this.activeConversion?.abort();
    const controller = new AbortController();
    this.activeConversion = controller;
    const settings = normalizeSettings(this.settings);
    const sequence = ++this.copySequence;
    const ownerWindow = getActiveWindow();
    const started = ownerWindow.performance.now();
    const language = this.getUiLanguage();
    const target = getTarget(targetId);
    const targetLabel = targetText(language, target.id).label;
    let progressNotice: Notice | undefined;
    let progressTimer: number | undefined;

    let progress: HTMLElement | undefined;
    let status = t(language, "preparing", { target: targetLabel });
    if (action !== "export" && !this.isTargetEnabled(targetId)) {
      new Notice(t(language, "targetDisabled", { target: targetLabel }));
      this.activeConversion = undefined;
      return;
    }

    try {
      const captured = snapshot === undefined ? this.capture(file) : snapshot;
      controller.signal.throwIfAborted();
      if (!captured) {
        new Notice(t(language, "noNote"));
        return;
      }
      if (captured.renderedHtml === "") {
        new Notice(t(language, "emptySelection"));
        return;
      }
      if (targetId === "original-source" && captured.renderedHtml !== undefined) {
        new Notice(t(language, "readingSourceHint"));
        return;
      }

      if (this.settings.showNotices) {
        progressTimer = ownerWindow.setTimeout(() => {
          if (sequence === this.copySequence) {
            const content = createFragment();
            progress = content.createDiv({ text: status });
            const cancel = content.createEl("button", { cls: "target-copy-notice__action", text: t(language, "cancelCopy") });
            cancel.addEventListener("click", () => {
              if (this.activeConversion === controller) this.cancelCopy();
              progressNotice?.hide();
            });
            progressNotice = new Notice(content, 0);
          }
        }, 600);
      }

      const input = await materializeCopyInput(captured, targetId);
      controller.signal.throwIfAborted();
      const result = await this.converter.convert(input, targetId, settings, controller.signal, message => {
        status = message;
        progress?.setText(message);
      });
      if (sequence !== this.copySequence) return;
      progressNotice?.hide();
      if (progressTimer !== undefined) ownerWindow.clearTimeout(progressTimer);
      if (!hasOutput(result, targetId)) {
        new Notice(t(language, "noOutput"));
        return;
      }
      if (action !== "copy") {
        const plan = action === "export" ? planExport(this.app, result.text, input.sourcePath) : undefined;
        const preview = plan ? { ...result, text: plan.output, warnings: [...new Set([
          ...result.warnings, ...plan.missing.map(name => t(language, "imageResolveWarning", { name })),
        ])] } : result;
        const confirmed = await confirmOutput(this.app, {
          language, targetLabel, scope: describeInput(captured, language) + " · " + captured.sourcePath,
          result: preview, ...(plan ? { exportCount: plan.assets.length } : {}),
        }, controller.signal);
        if (!confirmed || sequence !== this.copySequence) return;
        if (plan) {
          this.activeConversion = undefined;
          const exported = await exportMarkdown(this.app, input.sourcePath, input.title, plan);
          new Notice(t(language, "exported", { path: exported.path }));
          return;
        }
      }
      const clipboardResult = await this.clipboardWrites.run(
        () => sequence === this.copySequence,
        async () => {
          this.activeConversion = undefined;
          return writeClipboard(result);
        },
      );
      if (!clipboardResult || sequence !== this.copySequence) return;
      if (result.html && !clipboardResult.richTextWritten) {
        result.warnings.push(t(language, "textRepresentation"));
      }
      this.settings.lastTarget = targetId;
      this.lastCopyDetails = { target: targetId, isSelection: input.isSelection, warnings: [...result.warnings],
        sourcePath: input.sourcePath, richTextWritten: clipboardResult.richTextWritten,
        elapsedMs: Math.round(ownerWindow.performance.now() - started),
        ...(result.imageIssues?.length ? { imageIssues: result.imageIssues } : {}),
        ...(result.images ? { images: { ...result.images } } : {}),
      };
      const details = this.lastCopyDetails;
      void this.saveSettings().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        new Notice(t(language, "settingsSaveFailed", { message }));
      });
      const warnings = this.settings.showCompatibilityNotices ? result.warnings : [];
      if (this.settings.showNotices || warnings.length) {
        new Notice(
          createResultNotice(language, targetLabel, input.isSelection, warnings, () => new CopyDetailsModal(this, details).open(), this.settings.showNotices),
          warnings.length ? 12000 : 3000,
        );
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      new Notice(t(language, action === "export" ? "exportError" : "copyFailed", { message }), 7000);
    } finally {
      if (progressTimer !== undefined) ownerWindow.clearTimeout(progressTimer);
      progressNotice?.hide();
      if (this.activeConversion === controller) this.activeConversion = undefined;
    }
  }
}

class TargetPickerModal extends FuzzySuggestModal<TargetDefinition> {
  private readonly scopeEl: HTMLElement;
  private preview = false;
  constructor(
    private readonly plugin: TargetCopyPlugin,
    private readonly file?: TFile,
    private readonly snapshot?: CopySnapshot | null,
  ) {
    super(plugin.app);
    this.modalEl.addClass("target-copy-picker");
    this.setPlaceholder(t(plugin.getUiLanguage(), "choosePlaceholder"));
    this.scopeEl = this.modalEl.createDiv({ cls: "target-copy-picker__scope" });
    this.scopeEl.setAttribute("role", "status");
    (this.inputEl.closest(".prompt-input-container") ?? this.inputEl).after(this.scopeEl);
  }

  async onOpen(): Promise<void> {
    await super.onOpen();
    if (!this.modalEl.isConnected) return;
    const input = this.snapshot;
    const language = this.plugin.getUiLanguage();
    this.scopeEl.setText(input ? describeInput(input, language) : t(language, "noNote"));
    if (!input || input.renderedHtml === "") return;
    this.scopeEl.appendText(" · " + input.sourcePath);
    if (input.selectionLength) this.scopeEl.appendText(" · " + t(language, "chars", { count: input.selectionLength }));
    const actions = this.scopeEl.createDiv({ cls: "target-copy-picker__actions" });
    const { defaultTarget, lastTarget } = this.plugin.settings;
    for (const id of new Set([defaultTarget, lastTarget])) {
      if (!id || !this.getItems().some(target => target.id === id)) continue;
      const label = t(language, id === defaultTarget ? "defaultBadge" : "lastUsed") + " · " + targetText(language, id).label;
      actions.createEl("button", { text: label }).addEventListener("click", () => {
        this.close();
        this.onChooseItem(getTarget(id));
      });
    }
    const label = actions.createEl("label");
    const toggle = label.createEl("input", { type: "checkbox" });
    toggle.addEventListener("change", () => { this.preview = toggle.checked; });
    label.appendText(t(language, "preview"));
    actions.createEl("button", { text: t(language, "exportFile") }).addEventListener("click", () => {
      this.close();
      void this.plugin.copyTo("markdown", this.file, input, "export");
    });
    if (input?.renderedHtml && this.plugin.isTargetEnabled("original-source")) {
      this.scopeEl.createDiv({ cls: "target-copy-picker__description", text: t(language, "readingSourceHint") });
    }
  }

  getItems(): TargetDefinition[] {
    if (!this.snapshot || this.snapshot.renderedHtml === "") return [];
    return this.plugin.getTargetsForPicker().filter((target) =>
      target.id !== "original-source" || this.snapshot?.renderedHtml === undefined);
  }

  getItemText(item: TargetDefinition): string {
    const text = targetText(this.plugin.getUiLanguage(), item.id);
    return `${text.label} — ${text.description}` + " " + (aliases[item.id] ?? "");
  }

  renderSuggestion(match: FuzzyMatch<TargetDefinition>, element: HTMLElement): void {
    const item = match.item;
    const language = this.plugin.getUiLanguage();
    const text = targetText(language, item.id);
    const header = element.createDiv({ cls: "target-copy-picker__header" });
    header.createSpan({ cls: "target-copy-picker__label", text: text.label });
    header.createSpan({ cls: "target-copy-picker__badge", text: t(language, item.richText ? "application" : "format") });
    if (item.id === this.plugin.settings.lastTarget) {
      header.createSpan({ cls: "target-copy-picker__badge", text: t(language, "lastUsed") });
    }
    if (item.id === this.plugin.settings.defaultTarget) {
      header.createSpan({ cls: "target-copy-picker__badge", text: t(language, "defaultBadge") });
    }
    element.createDiv({
      cls: "target-copy-picker__description",
      text: text.description,
    });
    header.createSpan({ cls: "target-copy-picker__format", text: t(language, item.richText ? "copyOutputRich" : "copyOutputText") });
  }

  onChooseItem(item: TargetDefinition): void {
    void this.plugin.copyTo(item.id, this.file, this.snapshot, this.preview ? "preview" : "copy");
  }
}

function createResultNotice(
  language: UiLanguage,
  targetLabel: string,
  isSelection: boolean,
  warnings: string[],
  showDetails: () => void,
  showSuccess: boolean,
): DocumentFragment {
  const fragment = createFragment();
  fragment.createEl("strong", {
    text: showSuccess ? t(language, isSelection ? "selectionCopied" : "noteCopied", {
      target: targetLabel,
    }) : t(language, "compatibilityTitle"),
  });
  for (const warning of warnings.slice(0, 3)) {
    fragment.createDiv({ cls: "target-copy-notice__warning", text: `• ${warning}` });
  }
  if (warnings.length) {
    const button = fragment.createEl("button", {
      cls: "target-copy-notice__action",
      text: `${t(language, "viewDetails")} (${warnings.length})`,
    });
    button.addEventListener("click", showDetails);
  }
  return fragment;
}

function describeInput(input: CopyScope, language: UiLanguage): string {
  if (input.renderedHtml === "") return t(language, "emptySelection");
  const format = input.renderedHtml !== undefined ? "copySourceReading" : input.sourceFormat === "html" ? "copySourceHtml" : "copySourceMarkdown";
  return `${t(language, input.isSelection ? "copyScopeSelection" : "copyScopeNote")} · ${t(language, format)}`;
}

class CopyDetailsModal extends Modal {
  constructor(private readonly plugin: TargetCopyPlugin, private readonly details?: CopyDetails) { super(plugin.app); }
  onOpen(): void {
    const language = this.plugin.getUiLanguage();
    this.setTitle(t(language, "copyDetails"));
    this.contentEl.addClass("target-copy-details");
    if (!this.details) { this.contentEl.createEl("p", { text: t(language, "noCopyDetails") }); return; }
    this.contentEl.createEl("p", { text: `${targetText(language, this.details.target).label} · ${t(language, this.details.isSelection ? "copyScopeSelection" : "copyScopeNote")}` });
    const facts = this.contentEl.createEl("dl", { cls: "target-copy-details__facts" });
    const fact = (label: string, value: string) => {
      facts.createEl("dt", { text: label });
      facts.createEl("dd", { text: value });
    };
    fact(t(language, "detailsSource"), this.details.sourcePath);
    fact(t(language, "detailsFormat"), t(language, this.details.richTextWritten ? "copyOutputRich" : "copyOutputText"));
    fact(t(language, "detailsDuration"), `${this.details.elapsedMs} ms`);
    fact(t(language, "detailsImages"), this.details.images
      ? t(language, "detailsImageCounts", { ...this.details.images })
      : t(language, "detailsImageSource"));
    if (!this.details.warnings.length) this.contentEl.createEl("p", { text: t(language, "noCompatibilityIssues") });
    else {
      const list = this.contentEl.createEl("ul");
      const issues = new Set(this.details.imageIssues);
      for (const warning of this.details.warnings) if (!issues.has(warning)) list.createEl("li", { text: warning });
      if (issues.size) {
        this.contentEl.createEl("h4", { text: t(language, "imageIssues") });
        const images = this.contentEl.createEl("ul");
        for (const text of issues) images.createEl("li", { text });
      }
    }
  }
  onClose(): void { this.contentEl.empty(); }
}
