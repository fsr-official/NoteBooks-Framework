import type { ReactNode } from "react";
import { NextMarkdownReader } from "@/components/next-markdown-reader";
import type { RenderNoteSource, NoteSearchBlock, NoteSection } from "@/lib/markdown/renderer";
import { renderNote } from "@/lib/markdown/renderer";
import type { ReaderFile } from "@/lib/reader-types";
import {
  overlayMonolithicNoteGlossary,
  type MonolithicNoteGlossaryMatch,
} from "@/lib/monolithic-notes/overlay";
import type {
  MonolithicNoteParseResult,
  MonolithicNoteSummary,
} from "@/lib/monolithic-notes/parser";
import styles from "./monolithic-notes.module.css";

type MonolithicNoteRendererProps = {
  backHref: string;
  file: ReaderFile;
  parsed: MonolithicNoteParseResult;
  readerFontClassName: string;
  sourceInfo: RenderNoteSource;
};

type HeadingSource = {
  level: number;
  title: string;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function slugifyHeading(value: string): string {
  return value.toLowerCase().normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "") || "section";
}

function markdownHeadings(markdown: string): HeadingSource[] {
  const headings: HeadingSource[] = [];
  let fence: { character: string; length: number } | null = null;

  for (const rawLine of markdown.match(/[^\n]*(?:\n|$)/g) ?? []) {
    if (!rawLine) continue;
    const line = rawLine.replace(/\r?\n$/, "").replace(/\r$/, "");
    const fenceLine = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (fenceLine
        && fenceLine[1][0] === fence.character
        && fenceLine[1].length >= fence.length
        && new RegExp(`^\\s{0,3}${fence.character}{${fence.length},}\\s*$`).test(line)) {
        fence = null;
      }
      continue;
    }
    if (fenceLine) {
      fence = { character: fenceLine[1][0], length: fenceLine[1].length };
      continue;
    }

    const heading = line.match(/^(#{1,6})[ \t]+(.+?)\s*#*\s*$/);
    if (!heading) continue;
    headings.push({
      level: heading[1].length,
      title: heading[2].trim(),
    });
  }

  return headings;
}

function plainHeadingTitle(value: string): string {
  return value
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target: string, alias?: string) => alias ?? target)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/⭐/gu, "")
    .replace(/^\s*(?:§\s*)?\d+(?:\.\d+)*(?:[.)])?\s+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function flattenTree(sections: NoteSection[]): NoteSection[] {
  return sections.flatMap((section) => [section, ...flattenTree(section.children)]);
}

function parserHeadingIds(
  markdown: string,
  tree: NoteSection[],
): Map<string, string> {
  const headings = markdownHeadings(markdown);
  const sections = flattenTree(tree);
  const ids = new Map<string, string>();
  let sectionCursor = 0;

  for (const heading of headings) {
    const normalizedTitle = plainHeadingTitle(heading.title);
    const sectionIndex = sections.findIndex((section, index) =>
      index >= sectionCursor
      && section.level === Math.min(heading.level, 4)
      && plainHeadingTitle(section.title) === normalizedTitle,
    );
    if (sectionIndex < 0) continue;

    const section = sections[sectionIndex];
    sectionCursor = sectionIndex + 1;
    if (heading.level !== 2 && heading.level !== 3) continue;

    const parserId = slugifyHeading(heading.title.replace(/⭐/gu, "").trim());
    ids.set(section.id, parserId);
  }

  return ids;
}

function remapTree(sections: NoteSection[], idMap: Map<string, string>): NoteSection[] {
  return sections.map((section) => ({
    ...section,
    id: idMap.get(section.id) ?? section.id,
    children: remapTree(section.children, idMap),
  }));
}

function remapSearchIndex(
  searchIndex: NoteSearchBlock[],
  idMap: Map<string, string>,
): NoteSearchBlock[] {
  return searchIndex.map((block) => {
    const sectionId = idMap.get(block.sectionId) ?? block.sectionId;
    const blockId = [...idMap.entries()].reduce((value, [from, to]) =>
      value === from || value.startsWith(`${from}-`)
        ? `${to}${value.slice(from.length)}`
        : value,
    block.blockId);
    return { ...block, sectionId, blockId };
  });
}

