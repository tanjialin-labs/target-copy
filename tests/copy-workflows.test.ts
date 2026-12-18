// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
vi.mock("obsidian", async importOriginal => ({
  ...await importOriginal<object>(), Modal: class {}, MarkdownView: class {}, Component: class {}, MarkdownRenderer: {},
}));
import { TFile } from "obsidian";
import { blockAt, ReadingScope } from "../src/core/scope";
import { prepareMarkdown, toPortableMarkdown } from "../src/core/markdown";
import { planExport, exportMarkdown } from "../src/core/export";
import { TargetConverter } from "../src/core/converter";
import { hasOutput } from "../src/preview";
import { DEFAULT_SETTINGS, settingsForTarget, normalizeSettings } from "../src/types";

const input = { title: "Title", sourcePath: "Notes/Title.md", isSelection: false };
const share = settingsForTarget({ ...DEFAULT_SETTINGS, preset: "share" }, "markdown");
const prepare = (markdown: string) => prepareMarkdown({ ...input, markdown }, share);

describe("copy scope and content", () => {
  it("keeps a Reading view selection while typing in the palette, then consumes it once", () => {
    const containerEl = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = "selected";
    containerEl.append(strong);
    const prompt = document.createElement("div");
    prompt.className = "prompt";
    const search = document.createElement("input");
    prompt.append(search);
    document.body.append(containerEl, prompt);
    const view = { containerEl, getMode: () => "preview", file: { path: "Note.md", basename: "Note", extension: "md" } };
    const scope = new ReadingScope({ workspace: { getActiveViewOfType: () => view } } as never);
    const range = document.createRange();
    range.selectNodeContents(strong);
    document.getSelection()?.addRange(range);
    scope.track(document);
    document.getSelection()?.removeAllRanges();
    search.focus();
    scope.remember(document);
    search.value = "Target Copy";
    expect(scope.take()?.renderedHtml).toContain("<strong>selected</strong>");
    expect(scope.take()?.isSelection).toBe(false);
    document.body.replaceChildren();
  });

  it("limits sections to the requested heading depth and ignores fenced headings", () => {
    const source = "# Main\nintro\n## Child\n~~~js\n# code\n~~~\n# Next";
    expect(blockAt(source, 1, "sectionOnly")).toBe("# Main\nintro");
    expect(blockAt(source, 1, "sectionTree")).toBe(source.split("\n# Next")[0]);
    expect(blockAt(source, 4, "codeBlock")).toBe("~~~js\n# code\n~~~");
    expect(blockAt(source, 0, "codeBlock")).toBeNull();
    expect(blockAt("text\n    code\n    line", 2, "codeBlock")).toBe("    code\n    line");
  });

  it("copies table rows only with a valid delimiter", () => {
    const table = "A | B\n:--- | ---:\nx | y";
    for (const row of [1, 2, 3]) expect(blockAt("\n" + table + "\n\nnext", row, "tableBlock")).toBe(table);
    expect(blockAt("a | b\nc | d", 0, "tableBlock")).toBeNull();
    expect(blockAt("~~~\n" + table + "\n~~~", 2, "tableBlock")).toBeNull();
  });

  it("removes empty YAML without swallowing the body or the next rule", () => {
    expect(prepare("---\r\n---\r\n# Title\nbody\n\n---\nmore")).toBe("# Title\nbody\n\n---\nmore");
  });

  it("strips footnote continuation comments and leaves true code alone", () => {
    expect(prepare("[^a]: first\n    more %%private%%\n\nend\n\n    %%code%%")).toBe("[^a]: first\n    more \n\nend\n\n    %%code%%");
  });

  it("does not add the same H1 after frontmatter twice", () => {
    const markdown = "---\ntag: demo\n---\n\n# Title\nText";
    expect(prepareMarkdown({ ...input, markdown }, { ...DEFAULT_SETTINGS, includeTitle: true })).toBe(markdown);
  });

  it("keeps padded URLs apart from genuine highlights", () => {
    const links = "[a](https://example.org/?q=YQ==) and [b](https://example.org/(p)?q=Yg==)";
    expect(toPortableMarkdown(links + " ==yes==", share)).toBe(links + " <mark>yes</mark>");
    expect(toPortableMarkdown("[a]: https://example.org/?q=YQ==\n\\==literal==", share)).toBe("[a]: https://example.org/?q=YQ==\n\\==literal==");
  });

  it("keeps content after an untitled callout on a separate line", () => {
    expect(toPortableMarkdown("> [!note]\n> First\n## Next", share)).toBe("> **Note**\n> First\n## Next");
  });

  it("retains earlier customization across preset changes", () => {
    const settings = normalizeSettings({ preset: "share", stripComments: true, targetPreferences: {
      word: { preset: "preserve", includeTitle: true }, email: { preset: "custom", stripComments: false },
    } });
    expect(settingsForTarget(settings, "word")).toMatchObject({ stripComments: false, includeTitle: true, expandEmbeds: false });
    expect(settingsForTarget(settings, "email").stripComments).toBe(false);
    expect(settingsForTarget(settings, "google-docs")).toMatchObject({ stripFrontmatter: true, internalLinkMode: "text" });
    expect(normalizeSettings({}).preset).toBe("custom");
  });

  it("protects the clipboard when a conversion is empty and permits intentional source whitespace", () => {
    const blank = { text: "   ", html: "<p><br></p>", warnings: [] };
    expect(hasOutput(blank, "google-docs")).toBe(false);
    expect(hasOutput(blank, "original-source")).toBe(true);
    expect(hasOutput({ ...blank, html: "<img src='x'>" }, "word")).toBe(true);
    expect(hasOutput({ ...blank, text: "<p>&nbsp;</p>" }, "html-source")).toBe(false);
  });
});

