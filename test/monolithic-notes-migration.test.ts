import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { migrateMonolithicNotes } from "../src/lib/monolithic-notes/migrate";
import { parseMonolithicNote } from "../src/lib/monolithic-notes/parser";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tsxCli = resolve(repositoryRoot, "node_modules/tsx/dist/cli.mjs");
const migrationCli = resolve(repositoryRoot, "scripts/migrate-monolithic-notes.ts");
const temporaryDirectories: string[] = [];

function makeTempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "monolithic-notes-migration-"));
  temporaryDirectories.push(directory);
  return directory;
}

function runMigrationCli(args: string[]) {
  return spawnSync(process.execPath, [tsxCli, migrationCli, ...args], {
    cwd: repositoryRoot,
    encoding: "utf8",
    timeout: 20_000,
  });
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("migrateMonolithicNotes", () => {
  it("preserves NOTES bytes, maps numbered/starred headings one-to-one, and reports unresolved headings", () => {
    const notes = [
      "# Chapter 07",
      "Preface contains $x^2$ and refers to § 2.",
      "",
      "## 2.1 Work ⭐",
      "Original work text.",
      "```mermaid",
      "graph TD",
      "A-->B",
      "```",
      "",
      "### 2.1.1 Power ⭐⭐",
      "Power body.",
      "~~~tikz",
      "\\draw (0,0) -- (1,1);",
      "~~~",
      "",
      "## 3 Force",
      "First force section.",
      "",
      "## 4 Force ⭐",
      "Second force section.",
      "",
      "```desmos3d",
      "surface = x + y",
      "```",
    ].join("\r\n");
    const cnotes = [
      "## 2.1. Work ⭐⭐⭐",
      "",
      "Work summary.",
      "",
      "### 2.1.1 Power ⭐",
      "Power summary; see § 5.",
      "",
      "## 90 Unmatched",
      "This heading has no target.",
      "",
      "## 3 Force",
      "This title has two candidate targets.",
      "",
      "## Work ⭐",
      "This duplicate must not be guessed onto a second target.",
    ].join("\n");
    const glossary = [
      "# Glossary source heading",
      "",
      "Work | Labour ==> Force component along displacement.",
      "  Additional definition detail.",
      "Work ==> Duplicate canonical term.",
      `Momentum ==> ${"M".repeat(220)}`,
      "Power ==> Rate of doing work.",
      "See § 3 for glossary context.",
      "Unstructured glossary note is retained.",
    ].join("\n");

    const result = migrateMonolithicNotes({
      notes,
      cnotes,
      glossary,
      identifiers: { notes: "chapter-NOTES.md", cnotes: "chapter-CNOTES.md", glossary: "chapter-GLOSSARY.md" },
    });
    const parsed = parseMonolithicNote(result.markdown);

    expect(parsed.mode).toBe("v2");
    expect(parsed.cleanMarkdown.startsWith(notes)).toBe(true);
    expect(result.report.notesBodyPreserved).toBe(true);
    expect(parsed.cleanMarkdown).toContain("## Additional glossary notes");
    expect(parsed.cleanMarkdown).toContain("Unstructured glossary note is retained.");

    expect(result.report.summaryMappings).toHaveLength(2);
    expect(result.report.summaryMappings.map(({ notesHeading }) => notesHeading.heading)).toEqual([
      "2.1 Work",
      "2.1.1 Power",
    ]);
    expect(parsed.summaries).toEqual([
      { headingId: "2-1-work", level: 2, text: "Work summary." },
      { headingId: "2-1-1-power", level: 3, text: "Power summary; see § 5." },
    ]);
    expect(result.report.unmatchedCnotesHeadings.map(({ heading, reason }) => [heading, reason])).toEqual([
      ["90 Unmatched", "no-match"],
      ["3 Force", "ambiguous"],
      ["Work", "already-mapped"],
    ]);
    expect(result.report.unmatchedCnotesHeadings.find(({ reason }) => reason === "ambiguous")?.candidates)
      .toEqual([
        { heading: "3 Force", line: 17, headingId: "3-force" },
        { heading: "4 Force", line: 20, headingId: "4-force" },
      ]);
    expect(result.report.duplicateCnotesHeadings).toEqual([
        { heading: "Work", line: 14, firstLine: 1 },
    ]);

    expect(parsed.glossary).toEqual([
      {
        term: "Work",
        aliases: ["Labour"],
        definition: "Force component along displacement.\nAdditional definition detail.",
      },
      { term: "Momentum", aliases: [], definition: "M".repeat(220) },
      { term: "Power", aliases: [], definition: "Rate of doing work." },
    ]);
    expect(result.report.glossaryEntries).toBe(3);
    expect(result.report.glossaryExtras.preserved).toBe(true);
    expect(result.report.glossaryExtras.lineCount).toBeGreaterThan(0);
    expect(result.report.duplicateGlossaryTerms).toEqual([
      { term: "Work", line: 5, firstLine: 3 },
    ]);
    expect(result.report.ambiguousGlossaryTerms).toEqual([
      { term: "Work", line: 5, firstLine: 3 },
    ]);
    expect(result.report.overlongDefinitions).toEqual([
      { term: "Momentum", length: 220, maximumLength: 200, line: 6 },
    ]);
    expect(result.report.sectionReferences.map(({ source }) => source)).toEqual([
      "notes",
      "cnotes",
      "glossary",
    ]);
    expect(result.report.sectionReferences.map(({ text }) => text)).toEqual([
      "Preface contains $x^2$ and refers to § 2.",
      "Power summary; see § 5.",
      "See § 3 for glossary context.",
    ]);
    expect(result.report.sourceIdentifiers).toEqual({
      notes: "chapter-NOTES.md",
      cnotes: "chapter-CNOTES.md",
      glossary: "chapter-GLOSSARY.md",
    });
  });

  it("sets feature flags from actual content, including the all-disabled case", () => {
    const contentful = migrateMonolithicNotes({
      notes: [
        "# Featureful",
        "$x$",
        "```mermaid",
        "graph TD",
        "```",
        "~~~tikz",
        "\\draw (0,0) -- (1,1);",
        "~~~",
        "```desmos",
        "y=x",
        "```",
        "## 1 Summary target",
      ].join("\n") + "\n",
      cnotes: "## 1 Summary target\nSummary.",
      glossary: "Term ==> Definition.",
    });
    const contentfulParsed = parseMonolithicNote(contentful.markdown);
    expect(contentful.report.flags).toEqual({
      mathjax: true,
      mermaid: true,
      summary: true,
      glossary: true,
      tikz: true,
      desmos: true,
    });
    expect(contentfulParsed.flags).toEqual(contentful.report.flags);

    const plain = migrateMonolithicNotes({
      notes: "# Plain note\nNo optional feature content.",
      cnotes: "",
      glossary: "",
    });
    expect(plain.report.flags).toEqual({
      mathjax: false,
      mermaid: false,
      summary: false,
      glossary: false,
      tikz: false,
      desmos: false,
    });
    expect(parseMonolithicNote(plain.markdown).flags).toEqual(plain.report.flags);
  });
});

describe("migrate-monolithic-notes CLI", () => {
  function createSources(directory: string) {
    const paths = {
      notes: join(directory, "input-NOTES.md"),
      cnotes: join(directory, "input-CNOTES.md"),
      glossary: join(directory, "input-GLOSSARY.md"),
      output: join(directory, "output.md"),
      report: join(directory, "report.json"),
    };
    writeFileSync(paths.notes, "# CLI fixture\n## 1. Heading\nBody.\n", "utf8");
    writeFileSync(paths.cnotes, "## 1 Heading\nSummary from CLI.\n", "utf8");
    writeFileSync(paths.glossary, "CLI term | Alias ==> Definition.\n", "utf8");
    return paths;
  }

  function cliArgs(paths: ReturnType<typeof createSources>) {
    return [
      "--notes", paths.notes,
      "--cnotes", paths.cnotes,
      "--glossary", paths.glossary,
      "--output", paths.output,
      "--report", paths.report,
    ];
  }

  it("uses explicit paths, preserves inputs, and writes a machine-readable report", () => {
    const directory = makeTempDirectory();
    const paths = createSources(directory);
    const originalInputs = [paths.notes, paths.cnotes, paths.glossary]
      .map((path) => readFileSync(path, "utf8"));

    const result = runMigrationCli(cliArgs(paths));

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(existsSync(paths.output)).toBe(true);
    expect(existsSync(paths.report)).toBe(true);
    expect([paths.notes, paths.cnotes, paths.glossary].map((path) => readFileSync(path, "utf8")))
      .toEqual(originalInputs);
    expect(parseMonolithicNote(readFileSync(paths.output, "utf8")).mode).toBe("v2");

    const report = JSON.parse(readFileSync(paths.report, "utf8"));
    expect(report).toEqual(expect.objectContaining({
      flags: expect.objectContaining({ summary: true, glossary: true }),
      summaryMappings: [
        expect.objectContaining({ cnotesHeading: "1 Heading" }),
      ],
      glossaryEntries: 1,
      notesBodyPreserved: true,
    }));
    expect(result.stdout).toContain(paths.output);
    expect(result.stdout).toContain(paths.report);
  });

  it("refuses existing destinations and input paths without changing their bytes", () => {
    const directory = makeTempDirectory();
    const paths = createSources(directory);
    writeFileSync(paths.output, "existing destination must remain unchanged\n", "utf8");

    const existingDestination = runMigrationCli(cliArgs(paths));

    expect(existingDestination.status).not.toBe(0);
    expect(existingDestination.stderr).toContain("output already exists");
    expect(readFileSync(paths.output, "utf8")).toBe("existing destination must remain unchanged\n");
    expect(existsSync(paths.report)).toBe(false);

    const inputContentsBefore = readFileSync(paths.notes, "utf8");
    const inputDestination = runMigrationCli([
      ...cliArgs({ ...paths, output: paths.notes }),
    ]);

    expect(inputDestination.status).not.toBe(0);
    expect(inputDestination.stderr).toContain("output resolves to an input file");
    expect(readFileSync(paths.notes, "utf8")).toBe(inputContentsBefore);
    expect(existsSync(paths.report)).toBe(false);
  }, 15_000);

  it("reports missing options, missing input files, and invalid output directories", () => {
    const directory = makeTempDirectory();
    const paths = createSources(directory);

    const missingOptions = runMigrationCli(["--notes", paths.notes]);
    expect(missingOptions.status).not.toBe(0);
    expect(missingOptions.stderr).toContain("Missing required options");

    const missingInput = runMigrationCli([
      ...cliArgs({ ...paths, notes: join(directory, "absent-NOTES.md") }),
    ]);
    expect(missingInput.status).not.toBe(0);
    expect(missingInput.stderr).toContain("NOTES input does not exist");

    const invalidOutputDirectory = runMigrationCli([
      ...cliArgs({ ...paths, output: join(directory, "absent-directory", "output.md") }),
    ]);
    expect(invalidOutputDirectory.status).not.toBe(0);
    expect(invalidOutputDirectory.stderr).toContain("output directory does not exist");
    expect(existsSync(paths.output)).toBe(false);
    expect(existsSync(paths.report)).toBe(false);
  }, 15_000);
});
