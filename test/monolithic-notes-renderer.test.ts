import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/components/next-markdown-reader", () => ({
  NextMarkdownReader: ({
    html,
    tree,
  }: {
    html: string;
    tree: Array<{ id: string; title: string }>;
  }) => createElement(
    "article",
    { className: "next-reader-content", "data-sections": tree.map(({ id }) => id).join(",") },
    createElement("div", {
      className: "markdown-content",
      dangerouslySetInnerHTML: { __html: html },
    }),
  ),
}));

import { MonolithicNoteRenderer } from "../src/components/monolithic-notes/monolithic-note-renderer";
import { parseMonolithicNote } from "../src/lib/monolithic-notes/parser";

const readerProps = {
  backHref: "/science",
  file: {
    owner: "notebook-owner",
    repository: "study-notes",
    branch: "main",
    path: "NOTES/CHAPTER/lesson.md",
    fileName: "lesson.md",
    fileSha: "",
  },
  readerFontClassName: "",
  sourceInfo: {
    owner: "notebook-owner",
    repository: "study-notes",
    branch: "main",
    filePath: "NOTES/CHAPTER/lesson.md",
  },
};

function sourceWithFlags(flags: string[], body: string): string {
  return ["<H! -- FLAGS", ...flags, "--H>", body].join("\n");
}

function renderV2(source: string): string {
  const parsed = parseMonolithicNote(source);
  expect(parsed.mode).toBe("v2");
  return renderToStaticMarkup(createElement(
    MonolithicNoteRenderer,
    { ...readerProps, parsed },
  ));
}

function sectionMarkup(markup: string, id: string): string {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return markup.match(new RegExp(`<section\\b[^>]*data-id="${escapedId}"[^>]*>[\\s\\S]*?<\\/section>`))?.[0] ?? "";
}

function spanContentByClass(markup: string, className: string): string {
  const opening = new RegExp(`<span\\b(?=[^>]*class="[^"]*${className}[^"]*")[^>]*>`).exec(markup);
  if (!opening) return "";

  const contentStart = opening.index + opening[0].length;
  const spanTags = /<\/?span\b[^>]*>/g;
  spanTags.lastIndex = contentStart;
  let depth = 1;
  for (let tag = spanTags.exec(markup); tag; tag = spanTags.exec(markup)) {
    if (tag[0].startsWith("</")) depth -= 1;
    else if (!tag[0].endsWith("/>")) depth += 1;
    if (depth === 0) return markup.slice(contentStart, tag.index);
  }
  return "";
}