function remapHtmlIds(html: string, idMap: Map<string, string>): string {
  let result = html;
  for (const [from, to] of idMap) {
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const attributes = new RegExp(`(\\s(?:id|data-id|data-section-id)=")${escaped}(")`, "g");
    result = result.replace(attributes, (_match, prefix: string, suffix: string) => `${prefix}${to}${suffix}`);
    result = result.replaceAll(`data-block-id="${from}-`, `data-block-id="${to}-`);
  }
  return result;
}

function fenceFeature(language: string): "mermaid" | "tikz" | "desmos" | null {
  const normalized = language.toLowerCase();
  if (normalized === "mermaid") return "mermaid";
  if (normalized === "tikz") return "tikz";
  if (normalized === "desmos" || normalized === "desmos3d") return "desmos";
  return null;
}

function prepareDiagramFences(
  markdown: string,
  enabled: MonolithicNoteParseResult["flags"],
): string {
  let fence: { character: string; length: number } | null = null;
  return (markdown.match(/[^\n]*(?:\n|$)/g) ?? []).map((rawLine) => {
    if (!rawLine) return rawLine;
    const line = rawLine.replace(/\r?\n$/, "").replace(/\r$/, "");
    const opening = line.match(/^(\s{0,3}(?:`{3,}|~{3,})[ \t]*)([^\s`~]+)(.*)$/);
    if (fence) {
      const closing = line.match(/^\s{0,3}(`+|~+)[ \t]*$/);
      if (closing
        && closing[1][0] === fence.character
        && closing[1].length >= fence.length) fence = null;
      return rawLine;
    }
    if (!opening) return rawLine;

    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (!marker) return rawLine;
    fence = { character: marker[0], length: marker.length };

    const feature = fenceFeature(opening[2]);
    if (!feature || enabled[feature]) return rawLine;
    return `${opening[1]}text${opening[3]}${rawLine.slice(line.length)}`;
  }).join("");
}

function transformOutsideInlineCode(
  source: string,
  transform: (text: string) => string,
): string {
  let output = "";
  let cursor = 0;
  let plainStart = 0;

  while (cursor < source.length) {
    if (source[cursor] !== "`") {
      cursor += 1;
      continue;
    }
    let delimiterEnd = cursor + 1;
    while (source[delimiterEnd] === "`") delimiterEnd += 1;
    const delimiter = source.slice(cursor, delimiterEnd);
    let close = source.indexOf(delimiter, delimiterEnd);
    while (close >= 0
      && (source[close - 1] === "`" || source[close + delimiter.length] === "`")) {
      close = source.indexOf(delimiter, close + delimiter.length);
    }
    if (close < 0) {
      cursor = delimiterEnd;
      continue;
    }
    output += transform(source.slice(plainStart, cursor));
    output += source.slice(cursor, close + delimiter.length);
    cursor = close + delimiter.length;
    plainStart = cursor;
  }

  return output + transform(source.slice(plainStart));
}

function escapeDisabledMath(source: string): string {
  let fence: { character: string; length: number } | null = null;
  return (source.match(/[^\n]*(?:\n|$)/g) ?? []).map((rawLine) => {
    if (!rawLine) return rawLine;
    const line = rawLine.replace(/\r?\n$/, "").replace(/\r$/, "");
    const fenceLine = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      const closing = line.match(/^\s{0,3}(`+|~+)[ \t]*$/);
      if (closing
        && closing[1][0] === fence.character
        && closing[1].length >= fence.length) fence = null;
      return rawLine;
    }
    if (fenceLine) {
      fence = { character: fenceLine[1][0], length: fenceLine[1].length };
      return rawLine;
    }

    const withoutEnding = line.replace(/(?:\r\n|\n|\r)$/g, "");
    const ending = rawLine.slice(withoutEnding.length);
    const transformed = transformOutsideInlineCode(withoutEnding, (text) => {
      let output = "";
      for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (character === "$") {
          let slashes = 0;
          for (let before = index - 1; before >= 0 && text[before] === "\\"; before -= 1) slashes += 1;
          output += slashes % 2 === 0 ? "&#36;" : character;
          continue;
        }
        if (character === "\\") {
          const command = text.slice(index).match(/^\\(?:\(|\)|\[|\]|(?:begin|end)\{[A-Za-z*]+\})/);
          if (command) {
            output += `&#92;${command[0].slice(1)}`;
            index += command[0].length - 1;
            continue;
          }
        }
        output += character;
      }
      return output;
    });
    return `${transformed}${ending}`;
  }).join("");
}