function fixture() {
  const file = new (TFile as unknown as new(path: string) => TFile)("Assets/My Photo.png");
  return {
    metadataCache: { getFirstLinkpathDest: (path: string) => path.endsWith(file.name) ? file : null },
    vault: {
      getName: () => "Fixture",
      getAbstractFileByPath: (path: string) => path === "Title - Target Copy" ? {} : null,
      createFolder: vi.fn(), readBinary: vi.fn(async () => new ArrayBuffer(1)), createBinary: vi.fn(),
      create: vi.fn(async (path: string, markdown: string) => ({ path, markdown })),
    },
  };
}

describe("portable images", () => {
  it("resolves relative paths without turning dimensions into captions", async () => {
    const converter = new TargetConverter(fixture() as never);
    const result = await converter.convert({ ...input, markdown: "![[My Photo.png|240]]" }, "markdown", DEFAULT_SETTINGS);
    expect(result.text).toBe('<img alt="My Photo.png" width="240" src="../Assets/My%20Photo.png">');
  });

  it("plans a deduplicated export, skips code and remote URLs and avoids existing folders", async () => {
    const app = fixture();
    const markdown = ['![[My Photo.png|240]]', '![two](../Assets/My%20Photo.png)', '![three][pic]', '',
      '[pic]: ../Assets/My%20Photo.png', '![four](https://example.org/x.png)', '~~~', '![[secret.png]]', '~~~'].join("\n");
    const plan = planExport(app as never, markdown, input.sourcePath);
    expect(plan.assets).toHaveLength(1);
    expect(plan.missing).toEqual([]);
    expect(plan.output.match(/assets\/001-My%20Photo.png/g)).toHaveLength(3);
    expect(plan.output).toContain("![[secret.png]]");
    expect(plan.output).toContain("https://example.org/x.png");
    expect(app.vault.createFolder).not.toHaveBeenCalled();
    await exportMarkdown(app as never, input.sourcePath, input.title, plan);
    expect(app.vault.createBinary).toHaveBeenCalledTimes(1);
    expect(app.vault.create).toHaveBeenCalledWith("Title - Target Copy 2/Title.md", plan.output);
  });

  it.each(["word", "google-docs", "wechat-official", "email", "slack", "notion", "html-source"] as const)(
    "removes absolute desktop URLs from %s when embedding is off", async target => {
      const converter = new TargetConverter(fixture() as never);
      const renderedHtml = '<img alt="Pic" src="app://local/work/asset.png" data-path="file:///work/asset.png">';
      const result = await converter.convert({ ...input, markdown: "", isSelection: true, renderedHtml },
        target, { ...DEFAULT_SETTINGS, embedLocalImages: false });
      expect(result.text + (result.html ?? "")).not.toMatch(/app:\/\/|file:\/\/|\/work\//);
      expect(result.text).toContain("Pic");
    });
});