describe("MonolithicNoteRenderer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the reader summaries next to the correct numbered, starred, and repeated headings", () => {
    const markup = renderV2(sourceWithFlags(
      ["@EnableSummaryParsing"],
      [
        "## 2. Repeated heading ⭐",
        "<S! -- SUMMARY",
        "First section summary.",
        "--S>",
        "Body one.",
        "## 2. Repeated heading ⭐",
        "<S! -- SUMMARY",
        "Second section summary.",
        "--S>",
        "Body two.",
        "### 2.1 Numbered child ⭐⭐",
        "<S! -- SUMMARY",
        "Child section summary.",
        "--S>",
        "Child body.",
      ].join("\n"),
    ));

    const repeatedHeadingIds = [...markup.matchAll(/<h2\b[^>]*id="([^"]+)"/g)]
      .map(([, id]) => id);
    const readerMarkup = markup.slice(markup.indexOf("<article"));
    expect(repeatedHeadingIds).toHaveLength(2);
    expect(new Set(repeatedHeadingIds).size).toBe(2);
    expect(markup).toContain('id="2-1-numbered-child"');
    const firstHeading = readerMarkup.indexOf("<h2");
    const secondHeading = readerMarkup.indexOf("<h2", firstHeading + 1);
    const childHeading = readerMarkup.indexOf("<h3");
    expect(readerMarkup.indexOf("First section summary.")).toBeGreaterThan(firstHeading);
    expect(readerMarkup.indexOf("First section summary.")).toBeLessThan(secondHeading);
    expect(readerMarkup.indexOf("Second section summary.")).toBeGreaterThan(secondHeading);
    expect(readerMarkup.indexOf("Second section summary.")).toBeLessThan(childHeading);
    expect(readerMarkup.indexOf("Child section summary.")).toBeGreaterThan(childHeading);
    expect(sectionMarkup(readerMarkup, "2-1-numbered-child")).toContain("Child section summary.");
  });

  it("shows each repeated heading's own summary in its condensed outline entry", () => {
    const markup = renderV2(sourceWithFlags(
      ["@EnableSummaryParsing"],
      [
        "## 2. Repeated heading",
        "<S! -- SUMMARY",
        "First section summary.",
        "--S>",
        "## 2. Repeated heading",
        "<S! -- SUMMARY",
        "Second section summary.",
        "--S>",
      ].join("\n"),
    ));
    const condensed = markup.match(/<nav aria-label="Condensed note outline">([\s\S]*?)<\/nav>/)?.[1] ?? "";
    const firstEntry = condensed.match(/<li\b[^>]*><a href="#2-repeated-heading"[\s\S]*?<\/li>/)?.[0] ?? "";

    expect(firstEntry).toContain("First section summary.");
    expect(firstEntry).not.toContain("Second section summary.");
    expect(condensed.match(/href="#2-repeated-heading"/g)).toHaveLength(2);
  });

  it("renders allowed summary Markdown and math as formatted markup rather than source syntax", () => {
    const markup = renderV2(sourceWithFlags(
      ["@EnableSummaryParsing", "@EnableMathJaxRendering"],
      [
        "## Summary formatting",
        "<S! -- SUMMARY",
        "**bold summary** with [a link](https://example.test/summary) and $x^2$.",
        "--S>",
        "Body.",
      ].join("\n"),
    ));

    const readerMarkup = markup.slice(markup.indexOf("<article"));
    expect(readerMarkup).toContain("<strong>bold summary</strong>");
    expect(readerMarkup).toContain('<a href="https://example.test/summary">a link</a>');
    expect(readerMarkup).toContain('class="katex"');
    expect(readerMarkup).not.toContain("**bold summary**");
    expect(readerMarkup).not.toContain("[a link](https://example.test/summary)");
  });

  it("renders summary Markdown and math in the condensed outline instead of source syntax", () => {
    const markup = renderV2(sourceWithFlags(
      ["@EnableSummaryParsing", "@EnableMathJaxRendering"],
      [
        "## Summary formatting",
        "<S! -- SUMMARY",
        "**bold summary** with [a link](https://example.test/summary) and $x^2$.",
        "--S>",
      ].join("\n"),
    ));
    const condensed = markup.match(/<nav aria-label="Condensed note outline">([\s\S]*?)<\/nav>/)?.[1] ?? "";

    expect(condensed).toContain("<strong>bold summary</strong>");
    expect(condensed).toContain('<a href="https://example.test/summary">a link</a>');
    expect(condensed).toContain('class="katex"');
    expect(condensed).not.toContain("**bold summary**");
    expect(condensed).not.toContain("[a link](https://example.test/summary)");
  });

  it("preserves Markdown, links, and math in glossary definitions rendered in tooltips", () => {
    const markup = renderV2(sourceWithFlags(
      ["@EnableGlossaryParsing", "@EnableMathJaxRendering"],
      [
        "A force causes work.",
        "<G! -- GLOSSARY",
        "Work ==> **energy transfer** via [force](https://example.test/force), measured as $F d$.",
        "--G>",
      ].join("\n"),
    ));

    const tooltip = spanContentByClass(markup, "glossaryDefinition");
    expect(tooltip).toContain("<strong>energy transfer</strong>");
    expect(tooltip).toContain('<a href="https://example.test/force">force</a>');
    expect(tooltip).toContain('class="katex"');
    expect(tooltip).not.toContain("**energy transfer**");
    expect(tooltip).not.toContain("[force](https://example.test/force)");
  });

  it("escapes untrusted summary and glossary HTML instead of inserting executable elements", () => {
    const markup = renderV2(sourceWithFlags(
      ["@EnableSummaryParsing", "@EnableGlossaryParsing"],
      [
        "## Safe content",
        "<S! -- SUMMARY",
        '<img src=x onerror="alert(1)"> summary',
        "--S>",
        "Work appears.",
        "<G! -- GLOSSARY",
        'Work ==> <img src=x onerror="alert(2)">',
        "--G>",
      ].join("\n"),
    ));

    expect(markup).not.toMatch(/<img\b/i);
    expect(markup).not.toMatch(/<script\b/i);
    expect(markup).toContain("&lt;img src=x onerror=");
    expect(markup).toContain("&gt; summary");
    expect(markup).toContain("Definition: &lt;img src=x onerror=");
  });

  it("renders disabled math as plain text and disabled diagram fences as inert code", () => {
    const markup = renderV2(sourceWithFlags(
      [
        "@DisableMathJaxRendering",
        "@DisableMermaidRendering",
        "@DisableTikzJaxRendering",
        "@DisableDesmosRendering",
      ],
      [
        "Inline $x^2$ and \\(y+1\\).",
        "",
        "```mermaid",
        "graph TD; A-->B;",
        "```",
        "",
        "~~~tikz",
        "\\draw (0,0) -- (1,1);",
        "~~~",
        "",
        "```desmos",
        "y=x^2",
        "```",
      ].join("\n"),
    ));

    expect(markup).not.toContain('class="katex');
    expect(markup).toContain("$x^2$");
    expect(markup).toContain("\\(y+1\\)");
    expect(markup).toContain('<code class="language-text">graph TD; A--&gt;B;');
    expect(markup).toContain('<code class="language-text">\\draw (0,0) -- (1,1);');
    expect(markup).toContain('<code class="language-text">y=x^2');
    expect(markup).not.toContain("obsidian-mermaid");
    expect(markup).not.toContain("tikz-wrapper");
    expect(markup).not.toContain("obsidian-desmos");
    expect(markup).not.toContain("<script");
  });

  it("does not create feature placeholders unless an enabled matching diagram fence exists", () => {
    const withoutDiagrams = renderV2(sourceWithFlags(
      ["@EnableTikzJaxRendering", "@EnableDesmosRendering"],
      "## No diagrams\nJust ordinary text.",
    ));
    expect(withoutDiagrams).not.toContain("tikz-wrapper");
    expect(withoutDiagrams).not.toContain("obsidian-mermaid");
    expect(withoutDiagrams).not.toContain("obsidian-desmos");
    expect(withoutDiagrams).not.toContain("desmos-loading");
    expect(withoutDiagrams).not.toContain("<script");

    for (const feature of [
      { flag: "@EnableMermaidRendering", fence: "```mermaid\ngraph TD; A-->B;\n```", placeholder: "obsidian-mermaid" },
      { flag: "@EnableTikzJaxRendering", fence: "```tikz\n\\\\draw (0,0) -- (1,1);\n```", placeholder: "tikz-wrapper" },
      { flag: "@EnableDesmosRendering", fence: "```desmos\ny=x^2\n```", placeholder: "obsidian-desmos" },
    ]) {
      const withEnabledDiagram = renderV2(sourceWithFlags([feature.flag], feature.fence));
      expect(withEnabledDiagram).toContain(feature.placeholder);
    }
  });

  it("keeps relative links and media on the existing public routes", () => {
    const markup = renderV2(sourceWithFlags(
      [],
      "[Diagram](../images/diagram.png)\n\n![Graph](./graph.svg)",
    ));

    expect(markup).toContain(
      "/api/media?owner=notebook-owner&amp;repo=study-notes&amp;path=NOTES%2Fimages%2Fdiagram.png",
    );
    expect(markup).toContain(
      "/api/media?owner=notebook-owner&amp;repo=study-notes&amp;path=NOTES%2FCHAPTER%2Fgraph.svg",
    );
  });

  it("exposes one condensed outline with section summaries and does not render a duplicate heading list", () => {
    const markup = renderV2(sourceWithFlags(
      ["@EnableSummaryParsing"],
      [
        "## First topic",
        "<S! -- SUMMARY",
        "Summary one.",
        "--S>",
        "Body one.",
        "## Second topic",
        "<S! -- SUMMARY",
        "Summary two.",
        "--S>",
        "Body two.",
      ].join("\n"),
    ));
    const condensed = markup.match(/<nav aria-label="Condensed note outline">([\s\S]*?)<\/nav>/)?.[1] ?? "";
    const outlineLinks = condensed.match(/<a\b[^>]*href="#[^"]+"[^>]*>/g) ?? [];

    expect(outlineLinks).toHaveLength(2);
    expect(condensed).toContain("Summary one.");
    expect(condensed).toContain("Summary two.");
    expect(condensed).toContain("First topic");
    expect(condensed).toContain("Second topic");
    expect(markup.match(/aria-label="Condensed note outline"/g)).toHaveLength(1);
    expect(markup.match(/<h2\b/g)).toHaveLength(2);
  });
});