function hasFence(markdown: string, feature: "mermaid" | "tikz" | "desmos"): boolean {
  const language = feature === "desmos" ? "desmos(?:3d)?" : feature;
  const opening = new RegExp(`^\\s{0,3}(?:\`{3,}|~{3,})\\s*${language}\\b`, "im");
  return opening.test(markdown);
}

function markerFor(markdown: string, index: number): string {
  let marker = `NBV2GLOSSARYMARKER${index}END`;
  while (markdown.includes(marker)) marker += "X";
  return marker;
}

function glossaryMarkup(
  match: MonolithicNoteGlossaryMatch,
  definitionId: string,
  sourceInfo: RenderNoteSource,
  mathEnabled: boolean,
): string {
  const definition = renderMarkdownInline(match.definition, sourceInfo, mathEnabled);
  const accessibleDefinition = escapeHtml(match.definition).replace(/\r\n|\r|\n/g, " ");
  return `<span class="${styles.glossary}" tabindex="0" role="term" aria-describedby="${definitionId}" title="${accessibleDefinition}"><abbr>${escapeHtml(match.displayText)}</abbr><span id="${definitionId}" class="${styles.glossarySrOnly}">Definition: ${accessibleDefinition}</span><span class="${styles.glossaryDefinition}" role="tooltip" aria-hidden="true">${definition}</span></span>`;
}

function renderMarkdownFragment(
  markdown: string,
  sourceInfo: RenderNoteSource,
  mathEnabled: boolean,
): string {
  const source = mathEnabled ? markdown : escapeDisabledMath(markdown);
  return renderNote(source, sourceInfo).html;
}

function renderMarkdownInline(
  markdown: string,
  sourceInfo: RenderNoteSource,
  mathEnabled: boolean,
): string {
  const rendered = renderMarkdownFragment(markdown, sourceInfo, mathEnabled).trim();
  const noteBlock = rendered.match(/^<div class="note-block"[^>]*>([\s\S]*)<\/div>$/);
  const paragraph = noteBlock?.[1].trim().match(/^<p>([\s\S]*)<\/p>$/);
  if (paragraph && !/<\/p>\s*<p>/.test(paragraph[1])) return paragraph[1];

  // Glossary definitions are inline content. Keep unusual block Markdown safe
  // rather than placing block-level markup inside the inline tooltip element.
  return escapeHtml(markdown).replace(/\r\n|\r|\n/g, "<br>");
}

function summaryMarkup(
  summary: MonolithicNoteSummary,
  sourceInfo: RenderNoteSource,
  mathEnabled: boolean,
): string {
  const rendered = renderMarkdownFragment(summary.text, sourceInfo, mathEnabled);
  const accessibleName = `Summary for ${summary.headingId}`;
  return [
    `<aside class="${styles.summaryRail}" aria-label="${escapeHtml(accessibleName)}"><span class="${styles.summaryLabel}">Study summary</span><div>${rendered}</div></aside>`,
    `<details class="${styles.summaryMobile}" aria-label="${escapeHtml(accessibleName)}"><summary>Summary</summary><div>${rendered}</div></details>`,
  ].join("");
}

function injectSummaries(
  html: string,
  summaries: MonolithicNoteSummary[],
  sourceInfo: RenderNoteSource,
  mathEnabled: boolean,
): string {
  const used = new Map<string, number>();
  let result = html;
  for (const summary of summaries) {
    const tag = `h${summary.level}`;
    const escapedHeadingId = summary.headingId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const section = new RegExp(
      `(<section class="note-section)([^>]*\\bdata-id="${escapedHeadingId}"[^>]*>)`,
    );
    result = result.replace(section, (_match, prefix: string, suffix: string) =>
      `${prefix} has-study-summary${suffix}`,
    );
    const heading = new RegExp(
      `<${tag}\\b(?=[^>]*\\bid="${escapedHeadingId}")[^>]*>[\\s\\S]*?<\\/${tag}>`,
      "g",
    );
    const occurrence = used.get(summary.headingId) ?? 0;
    let seen = 0;
    result = result.replace(heading, (match) => {
      if (seen++ !== occurrence) return match;
      return `${match}${summaryMarkup(summary, sourceInfo, mathEnabled)}`;
    });
    used.set(summary.headingId, occurrence + 1);
  }
  return result;
}

