import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isMdxRenderingEnabled: vi.fn(),
  servePublicContent: vi.fn(),
  renderNote: vi.fn(),
  renderMdxNote: vi.fn(),
  parseMonolithicNote: vi.fn(),
}));

vi.mock("next/font/local", () => ({
  default: () => ({ variable: "reader-font-test" }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) =>
    createElement("a", { href }, children),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("@/lib/read-route-data", () => ({
  getReadRouteDataProvider: () => ({
    isMdxRenderingEnabled: mocks.isMdxRenderingEnabled,
    servePublicContent: mocks.servePublicContent,
  }),
}));
vi.mock("@/lib/markdown/renderer", () => ({
  renderNote: mocks.renderNote,
}));
vi.mock("@/lib/markdown/mdx-compiler", () => ({
  MdxCompileError: class MdxCompileError extends Error {},
  renderMdxNote: mocks.renderMdxNote,
}));
vi.mock("@/lib/monolithic-notes/parser", () => ({
  parseMonolithicNote: mocks.parseMonolithicNote,
}));
vi.mock("@/components/monolithic-notes/monolithic-note-renderer", () => ({
  MonolithicNoteRenderer: () => null,
}));
vi.mock("@/components/next-markdown-reader", () => ({
  NextMarkdownReader: () => null,
}));
vi.mock("@/components/chapter-bundle/chapter-reader", () => ({
  ChapterReader: () => null,
}));
vi.mock("@/components/precompiled-html-reader/reader", () => ({
  PrecompiledHtmlReader: () => null,
}));

import ReadPage from "../src/app/read/page";
import { MonolithicNoteRenderer } from "../src/components/monolithic-notes/monolithic-note-renderer";
import { NextMarkdownReader } from "../src/components/next-markdown-reader";

const owner = "notebook-owner";
const repository = "study-notes";
const branch = "main";

function response(source: string): Response {
  return new Response(source, {
    status: 200,
    headers: {
      "X-File-SHA": "fixture-sha",
      "X-Repository-Branch": branch,
    },
  });
}

function routeParams(path: string) {
  return {
    searchParams: Promise.resolve({
      owner,
      repo: repository,
      branch,
      path,
      returnTo: "/science",
    }),
  };
}

describe("read route monolithic v2 dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isMdxRenderingEnabled.mockResolvedValue(false);
    mocks.servePublicContent.mockImplementation(async () => response(""));
    mocks.parseMonolithicNote.mockImplementation((source: string) => ({
      mode: source.startsWith("<H! -- FLAGS\n") ? "v2" : "legacy",
      cleanMarkdown: source,
      summaries: [],
      glossary: [],
      warnings: [],
      flags: {
        mathjax: false,
        mermaid: false,
        summary: false,
        glossary: false,
        tikz: false,
        desmos: false,
      },
    }));
    mocks.renderNote.mockReturnValue({
      html: '<h1 id="legacy">Legacy body</h1>',
      searchIndex: [],
      tree: [],
      figures: [],
    });
    mocks.renderMdxNote.mockResolvedValue({
      html: '<h1 id="mdx">MDX runtime</h1>',
      searchIndex: [],
      tree: [],
      figures: [],
    });
  });

  it.each(["NOTES/lesson.md", "NOTES/lesson.markdown"])(
    "routes a v2 header in %s to the isolated renderer",
    async (path) => {
      const source = "<H! -- FLAGS\n--H>\n# V2 source";
      mocks.servePublicContent.mockResolvedValue(response(source));

      const element = await ReadPage(routeParams(path));

      expect(element.type).toBe(MonolithicNoteRenderer);
      expect(element.props.parsed.mode).toBe("v2");
      expect(element.props.file.path).toBe(path);
      expect(mocks.renderNote).not.toHaveBeenCalled();
      expect(mocks.renderMdxNote).not.toHaveBeenCalled();
      expect(mocks.isMdxRenderingEnabled).not.toHaveBeenCalled();
    },
  );

  it.each(["NOTES/legacy.md", "NOTES/legacy.markdown"])(
    "preserves the current Markdown route for headerless %s",
    async (path) => {
      const source = "# Legacy\n\n[link](../images/diagram.png)";
      mocks.servePublicContent.mockResolvedValue(response(source));

      const element = await ReadPage(routeParams(path));

      expect(element.type).toBe(NextMarkdownReader);
      expect(mocks.parseMonolithicNote).toHaveBeenCalledWith(source);
      expect(mocks.renderNote).toHaveBeenCalledWith(source, {
        owner,
        repository,
        branch,
        filePath: path,
      });
      expect(element.props.html).toBe('<h1 id="legacy">Legacy body</h1>');
      expect(mocks.renderMdxNote).not.toHaveBeenCalled();
      expect(mocks.isMdxRenderingEnabled).not.toHaveBeenCalled();
    },
  );

  it("keeps .mdx with a v2-looking header on the configured current MDX route", async () => {
    const source = "<H! -- FLAGS\n--H>\n# Existing MDX";
    mocks.servePublicContent.mockResolvedValue(response(source));
    mocks.isMdxRenderingEnabled.mockResolvedValue(true);

    const element = await ReadPage(routeParams("NOTES/lesson.mdx"));

    expect(element.type).toBe(NextMarkdownReader);
    expect(mocks.parseMonolithicNote).not.toHaveBeenCalled();
    expect(mocks.renderNote).not.toHaveBeenCalled();
    expect(mocks.renderMdxNote).toHaveBeenCalledWith(source, {
      owner,
      repository,
      branch,
      filePath: "NOTES/lesson.mdx",
    });
    expect(element.props.html).toBe('<h1 id="mdx">MDX runtime</h1>');
    expect(element.props.backHref).toBe("/science");
  });

  it("passes ordinary Markdown through the same rendering call and preserves its HTML", async () => {
    const source = "Ordinary **Markdown** remains unchanged.";
    const output = {
      html: "<p>Ordinary <strong>Markdown</strong> remains unchanged.</p>",
      searchIndex: [],
      tree: [],
      figures: [],
    };
    mocks.servePublicContent.mockResolvedValue(response(source));
    mocks.renderNote.mockReturnValue(output);

    const element = await ReadPage(routeParams("NOTES/ordinary.md"));

    expect(mocks.renderNote).toHaveBeenCalledWith(source, expect.objectContaining({
      filePath: "NOTES/ordinary.md",
    }));
    expect(element.type).toBe(NextMarkdownReader);
    expect(element.props.html).toBe(output.html);
  });
});
