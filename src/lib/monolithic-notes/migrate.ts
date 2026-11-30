import {
  parseMonolithicNote,
  type MonolithicNoteFlags,
  type MonolithicNoteGlossaryEntry,
  type MonolithicNoteParseResult,
  type MonolithicNoteSummary,
  type MonolithicNoteWarning,
} from "./parser";

export type MonolithicNoteMigrationSources = {
  notes: string;
  cnotes: string;
  glossary: string;
  identifiers?: Partial<Record<"notes" | "cnotes" | "glossary", string>>;
};

export type MonolithicNoteMigrationHeading = {
  heading: string;
  line: number;
  headingId: string;
};

export type MonolithicNoteUnmatchedCnotesHeading = {
  heading: string;
  line: number;
  reason: "no-match" | "ambiguous" | "already-mapped" | "empty-summary" | "cannot-preserve";
  candidates: MonolithicNoteMigrationHeading[];
};

export type MonolithicNoteMigrationGlossaryIssue = {
  term: string;
  line: number;
  firstLine: number;
};

export type MonolithicNoteSectionReference = {
  source: "notes" | "cnotes" | "glossary";
  line: number;
  text: string;
};

export type MonolithicNoteMigrationReport = {
  sourceIdentifiers: MonolithicNoteMigrationSources["identifiers"];
  flags: MonolithicNoteFlags;
  summaryMappings: Array<{
    cnotesHeading: string;
    cnotesLine: number;
    notesHeading: MonolithicNoteMigrationHeading;
  }>;
  unmatchedCnotesHeadings: MonolithicNoteUnmatchedCnotesHeading[];
  duplicateCnotesHeadings: Array<{
    heading: string;
    line: number;
    firstLine: number;
  }>;
  glossaryEntries: number;
  glossaryExtras: {
    preserved: boolean;
    lineCount: number;
  };
  duplicateGlossaryTerms: MonolithicNoteMigrationGlossaryIssue[];
  ambiguousGlossaryTerms: MonolithicNoteMigrationGlossaryIssue[];
  overlongDefinitions: Array<{
    term: string;
    length: number;
    maximumLength: number;
    line: number;
  }>;
  sectionReferences: MonolithicNoteSectionReference[];
  parserWarnings: MonolithicNoteWarning[];
  notesBodyPreserved: boolean;
};

export type MonolithicNoteMigrationResult = {
  markdown: string;
  report: MonolithicNoteMigrationReport;
};

const SUMMARY_START = "<S! -- SUMMARY";
const SUMMARY_END = "--S>";
const GLOSSARY_START = "<G! -- GLOSSARY";
const GLOSSARY_END = "--G>";
const TOOLTIP_DEFINITION_MAX_LENGTH = 200;

type SourceLine = {
  raw: string;
  text: string;
  start: number;
  end: number;
  line: number;
};

type Heading = MonolithicNoteMigrationHeading & {
  level: 2 | 3;
  start: number;
  end: number;
  hasLineEnding: boolean;
  normalizedTitle: string;
};

type CnotesSection = {
  heading: Heading;
  body: string;
};

type GlossaryLineEntry = {
  term: string;
  aliases: string[];
  definition: string;
  line: number;
  sourceLines: number[];
};

type ParsedGlossary = {
  entries: GlossaryLineEntry[];
  extras: SourceLine[];
  duplicateTerms: MonolithicNoteMigrationGlossaryIssue[];
  ambiguousTerms: MonolithicNoteMigrationGlossaryIssue[];
  overlongDefinitions: MonolithicNoteMigrationReport["overlongDefinitions"];
};

function splitLines(value: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let offset = 0;
  for (const raw of value.match(/[^\n]*(?:\n|$)/g) ?? []) {
    if (!raw) continue;
    const text = raw.replace(/\r?\n$/, "").replace(/\r$/, "");
    lines.push({ raw, text, start: offset, end: offset + raw.length, line: lines.length + 1 });
    offset += raw.length;
  }
  return lines;
}