function renderCondensedSections(
  sections: NoteSection[],
  summaries: Map<string, string[]>,
  occurrences: Map<string, number>,
): ReactNode {
  return (
    <ol className={styles.condensedList}>
      {sections.map((section) => {
        const sectionSummaries = summaries.get(section.id);
        const occurrence = occurrences.get(section.id) ?? 0;
        const summary = sectionSummaries?.[occurrence];
        if (summary !== undefined) occurrences.set(section.id, occurrence + 1);

        return (
          <li key={`${section.number}-${section.id}-${section.level}`}>
            <a href={`#${section.id}`}>
              {section.number && <span>{section.number} </span>}
              {section.title}
            </a>
            {summary !== undefined && <p dangerouslySetInnerHTML={{ __html: summary }} />}
            {section.children.length > 0 && renderCondensedSections(section.children, summaries, occurrences)}
          </li>
        );
      })}
    </ol>
  );
}

function replaceGlossaryMarkers(
  html: string,
  markers: Map<string, MonolithicNoteGlossaryMatch>,
  sourceInfo: RenderNoteSource,
  mathEnabled: boolean,
): string {
  let result = html;
  for (const [marker, match] of markers) {
    result = result.replaceAll(
      marker,
      glossaryMarkup(match, `${marker}-definition`, sourceInfo, mathEnabled),
    );
  }
  return result;
}

function prepareV2Html(
  parsed: MonolithicNoteParseResult,
  sourceInfo: RenderNoteSource,
): {
  html: string;
  tree: NoteSection[];
  searchIndex: NoteSearchBlock[];
} {
  const overlay = overlayMonolithicNoteGlossary(
    parsed.cleanMarkdown,
    parsed.glossary,
    parsed.flags.glossary,
  );
  const markers = new Map<string, MonolithicNoteGlossaryMatch>();
  let markerIndex = 0;
  let preparedMarkdown = overlay.map((segment) => {
    if (segment.type === "text") return segment.text;
    const marker = markerFor(parsed.cleanMarkdown, markerIndex++);
    markers.set(marker, segment);
    return marker;
  }).join("");

  preparedMarkdown = prepareDiagramFences(preparedMarkdown, {
    ...parsed.flags,
    mermaid: parsed.flags.mermaid && hasFence(preparedMarkdown, "mermaid"),
    tikz: parsed.flags.tikz && hasFence(preparedMarkdown, "tikz"),
    desmos: parsed.flags.desmos && hasFence(preparedMarkdown, "desmos"),
  });
  if (!parsed.flags.mathjax) preparedMarkdown = escapeDisabledMath(preparedMarkdown);

  const rendered = renderNote(preparedMarkdown, sourceInfo);
  const idMap = parserHeadingIds(parsed.cleanMarkdown, rendered.tree);
  const tree = remapTree(rendered.tree, idMap);
  const searchIndex = remapSearchIndex(rendered.searchIndex, idMap);
  const htmlWithIds = remapHtmlIds(rendered.html, idMap);
  const htmlWithSummaries = injectSummaries(
    htmlWithIds,
    parsed.flags.summary ? parsed.summaries : [],
    sourceInfo,
    parsed.flags.mathjax,
  );
  const html = replaceGlossaryMarkers(
    htmlWithSummaries,
    markers,
    sourceInfo,
    parsed.flags.mathjax,
  );

  return { html, tree, searchIndex };
}

export function MonolithicNoteRenderer({
  backHref,
  file,
  parsed,
  readerFontClassName,
  sourceInfo,
}: MonolithicNoteRendererProps) {
  const rendered = prepareV2Html(parsed, sourceInfo);
  const summaries = new Map<string, string[]>();
  if (parsed.flags.summary) {
    for (const summary of parsed.summaries) {
      const entries = summaries.get(summary.headingId) ?? [];
      entries.push(renderMarkdownInline(summary.text, sourceInfo, parsed.flags.mathjax));
      summaries.set(summary.headingId, entries);
    }
  }

  return (
    <div className={`${styles.root} ${readerFontClassName}`}>
      <details className={styles.condensed}>
        <summary>Condensed view</summary>
        <nav aria-label="Condensed note outline">
          {renderCondensedSections(rendered.tree, summaries, new Map())}
        </nav>
      </details>
      <NextMarkdownReader
        backHref={backHref}
        file={file}
        html={rendered.html}
        readerFontClassName={readerFontClassName}
        searchIndex={rendered.searchIndex}
        tree={rendered.tree}
      />
    </div>
  );
}
