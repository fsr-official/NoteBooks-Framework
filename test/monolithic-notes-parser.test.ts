import { describe, expect, it } from "vitest";

import { parseMonolithicNote } from "../src/lib/monolithic-notes/parser";

const header = (directives: string[] = []) =>
  ["<H! -- FLAGS", ...directives, "--H>"].join("\n");

describe("parseMonolithicNote", () => {
  describe("legacy passthrough and header recognition", () => {
    it("returns legacy input byte-for-byte without extracting anything", () => {
      const source = "# Legacy notes\r\n\r\n## 1. Existing section ⭐\r\nText stays untouched.\r\n";
      const result = parseMonolithicNote(source);

      expect(result.mode).toBe("legacy");
      expect(result.cleanMarkdown).toBe(source);
      expect(result.summaries).toEqual([]);
      expect(result.glossary).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(result.flags).toEqual({
        mathjax: false,
        mermaid: false,
        summary: false,
        glossary: false,
        tikz: false,
        desmos: false,
      });
    });

    it.each([
      ["a leading blank line", "\n<H! -- FLAGS\n--H>\n# Note\n"],
      ["an indented opener", " <H! -- FLAGS\n--H>\n# Note\n"],
      ["a title before the opener", "# Note\n<H! -- FLAGS\n--H>\n"],
      ["an opener with extra text", "<H! -- FLAGS extra\n--H>\n# Note\n"],
    ])("does not recognize a header with %s", (_description, source) => {
      const result = parseMonolithicNote(source);

      expect(result.mode).toBe("legacy");
      expect(result.cleanMarkdown).toBe(source);
      expect(result.warnings).toEqual([]);
    });

    it("recognizes the exact header at the start of line one", () => {
      const source = `${header()}\n# Chapter\n`;

      expect(parseMonolithicNote(source).mode).toBe("v2");
    });

    it("treats a header without its terminator as legacy input", () => {
      const source = "<H! -- FLAGS\n@EnableSummaryParsing\n# This remains untouched\n";
      const result = parseMonolithicNote(source);

      expect(result.mode).toBe("legacy");
      expect(result.cleanMarkdown).toBe(source);
      expect(result.warnings).toEqual([]);
    });
  });

  describe("feature flags", () => {
    it("uses the documented defaults for all six features", () => {
      const result = parseMonolithicNote(`${header()}# Chapter\n`);

      expect(result.flags).toEqual({
        mathjax: true,
        mermaid: true,
        summary: false,
        glossary: false,
        tikz: false,
        desmos: false,
      });
    });

    it("applies explicit overrides and lets the last conflicting directive win", () => {
      const source = [
        "<H! -- FLAGS",
        "@DisableMathJaxRendering",
        "@EnableMathJaxRendering",
        "@DisableMermaidRendering",
        "@EnableSummaryParsing",
        "@EnableGlossaryParsing",
        "@EnableTikzJaxRendering",
        "@EnableDesmosRendering",
        "--H>",
        "# Chapter",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.flags).toEqual({
        mathjax: true,
        mermaid: false,
        summary: true,
        glossary: true,
        tikz: true,
        desmos: true,
      });
      expect(result.warnings.filter(({ code }) => code === "FLAG_CONFLICT")).toEqual([
        expect.objectContaining({ line: 3 }),
      ]);
    });

    it("warns for an unknown @ flag on its source line", () => {
      const source = [
        "<H! -- FLAGS",
        "@EnableMadeUpRendering",
        "--H>",
        "# Chapter",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.warnings).toContainEqual(
        expect.objectContaining({ line: 2, code: "FLAG_UNKNOWN" }),
      );
    });
  });

  describe("body extraction and summaries", () => {
    it("removes the header and recognized blocks while preserving surrounding body bytes", () => {
      const source = [
        "<H! -- FLAGS",
        "@EnableSummaryParsing",
        "@EnableGlossaryParsing",
        "--H>",
        "# Chapter 05",
        "",
        "## 3. Work Done by a Constant Force ⭐⭐",
        "",
        "<S! -- SUMMARY",
        "Work is force along displacement.",
        "--S>",
        "",
        "The original body remains here.",
        "",
        "<G! -- GLOSSARY",
        "Work ==> Force component along displacement.",
        "--G>",
        "",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.cleanMarkdown).toBe([
        "# Chapter 05",
        "",
        "## 3. Work Done by a Constant Force ⭐⭐",
        "",
        "",
        "The original body remains here.",
        "",
        "",
      ].join("\n"));
      expect(result.summaries).toEqual([
        {
          headingId: "3-work-done-by-a-constant-force",
          level: 2,
          text: "Work is force along displacement.",
        },
      ]);
      expect(result.glossary).toEqual([
        { term: "Work", aliases: [], definition: "Force component along displacement." },
      ]);
    });

    it("binds summaries to the nearest ## or ### heading and preserves numbering in IDs", () => {
      const source = [
        header(["@EnableSummaryParsing"]),
        "## 3. Work Done ⭐⭐",
        "",
        "<S! -- SUMMARY",
        "Section summary.",
        "--S>",
        "",
        "### 3.1 Force and Energy ⭐",
        "",
        "<S! -- SUMMARY",
        "Subsection summary.",
        "--S>",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.summaries).toEqual([
        { headingId: "3-work-done", level: 2, text: "Section summary." },
        { headingId: "3-1-force-and-energy", level: 3, text: "Subsection summary." },
      ]);
    });

    it("warns on a second summary for the same heading and keeps the first", () => {
      const source = [
        header(["@EnableSummaryParsing"]),
        "## 1. Heading",
        "<S! -- SUMMARY",
        "First summary.",
        "--S>",
        "<S! -- SUMMARY",
        "Second summary.",
        "--S>",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.summaries).toEqual([
        { headingId: "1-heading", level: 2, text: "First summary." },
      ]);
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ line: 8, code: "SUMMARY_DUPLICATE" }),
      );
    });

    it("warns when a summary is separated from headings by body text", () => {
      const source = [
        header(["@EnableSummaryParsing"]),
        "## 2. Heading",
        "This paragraph breaks heading binding.",
        "<S! -- SUMMARY",
        "Unbound summary.",
        "--S>",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.summaries).toEqual([]);
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ line: 6, code: "SUMMARY_NO_HEADING" }),
      );
    });
  });

  describe("glossary extraction", () => {
    it("parses aliases and indented definition continuations; duplicate terms are first-wins", () => {
      const source = [
        header(["@EnableGlossaryParsing"]),
        "# Chapter",
        "<G! -- GLOSSARY",
        "Work | Labor ==> Force component along displacement.",
        "  Further explanatory detail.",
        "work ==> A duplicate definition.",
        "Kinetic Energy | KE ==> Energy due to motion.",
        "--G>",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.glossary).toEqual([
        {
          term: "Work",
          aliases: ["Labor"],
          definition: "Force component along displacement.\nFurther explanatory detail.",
        },
        {
          term: "Kinetic Energy",
          aliases: ["KE"],
          definition: "Energy due to motion.",
        },
      ]);
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ line: 8, code: "GLOSSARY_DUPLICATE" }),
      );
    });

    it("warns and keeps the first glossary when a later glossary block appears", () => {
      const source = [
        header(["@EnableGlossaryParsing"]),
        "<G! -- GLOSSARY",
        "Term ==> First definition.",
        "--G>",
        "<G! -- GLOSSARY",
        "Other ==> Second block.",
        "--G>",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.glossary).toEqual([
        { term: "Term", aliases: [], definition: "First definition." },
      ]);
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ line: 7, code: "GLOSSARY_DUPLICATE_BLOCK" }),
      );
    });
  });

  describe("disabled, malformed, and unterminated blocks", () => {
    it("removes but ignores summary and glossary blocks when their flags are off", () => {
      const source = [
        header(),
        "## 1. Heading",
        "<S! -- SUMMARY",
        "Ignored summary.",
        "--S>",
        "<G! -- GLOSSARY",
        "Term ==> Ignored definition.",
        "--G>",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.cleanMarkdown).toBe("## 1. Heading\n");
      expect(result.summaries).toEqual([]);
      expect(result.glossary).toEqual([]);
      expect(result.warnings.filter(({ code }) => code === "FEATURE_DISABLED_CONTENT")).toEqual([
        expect.objectContaining({ line: 4 }),
        expect.objectContaining({ line: 7 }),
      ]);
    });

    it("preserves an unterminated summary source and reports its opener line", () => {
      const source = [
        header(["@EnableSummaryParsing"]),
        "## 1. Heading",
        "<S! -- SUMMARY",
        "Incomplete summary.",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.cleanMarkdown).toBe("## 1. Heading\n<S! -- SUMMARY\nIncomplete summary.");
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ line: 5, code: "SUMMARY_UNTERMINATED" }),
      );
    });

    it("preserves an unterminated glossary source and reports its opener line", () => {
      const source = [
        header(["@EnableGlossaryParsing"]),
        "# Chapter",
        "<G! -- GLOSSARY",
        "Term ==> Incomplete definition.",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.cleanMarkdown).toBe("# Chapter\n<G! -- GLOSSARY\nTerm ==> Incomplete definition.");
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ line: 5, code: "GLOSSARY_UNTERMINATED" }),
      );
    });
  });

  describe("feature diagnostics and diagram restrictions", () => {
    it("strips Mermaid, TikZ, and Desmos fences from summaries and reports their source lines", () => {
      const source = [
        header(["@EnableSummaryParsing"]),
        "## 1. Heading",
        "<S! -- SUMMARY",
        "Before diagrams.",
        "```mermaid",
        "graph TD",
        "```",
        "~~~tikz",
        "\\draw (0,0) -- (1,1);",
        "~~~",
        "```desmos",
        "y=x",
        "```",
        "After diagrams.",
        "--S>",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.summaries).toEqual([
        { headingId: "1-heading", level: 2, text: "Before diagrams.\nAfter diagrams." },
      ]);
      expect(result.warnings.filter(({ code }) => code === "DIAGRAM_FORBIDDEN_IN_BLOCK")).toEqual([
        expect.objectContaining({ line: 7 }),
        expect.objectContaining({ line: 10 }),
        expect.objectContaining({ line: 13 }),
      ]);
      expect(result.cleanMarkdown).toBe("## 1. Heading\n");
    });

    it("warns on enabled features with no matching content at the directive line", () => {
      const source = [
        "<H! -- FLAGS",
        "@EnableSummaryParsing",
        "@EnableGlossaryParsing",
        "--H>",
        "# Chapter",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.warnings.filter(({ code }) => code === "FEATURE_ENABLED_NO_CONTENT")).toEqual([
        expect.objectContaining({ line: 1, message: expect.stringContaining("mathjax") }),
        expect.objectContaining({ line: 1, message: expect.stringContaining("mermaid") }),
        expect.objectContaining({ line: 2, message: expect.stringContaining("summary") }),
        expect.objectContaining({ line: 3, message: expect.stringContaining("glossary") }),
      ]);
    });

    it("warns for disabled math content using the exact body line", () => {
      const source = [
        "<H! -- FLAGS",
        "@DisableMathJaxRendering",
        "@EnableSummaryParsing",
        "--H>",
        "## 1. Heading",
        "<S! -- SUMMARY",
        "Math is $x^2$.",
        "--S>",
      ].join("\n");
      const result = parseMonolithicNote(source);

      expect(result.warnings).toContainEqual(
        expect.objectContaining({ line: 7, code: "MATHJAX_DISABLED_DEPENDENCY" }),
      );
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ line: 7, code: "FEATURE_DISABLED_CONTENT" }),
      );
    });

    it("reports all warnings in source-line order", () => {
      const source = [
        "<H! -- FLAGS",
        "@EnableUnknownFeature",
        "@EnableSummaryParsing",
        "--H>",
        "## 1. Heading",
        "<S! -- SUMMARY",
        "One.",
        "--S>",
        "<S! -- SUMMARY",
        "Two.",
        "--S>",
      ].join("\n");
      const warnings = parseMonolithicNote(source).warnings;

      expect(warnings.map(({ line }) => line)).toEqual(
        [...warnings.map(({ line }) => line)].sort((left, right) => left - right),
      );
      expect(warnings).toContainEqual(expect.objectContaining({ line: 2, code: "FLAG_UNKNOWN" }));
      expect(warnings).toContainEqual(expect.objectContaining({ line: 9, code: "SUMMARY_DUPLICATE" }));
    });
  });
});