function parseHeading(line: SourceLine): Pick<Heading, "heading" | "level" | "normalizedTitle"> | null {
  const match = line.text.match(/^\s{0,3}(#{2,3})[ \t]+(.+?)\s*#*\s*$/);
  if (!match) return null;

  const heading = match[2].replace(/⭐/gu, "").trim();
  return {
    heading,
    level: match[1].length as 2 | 3,
    normalizedTitle: normalizeHeadingTitle(heading),
  };
}

function normalizeHeadingTitle(value: string): string {
  return value
    .replace(/⭐/gu, "")
    .replace(/^\s*\d+(?:\.\d+)*\.?(?=\s|$)\s*/, "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

function headingId(value: string): string {
  const title = value.replace(/⭐/gu, "").trim();
  return title.toLowerCase().normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "") || "section";
}

function sourceHeadings(value: string): Heading[] {
  const headings: Heading[] = [];
  let fence: { marker: string; length: number } | null = null;

  for (const line of splitLines(value)) {
    const fenceMatch = line.text.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence.marker && fenceMatch[1].length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch) {
      fence = { marker: fenceMatch[1][0], length: fenceMatch[1].length };
      continue;
    }

    const parsed = parseHeading(line);
    if (!parsed) continue;
    headings.push({
      ...parsed,
      line: line.line,
      headingId: headingId(parsed.heading),
      start: line.start,
      end: line.end,
      hasLineEnding: /(?:\r\n|\n|\r)$/.test(line.raw),
    });
  }
  return headings;
}

function cnotesSections(value: string): CnotesSection[] {
  const lines = splitLines(value);
  const headings = sourceHeadings(value);
  return headings.map((heading, index) => {
    const nextHeading = headings[index + 1];
    const end = nextHeading?.start ?? value.length;
    return {
      heading,
      body: value.slice(heading.end, end).trim(),
    };
  }).filter((section) => lines.length > 0 && section.heading.normalizedTitle.length > 0);
}

function blockText(start: string, end: string, content: string, newline: string): string {
  const normalizedContent = content.replace(/\r\n|\r|\n/gu, newline);
  return `${start}${newline}${normalizedContent}${newline}${end}${newline}`;
}

function flagDirectives(flags: MonolithicNoteFlags): string[] {
  return [
    `${flags.mathjax ? "@Enable" : "@Disable"}MathJaxRendering`,
    `${flags.mermaid ? "@Enable" : "@Disable"}MermaidRendering`,
    `${flags.summary ? "@Enable" : "@Disable"}SummaryParsing`,
    `${flags.glossary ? "@Enable" : "@Disable"}GlossaryParsing`,
    `${flags.tikz ? "@Enable" : "@Disable"}TikzJaxRendering`,
    `${flags.desmos ? "@Enable" : "@Disable"}DesmosRendering`,
  ];
}

function hasFenceForFeature(text: string, feature: "mermaid" | "tikz" | "desmos"): boolean {
  const patterns: Record<typeof feature, RegExp> = {
    mermaid: /^\s{0,3}(?:`{3,}|~{3,})\s*mermaid\b/im,
    tikz: /^\s{0,3}(?:`{3,}|~{3,})\s*tikz\b/im,
    desmos: /^\s{0,3}(?:`{3,}|~{3,})\s*desmos(?:3d)?\b/im,
  };
  return patterns[feature].test(text);
}

function scanSectionReferences(
  source: "notes" | "cnotes" | "glossary",
  text: string,
): MonolithicNoteSectionReference[] {
  return splitLines(text)
    .filter((line) => line.text.includes("§"))
    .map((line) => ({ source, line: line.line, text: line.text }));
}

function parseGlossary(value: string): ParsedGlossary {
  const lines = splitLines(value);
  const entries: GlossaryLineEntry[] = [];
  const extras: SourceLine[] = [];
  const duplicateTerms: MonolithicNoteMigrationGlossaryIssue[] = [];
  const ambiguousTerms: MonolithicNoteMigrationGlossaryIssue[] = [];
  const overlongDefinitions: ParsedGlossary["overlongDefinitions"] = [];
  const claimedNames = new Map<string, { line: number; canonical: boolean }>();
  let lastAcceptedEntry: GlossaryLineEntry | null = null;

  for (const line of lines) {
    const trimmed = line.text.trim();
    const match = line.text.match(/^\s*(?:[-*+]\s+)?(.+?)\s*(?:==>|:|：)\s*(.*?)\s*$/u);
    if (match && !trimmed.startsWith("#")) {
      const rawNames = match[1].replace(/^\*\*|\*\*$/gu, "").split("|").map((name) =>
        name.trim().replace(/^\*\*|\*\*$/gu, ""),
      );
      const term = rawNames[0] ?? "";
      const aliases = rawNames.slice(1).filter(Boolean);
      const definition = match[2].trim();
      if (!term || !definition || rawNames.slice(1).some((name) => !name)) {
        extras.push(line);
        lastAcceptedEntry = null;
        continue;
      }

      const names = [term, ...aliases];
      const normalizedNames = names.map((name) => name.normalize("NFKC").toLowerCase());
      const conflicts = normalizedNames
        .map((name, index) => ({ name, index, previous: claimedNames.get(name) }))
        .filter(({ previous, name, index }) =>
          previous !== undefined || normalizedNames.indexOf(name) !== index,
        );
      if (conflicts.length > 0) {
        for (const conflict of conflicts) {
          const previous = conflict.previous ?? {
            line: line.line,
            canonical: conflict.index !== 0,
          };
          duplicateTerms.push({
            term: names[conflict.index],
            line: line.line,
            firstLine: previous.line,
          });
          if (conflict.index === 0 || previous.canonical) {
            ambiguousTerms.push({
              term: names[conflict.index],
              line: line.line,
              firstLine: previous.line,
            });
          }
        }
        extras.push(line);
        lastAcceptedEntry = null;
        continue;
      }

      const entry: GlossaryLineEntry = {
        term,
        aliases,
        definition,
        line: line.line,
        sourceLines: [line.line],
      };
      entries.push(entry);
      names.forEach((name, index) => {
        claimedNames.set(name.normalize("NFKC").toLowerCase(), {
          line: line.line,
          canonical: index === 0,
        });
      });
      lastAcceptedEntry = entry;
      continue;
    }

    if (/^\s+\S/u.test(line.text) && lastAcceptedEntry) {
      lastAcceptedEntry.definition += `\n${trimmed}`;
      lastAcceptedEntry.sourceLines.push(line.line);
      continue;
    }

    extras.push(line);
    if (trimmed) lastAcceptedEntry = null;
  }

  for (const entry of entries) {
    const length = entry.definition.length;
    if (length > TOOLTIP_DEFINITION_MAX_LENGTH) {
      overlongDefinitions.push({
        term: entry.term,
        length,
        maximumLength: TOOLTIP_DEFINITION_MAX_LENGTH,
        line: entry.line,
      });
    }
  }

  return { entries, extras, duplicateTerms, ambiguousTerms, overlongDefinitions };
}

function glossaryBlock(entries: GlossaryLineEntry[], newline: string): string | null {
  if (entries.length === 0) return null;
  const content = entries.map((entry) => {
    const head = `${entry.term}${entry.aliases.map((alias) => ` | ${alias}`).join("")} ==> ${entry.definition.split("\n")[0]}`;
    return [head, ...entry.definition.split("\n").slice(1).map((continuation) => `  ${continuation}`)].join(newline);
  }).join(newline);
  return blockText(GLOSSARY_START, GLOSSARY_END, content, newline);
}

function appendGlossaryExtras(
  markdown: string,
  extras: SourceLine[],
  newline: string,
): { markdown: string; lineCount: number } {
  const extraText = extras.map(({ raw }) => raw).join("");
  if (!extraText.trim()) return { markdown, lineCount: 0 };

  const separator = markdown.length === 0
    ? ""
    : markdown.endsWith("\n") || markdown.endsWith("\r")
      ? newline
      : newline + newline;
  const content = extraText.endsWith("\n") || extraText.endsWith("\r")
    ? extraText
    : `${extraText}${newline}`;
  return {
    markdown: `${markdown}${separator}## Additional glossary notes${newline}${content}`,
    lineCount: extras.length,
  };
}

function insertAtOffsets(source: string, insertions: Array<{ offset: number; text: string }>): string {
  return insertions
    .sort((left, right) => right.offset - left.offset)
    .reduce((output, insertion) =>
      `${output.slice(0, insertion.offset)}${insertion.text}${output.slice(insertion.offset)}`,
    source);
}

function equalSummaries(
  actual: MonolithicNoteSummary[],
  expected: Array<{ heading: Heading; text: string }>,
): boolean {
  if (actual.length !== expected.length) return false;
  return [...expected].sort((left, right) => left.heading.start - right.heading.start)
    .every(({ heading, text }, index) =>
      actual[index]?.headingId === heading.headingId
        && actual[index]?.level === heading.level
        && actual[index]?.text === text.trim(),
    );
}

function equalGlossary(
  actual: MonolithicNoteGlossaryEntry[],
  expected: MonolithicNoteGlossaryEntry[],
): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function parserResult(markdown: string): MonolithicNoteParseResult {
  return parseMonolithicNote(markdown);
}

/**
 * Converts explicit NOTES, CNOTES, and GLOSSARY text into a parser-validated v2 note.
 * The supplied NOTES text is retained verbatim as the prefix of parser-cleaned Markdown.
 */
export function migrateMonolithicNotes(
  sources: MonolithicNoteMigrationSources,
): MonolithicNoteMigrationResult {
  const notesLines = splitLines(sources.notes);
  const newline = sources.notes.match(/\r\n|\n|\r/u)?.[0] ?? "\n";
  const notesHeadings = sourceHeadings(sources.notes);
  const sections = cnotesSections(sources.cnotes);
  const glossary = parseGlossary(sources.glossary);
  const candidatesByTitle = new Map<string, Heading[]>();
  for (const heading of notesHeadings) {
    const matches = candidatesByTitle.get(heading.normalizedTitle) ?? [];
    matches.push(heading);
    candidatesByTitle.set(heading.normalizedTitle, matches);
  }

  const unmatchedCnotesHeadings: MonolithicNoteUnmatchedCnotesHeading[] = [];
  const duplicateCnotesHeadings: MonolithicNoteMigrationReport["duplicateCnotesHeadings"] = [];
  const summaryMappings: MonolithicNoteMigrationReport["summaryMappings"] = [];
  const mappedNotesHeadings = new Set<number>();
  const seenCnotesTitles = new Map<string, number>();
  const insertions: Array<{ offset: number; text: string }> = [];
  const expectedSummaries: Array<{ heading: Heading; text: string }> = [];

  for (const section of sections) {
    const cnotesTitle = section.heading.normalizedTitle;
    const firstLine = seenCnotesTitles.get(cnotesTitle);
    if (firstLine !== undefined) {
      duplicateCnotesHeadings.push({
        heading: section.heading.heading,
        line: section.heading.line,
        firstLine,
      });
    } else {
      seenCnotesTitles.set(cnotesTitle, section.heading.line);
    }

    const candidates = candidatesByTitle.get(cnotesTitle) ?? [];
    if (candidates.length === 0) {
      unmatchedCnotesHeadings.push({
        heading: section.heading.heading,
        line: section.heading.line,
        reason: "no-match",
        candidates: [],
      });
      continue;
    }
    if (candidates.length > 1) {
      unmatchedCnotesHeadings.push({
        heading: section.heading.heading,
        line: section.heading.line,
        reason: "ambiguous",
        candidates: candidates.map(({ heading, line, headingId: id }) => ({ heading, line, headingId: id })),
      });
      continue;
    }

    const target = candidates[0];
    if (mappedNotesHeadings.has(target.start)) {
      unmatchedCnotesHeadings.push({
        heading: section.heading.heading,
        line: section.heading.line,
        reason: "already-mapped",
        candidates: [{ heading: target.heading, line: target.line, headingId: target.headingId }],
      });
      continue;
    }
    if (!section.body) {
      unmatchedCnotesHeadings.push({
        heading: section.heading.heading,
        line: section.heading.line,
        reason: "empty-summary",
        candidates: [{ heading: target.heading, line: target.line, headingId: target.headingId }],
      });
      continue;
    }
    if (!target.hasLineEnding) {
      unmatchedCnotesHeadings.push({
        heading: section.heading.heading,
        line: section.heading.line,
        reason: "cannot-preserve",
        candidates: [{ heading: target.heading, line: target.line, headingId: target.headingId }],
      });
      continue;
    }

    const summary = section.body.replace(/\r\n|\r|\n/gu, newline);
    mappedNotesHeadings.add(target.start);
    expectedSummaries.push({ heading: target, text: summary });
    summaryMappings.push({
      cnotesHeading: section.heading.heading,
      cnotesLine: section.heading.line,
      notesHeading: {
        heading: target.heading,
        line: target.line,
        headingId: target.headingId,
      },
    });
    insertions.push({
      offset: target.end,
      text: blockText(SUMMARY_START, SUMMARY_END, summary, newline),
    });
  }

  const glossaryText = glossaryBlock(glossary.entries, newline);
  let glossaryInsertion: { offset: number; text: string } | null = null;
  if (glossaryText) {
    const chapterTitle = notesLines.find((line) => /^ {0,3}#(?!#)[ \t]+\S/u.test(line.text));
    if (chapterTitle?.raw.match(/(?:\r\n|\n|\r)$/u)) {
      glossaryInsertion = { offset: chapterTitle.end, text: glossaryText };
    } else {
      glossaryInsertion = { offset: 0, text: glossaryText };
    }
    insertions.push(glossaryInsertion);
  }

  const noteBodyWithBlocks = insertAtOffsets(sources.notes, insertions);
  const extras = appendGlossaryExtras(noteBodyWithBlocks, glossary.extras, newline);
  const hasSummary = expectedSummaries.length > 0;
  const hasGlossary = glossary.entries.length > 0;
  const allContent = [
    sources.notes,
    ...expectedSummaries.map(({ text }) => text),
    ...glossary.entries.map(({ definition }) => definition),
    glossary.extras.map(({ text }) => text).join("\n"),
  ].join("\n");
  const flags: MonolithicNoteFlags = {
    mathjax: allContent.includes("$"),
    mermaid: hasFenceForFeature(allContent, "mermaid"),
    summary: hasSummary,
    glossary: hasGlossary,
    tikz: hasFenceForFeature(allContent, "tikz"),
    desmos: hasFenceForFeature(allContent, "desmos"),
  };
  const header = [
    "<H! -- FLAGS",
    ...flagDirectives(flags),
    "--H>",
    "",
  ].join(newline);
  const markdown = `${header}${extras.markdown}`;
  const parsed = parserResult(markdown);
  if (parsed.mode !== "v2") {
    throw new Error("Generated migration output was not recognized as a v2 monolithic note.");
  }

  const expectedGlossary = glossary.entries.map(({ term, aliases, definition }) => ({
    term,
    aliases,
    definition,
  }));
  const notesBodyPreserved = parsed.cleanMarkdown.startsWith(sources.notes);
  if (!notesBodyPreserved) {
    throw new Error("Generated migration output did not preserve the NOTES source text in parser-cleaned Markdown.");
  }
  if (!equalSummaries(parsed.summaries, expectedSummaries)) {
    throw new Error("Generated migration output did not extract the expected summary blocks.");
  }
  if (!equalGlossary(parsed.glossary, expectedGlossary)) {
    throw new Error("Generated migration output did not extract the expected glossary entries.");
  }

  return {
    markdown,
    report: {
      sourceIdentifiers: sources.identifiers,
      flags: parsed.flags,
      summaryMappings,
      unmatchedCnotesHeadings,
      duplicateCnotesHeadings,
      glossaryEntries: parsed.glossary.length,
      glossaryExtras: {
        preserved: glossary.extras.length === 0 || extras.lineCount > 0,
        lineCount: extras.lineCount,
      },
      duplicateGlossaryTerms: glossary.duplicateTerms,
      ambiguousGlossaryTerms: glossary.ambiguousTerms,
      overlongDefinitions: glossary.overlongDefinitions,
      sectionReferences: [
        ...scanSectionReferences("notes", sources.notes),
        ...scanSectionReferences("cnotes", sources.cnotes),
        ...scanSectionReferences("glossary", sources.glossary),
      ],
      parserWarnings: parsed.warnings,
      notesBodyPreserved,
    },
  };
}
