import { describe, expect, it } from "vitest";

import type { MonolithicNoteGlossaryEntry } from "../src/lib/monolithic-notes/parser";
import { overlayMonolithicNoteGlossary } from "../src/lib/monolithic-notes/overlay";

const entry = (
  term: string,
  aliases: string[] = [],
  definition = `${term} definition`,
): MonolithicNoteGlossaryEntry => ({ term, aliases, definition });

function glossaryMatches(source: string, glossary: MonolithicNoteGlossaryEntry[]) {
  return overlayMonolithicNoteGlossary(source, glossary).filter((segment) => segment.type === "glossary");
}

function expectLosslessSegments(source: string, segments: ReturnType<typeof overlayMonolithicNoteGlossary>) {
  let offset = 0;

  for (const segment of segments) {
    expect(segment.start).toBe(offset);
    expect(segment.end).toBeGreaterThanOrEqual(segment.start);
    expect(segment.text).toBe(source.slice(segment.start, segment.end));
    offset = segment.end;
  }

  expect(offset).toBe(source.length);
  expect(segments.map(({ text }) => text).join("")).toBe(source);
}

describe("overlayMonolithicNoteGlossary", () => {
  it("matches canonical terms and aliases case-insensitively", () => {
    const source = [
      "## Canonical",
      "wOrK happens here.",
      "## Alias",
      "lAbOr happens here.",
    ].join("\n");
    const matches = glossaryMatches(source, [entry("Work", ["Labor"])]);

    expect(matches.map(({ text, displayText, matchedName, term }) => ({
      text,
      displayText,
      matchedName,
      term,
    }))).toEqual([
      { text: "wOrK", displayText: "wOrK", matchedName: "Work", term: "Work" },
      { text: "lAbOr", displayText: "lAbOr", matchedName: "Labor", term: "Work" },
    ]);
  });

  it("matches only whole words and allows simple s/es plural forms", () => {
    const source = [
      "## Cat",
      "catastrophe cat_1 cat2 cats",
      "## Box",
      "boxcar toolbox boxes",
    ].join("\n");
    const matches = glossaryMatches(source, [entry("cat"), entry("box")]);

    expect(matches.map(({ term, text }) => ({ term, text }))).toEqual([
      { term: "cat", text: "cats" },
      { term: "box", text: "boxes" },
    ]);
  });

  it("selects the longest match and permits only the first automatic match per ## section", () => {
    const source = [
      "## First",
      "Work-Energy Theorem beats Work. Momentum appears once; Momentum again.",
      "### Subsection",
      "Momentum here is still in the first section.",
      "## Second",
      "Work-Energy Theorem and Momentum both match again.",
    ].join("\n");
    const matches = glossaryMatches(source, [
      entry("Work"),
      entry("Work-Energy Theorem"),
      entry("Momentum"),
    ]);

    expect(matches.map(({ term, text }) => ({ term, text }))).toEqual([
      { term: "Work-Energy Theorem", text: "Work-Energy Theorem" },
      { term: "Work", text: "Work" },
      { term: "Momentum", text: "Momentum" },
      { term: "Work-Energy Theorem", text: "Work-Energy Theorem" },
      { term: "Momentum", text: "Momentum" },
    ]);
  });

  it("allows a forced alias after the first automatic occurrence and includes its delimiters in the range", () => {
    const source = "Work first, then [[lAbOr]], then Work again.";
    const matches = glossaryMatches(source, [entry("Work", ["Labor"])]);

    expect(matches.map(({ text, displayText, matchedName, forced }) => ({
      text,
      displayText,
      matchedName,
      forced,
    }))).toEqual([
      { text: "Work", displayText: "Work", matchedName: "Work", forced: false },
      { text: "[[lAbOr]]", displayText: "lAbOr", matchedName: "Labor", forced: true },
    ]);
    expectLosslessSegments(source, overlayMonolithicNoteGlossary(source, [entry("Work", ["Labor"])]));
  });

  it("leaves ambiguous aliases untouched, including forced references, while matching unambiguous canonical terms", () => {
    const source = "Energy, [[Energy]], Potential, and Kinetic.";
    const matches = glossaryMatches(source, [
      entry("Potential", ["Energy"]),
      entry("Kinetic", ["Energy"]),
    ]);

    expect(matches.map(({ term, text, forced }) => ({ term, text, forced }))).toEqual([
      { term: "Potential", text: "Potential", forced: false },
      { term: "Kinetic", text: "Kinetic", forced: false },
    ]);
  });

  it("does not overlay headings, links, code, tables, math, diagrams, summaries, or glossary definitions", () => {
    const source = [
      "# HeadingTerm",
      "",
      "A [LinkTerm](https://example.test/CodeTerm) and VisibleTerm remain in this paragraph.",
      "",
      "`InlineCodeTerm`",
      "",
      "```js",
      "FencedCodeTerm",
      "```",
      "",
      "| Column |",
      "| --- |",
      "| TableTerm |",
      "",
      "Inline math: $InlineDollarTerm$.",
      "$$",
      "DisplayDollarTerm",
      "$$",
      "\\(ParenMathTerm\\) and \\[",
      "BracketMathTerm",
      "\\]",
      "",
      "```mermaid",
      "MermaidTerm",
      "```",
      "~~~tikz",
      "TikzTerm",
      "~~~",
      "```desmos",
      "DesmosTerm",
      "```",
      "",
      "<S! -- SUMMARY",
      "SummaryTerm",
      "--S>",
      "",
      "<G! -- GLOSSARY",
      "DefinitionTerm ==> DefinitionTerm is explained here.",
      "--G>",
    ].join("\n");
    const terms = [
      "HeadingTerm",
      "LinkTerm",
      "CodeTerm",
      "InlineCodeTerm",
      "FencedCodeTerm",
      "TableTerm",
      "InlineDollarTerm",
      "DisplayDollarTerm",
      "ParenMathTerm",
      "BracketMathTerm",
      "MermaidTerm",
      "TikzTerm",
      "DesmosTerm",
      "SummaryTerm",
      "DefinitionTerm",
      "VisibleTerm",
    ];

    expect(glossaryMatches(source, terms.map((term) => entry(term)))
      .map(({ term, text }) => ({ term, text }))).toEqual([
      { term: "VisibleTerm", text: "VisibleTerm" },
    ]);
  });

  it("preserves source spans and reports exact UTF-16 offsets for automatic and forced matches", () => {
    const source = "🪐 Work; then [[power]]!";
    const glossary = [entry("Work"), entry("Power")];
    const segments = overlayMonolithicNoteGlossary(source, glossary);
    const matches = segments.filter((segment) => segment.type === "glossary");

    expect(matches.map(({ start, end, text, term, forced }) => ({
      start,
      end,
      text,
      term,
      forced,
    }))).toEqual([
      {
        start: source.indexOf("Work"),
        end: source.indexOf("Work") + "Work".length,
        text: "Work",
        term: "Work",
        forced: false,
      },
      {
        start: source.indexOf("[[power]]"),
        end: source.indexOf("[[power]]") + "[[power]]".length,
        text: "[[power]]",
        term: "Power",
        forced: true,
      },
    ]);
    expect(source.indexOf("Work")).toBe(3);
    expectLosslessSegments(source, segments);
  });

  it("returns exact identity segments when glossary overlay is disabled", () => {
    const source = "🪐 Work [[Work]]\r\nand untouched Markdown.";
    const segments = overlayMonolithicNoteGlossary(source, [entry("Work")], false);

    expect(segments).toEqual([
      { type: "text", start: 0, end: source.length, text: source },
    ]);
    expectLosslessSegments(source, segments);
    expect(overlayMonolithicNoteGlossary("", [entry("Work")], false)).toEqual([]);
  });

  it("masks an unclosed fence through end-of-source", () => {
    const source = [
      "Work outside.",
      "~~~tikz",
      "Work inside the unclosed fence.",
    ].join("\n");
    const matches = glossaryMatches(source, [entry("Work")]);

    expect(matches.map(({ text, start }) => ({ text, start }))).toEqual([
      { text: "Work", start: source.indexOf("Work outside") },
    ]);
  });

  it("handles nested summary blocks without overlaying their contents", () => {
    const source = [
      "## Summary",
      "<S! -- SUMMARY",
      "Work in the outer summary.",
      "<S! -- SUMMARY",
      "Work in the nested summary.",
      "--S>",
      "Work still in the outer summary.",
      "--S>",
      "Work after the summary.",
    ].join("\n");
    const matches = glossaryMatches(source, [entry("Work")]);

    expect(matches.map(({ text, start }) => ({ text, start }))).toEqual([
      { text: "Work", start: source.lastIndexOf("Work after") },
    ]);
  });
});
