import type { MonolithicNoteGlossaryEntry } from "./parser";

type OverlayTextSegment = {
  type: "text";
  start: number;
  end: number;
  text: string;
};

export type MonolithicNoteGlossaryMatch = {
  type: "glossary";
  /** UTF-16 offset in the original cleanMarkdown, including [[...]] for forced matches. */
  start: number;
  /** Exclusive UTF-16 offset in the original cleanMarkdown. */
  end: number;
  /** Exact source text covered by this match. */
  text: string;
  /** Text to display; forced matches omit the [[ and ]] delimiters. */
  displayText: string;
  /** Canonical glossary term and its definition. */
  term: string;
  definition: string;
  /** The configured term or alias that matched, before source casing is applied. */
  matchedName: string;
  forced: boolean;
};

export type MonolithicNoteOverlaySegment = OverlayTextSegment | MonolithicNoteGlossaryMatch;

type SourceLine = {
  start: number;
  end: number;
  text: string;
};

type Candidate = {
  start: number;
  end: number;
  entryIndex: number;
  surface: string;
  name: string;
};

type MatchRange = {
  start: number;
  end: number;
  entryIndex: number;
  matchedName: string;
  displayText: string;
  forced: boolean;
};

type Fence = {
  character: "`" | "~";
  length: number;
};

const SUMMARY_START = "<S! -- SUMMARY";
const SUMMARY_END = "--S>";
const GLOSSARY_START = "<G! -- GLOSSARY";
const GLOSSARY_END = "--G>";
const WORD_CHARACTER = /[\p{L}\p{N}\p{M}_]/u;

function splitLines(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;

  while (start < source.length) {
    const newline = source.indexOf("\n", start);
    const end = newline < 0 ? source.length : newline + 1;
    const raw = source.slice(start, end);
    lines.push({
      start,
      end,
      text: raw.replace(/\r?\n$/u, "").replace(/\r$/u, ""),
    });
    start = end;
  }

  return lines;
}

function stripContainerPrefixes(value: string): string {
  let result = value;

  for (;;) {
    const withoutIndent = result.replace(/^ {0,3}/u, "");
    if (/^>/u.test(withoutIndent)) {
      result = withoutIndent.slice(1).replace(/^ ?/u, "");
      continue;
    }

    const withoutListMarker = withoutIndent.replace(/^(?:[-+*]|\d{1,9}[.)])[ \t]+/u, "");
    if (withoutListMarker !== withoutIndent) {
      result = withoutListMarker;
      continue;
    }

    return withoutIndent;
  }
}

function fenceOpening(line: string): Fence | null {
  const content = stripContainerPrefixes(line);
  const opening = content.match(/^(`{3,}|~{3,})(.*)$/u);
  if (!opening || (opening[1][0] === "`" && opening[2].includes("`"))) return null;
  return { character: opening[1][0] as Fence["character"], length: opening[1].length };
}

function closesFence(line: string, fence: Fence): boolean {
  const content = stripContainerPrefixes(line);
  const marker = fence.character === "`" ? "`" : "~";
  return new RegExp(`^${marker}{${fence.length},}[ \\t]*$`, "u").test(content);
}

function headingLevel(line: string): number | null {
  const match = stripContainerPrefixes(line).match(/^(#{1,6})(?:[ \t]+|$)/u);
  return match?.[1].length ?? null;
}

function markRange(mask: Uint8Array, start: number, end: number): void {
  mask.fill(1, Math.max(0, start), Math.min(mask.length, end));
}

function hasUnescapedPipe(line: string): boolean {
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] !== "|") continue;
    let slashes = 0;
    for (let previous = index - 1; previous >= 0 && line[previous] === "\\"; previous -= 1) {
      slashes += 1;
    }
    if (slashes % 2 === 0) return true;
  }
  return false;
}

function isTableSeparator(line: string): boolean {
  if (!hasUnescapedPipe(line)) return false;
  const cells = line.trim().replace(/^\||\|$/gu, "").split("|");
  return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/u.test(cell.trim()));
}

function referenceLabel(value: string): string {
  return value.trim().replace(/\s+/gu, " ").normalize("NFKC").toLowerCase();
}

function markBlockExclusions(source: string): { mask: Uint8Array; sectionStarts: number[] } {
  const lines = splitLines(source);
  const mask = new Uint8Array(source.length);
  const sectionStarts = [0];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.text.trim();
    const fence = fenceOpening(line.text);

    if (fence) {
      let closingIndex = index + 1;
      while (closingIndex < lines.length && !closesFence(lines[closingIndex].text, fence)) {
        closingIndex += 1;
      }
      const end = closingIndex < lines.length ? lines[closingIndex].end : source.length;
      markRange(mask, line.start, end);
      if (closingIndex === lines.length) break;
      index = closingIndex;
      continue;
    }

    const blockKind = trimmed === SUMMARY_START
      ? "summary"
      : trimmed === GLOSSARY_START
        ? "glossary"
        : null;
    if (blockKind) {
      const terminator = blockKind === "summary" ? SUMMARY_END : GLOSSARY_END;
      let depth = 1;
      let closingIndex = index + 1;
      for (; closingIndex < lines.length; closingIndex += 1) {
        const content = lines[closingIndex].text.trim();
        if (content === (blockKind === "summary" ? SUMMARY_START : GLOSSARY_START)) depth += 1;
        if (!content.includes(terminator)) continue;
        depth -= 1;
        if (depth === 0) break;
      }
      const end = closingIndex < lines.length ? lines[closingIndex].end : source.length;
      markRange(mask, line.start, end);
      if (closingIndex === lines.length) break;
      index = closingIndex;
      continue;
    }

    if (/^ {0,3}\[[^\]]+\]:/u.test(line.text)) {
      markRange(mask, line.start, line.end);
      continue;
    }

    const level = headingLevel(line.text);
    if (level !== null) {
      markRange(mask, line.start, line.end);
      if (level === 2) sectionStarts.push(line.end);
      continue;
    }

    const nextLine = lines[index + 1];
    if (nextLine
      && hasUnescapedPipe(stripContainerPrefixes(line.text))
      && isTableSeparator(stripContainerPrefixes(nextLine.text))) {
      let lastTableLine = index + 1;
      while (lastTableLine + 1 < lines.length) {
        const row = lines[lastTableLine + 1];
        if (!row.text.trim() || !hasUnescapedPipe(stripContainerPrefixes(row.text))) break;
        lastTableLine += 1;
      }
      markRange(mask, line.start, lines[lastTableLine].end);
      index = lastTableLine;
      continue;
    }

    const setext = nextLine && stripContainerPrefixes(nextLine.text).match(/^(=+|-+)[ \t]*$/u);
    if (nextLine && line.text.trim() && setext) {
      markRange(mask, line.start, nextLine.end);
      if (setext[1][0] === "-") sectionStarts.push(nextLine.end);
      index += 1;
    }
  }

  return { mask, sectionStarts };
}

function isEscaped(source: string, index: number): boolean {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === "\\"; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function runLength(source: string, start: number, character: string): number {
  let end = start;
  while (source[end] === character) end += 1;
  return end - start;
}

function findCodeSpanEnd(source: string, start: number, length: number): number {
  for (let index = start + length; index < source.length;) {
    if (source[index] !== "`") {
      index += 1;
      continue;
    }
    const closingLength = runLength(source, index, "`");
    if (closingLength === length) return index + closingLength;
    index += closingLength;
  }
  return -1;
}

function findMathEnd(source: string, start: number, closing: string): number {
  for (let index = start; index < source.length;) {
    const found = source.indexOf(closing, index);
    if (found < 0) return -1;
    if (!isEscaped(source, found)) return found + closing.length;
    index = found + closing.length;
  }
  return -1;
}

function findEnvironmentEnd(source: string, start: number, name: string): number {
  const marker = new RegExp(String.raw`\\(begin|end)\{${escapeRegExp(name)}\}`, "gu");
  marker.lastIndex = start;
  let depth = 1;

  for (let match = marker.exec(source); match; match = marker.exec(source)) {
    if (isEscaped(source, match.index)) continue;
    if (match[1] === "begin") depth += 1;
    else depth -= 1;
    if (depth === 0) return marker.lastIndex;
  }
  return -1;
}

function findBracketEnd(source: string, start: number): number {
  let depth = 1;
  for (let index = start + 1; index < source.length;) {
    if (source[index] === "\\" && index + 1 < source.length) {
      index += 2;
      continue;
    }
    if (source[index] === "`" && !isEscaped(source, index)) {
      const length = runLength(source, index, "`");
      const end = findCodeSpanEnd(source, index, length);
      if (end > 0) {
        index = end;
        continue;
      }
    }
    if (source[index] === "[") depth += 1;
    if (source[index] === "]") {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

function findParenthesisEnd(source: string, start: number): number {
  let depth = 1;
  let quote: "'" | "\"" | null = null;
  for (let index = start + 1; index < source.length; index += 1) {
    if (isEscaped(source, index)) continue;
    const character = source[index];
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === "\"") {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    if (character === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

function hasMaskedCharacter(mask: Uint8Array, start: number, end: number): boolean {
  for (let index = start; index < end; index += 1) {
    if (mask[index]) return true;
  }
  return false;
}

function markInlineExclusions(source: string, mask: Uint8Array): void {
  const referenceLabels = new Set<string>();
  for (const line of splitLines(source)) {
    const definition = line.text.match(/^ {0,3}\[([^\]]+)\]:/u);
    if (definition) referenceLabels.add(referenceLabel(definition[1]));
  }

  for (let index = 0; index < source.length;) {
    if (mask[index]) {
      index += 1;
      continue;
    }

    if (source[index] === "`") {
      const length = runLength(source, index, "`");
      const end = findCodeSpanEnd(source, index, length);
      if (end > 0) {
        markRange(mask, index, end);
        index = end;
        continue;
      }
      index += length;
      continue;
    }

    if (!isEscaped(source, index)) {
      let mathEnd = -1;
      if (source.startsWith("$$", index)) {
        mathEnd = findMathEnd(source, index + 2, "$$");
      } else if (source[index] === "$"
        && source[index + 1] !== "$"
        && !/\s/u.test(source[index + 1] ?? "")) {
        const end = findMathEnd(source, index + 1, "$");
        const closingStart = end - 1;
        if (end > 0
          && source[closingStart - 1] !== "$"
          && source[end] !== "$"
          && !/\s/u.test(source[end] ?? "")) mathEnd = end;
      } else if (source.startsWith("\\(", index)) {
        mathEnd = findMathEnd(source, index + 2, "\\)");
      } else if (source.startsWith("\\[", index)) {
        mathEnd = findMathEnd(source, index + 2, "\\]");
      } else if (source.startsWith("\\begin{", index)) {
        const opening = source.slice(index).match(/^\\begin\{([A-Za-z*]+)\}/u);
        if (opening) {
          const end = findEnvironmentEnd(source, index + opening[0].length, opening[1]);
          if (end > 0) mathEnd = end;
        }
      }
      if (mathEnd > index) {
        markRange(mask, index, mathEnd);
        index = mathEnd;
        continue;
      }
    }

    const imageOffset = source[index] === "!" && source[index + 1] === "[" ? 1 : 0;
    if (source[index + imageOffset] === "[" && !isEscaped(source, index + imageOffset)) {
      const open = index + imageOffset;
      const close = findBracketEnd(source, open);
      if (close > 0) {
        let linkEnd = -1;
        if (source[close + 1] === "(") {
          linkEnd = findParenthesisEnd(source, close + 1);
        } else if (source[close + 1] === "[") {
          const referenceEnd = findBracketEnd(source, close + 1);
          if (referenceEnd > 0) linkEnd = referenceEnd + 1;
        } else {
          const label = source.slice(open + 1, close);
          if (referenceLabels.has(referenceLabel(label)) || label.trimStart().startsWith("^")) {
            linkEnd = close + 1;
          }
        }
        if (linkEnd > 0) {
          const start = index;
          markRange(mask, start, linkEnd);
          index = linkEnd;
          continue;
        }
      }
    }

    if (source[index] === "<") {
      const autoLink = source.slice(index).match(/^<(?:https?:\/\/|mailto:)[^>\s]+>|^<[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+>/iu);
      if (autoLink) {
        markRange(mask, index, index + autoLink[0].length);
        index += autoLink[0].length;
        continue;
      }
    }

    index += 1;
  }

  // Markdown-It linkify turns bare URLs and email addresses into links as well.
  const linkLike = /(?:https?:\/\/|www\.)[^\s<]+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu;
  for (let match = linkLike.exec(source); match; match = linkLike.exec(source)) {
    let end = match.index + match[0].length;
    while (end > match.index && /[.,!?;:)\]}]$/u.test(source.slice(match.index, end))) end -= 1;
    if (end > match.index) markRange(mask, match.index, end);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function foldedName(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function namesForEntry(entry: MonolithicNoteGlossaryEntry): Array<{ name: string; surface: string }> {
  const variants = new Map<string, { name: string; surface: string }>();
  for (const name of [entry.term, ...entry.aliases]) {
    const trimmed = name.trim();
    if (!trimmed) continue;
    for (const surface of [trimmed, `${trimmed}s`, `${trimmed}es`]) {
      const key = foldedName(surface);
      if (!variants.has(key)) variants.set(key, { name: trimmed, surface });
    }
  }
  return [...variants.values()];
}

function hasWordBoundaries(source: string, start: number, end: number): boolean {
  const first = source[start];
  const last = source[end - 1];
  const before = start > 0 ? source[start - 1] : "";
  const after = end < source.length ? source[end] : "";
  return !(WORD_CHARACTER.test(first) && WORD_CHARACTER.test(before))
    && !(WORD_CHARACTER.test(last) && WORD_CHARACTER.test(after));
}

function collectCandidates(
  source: string,
  glossary: readonly MonolithicNoteGlossaryEntry[],
  mask: Uint8Array,
): Candidate[] {
  const candidates: Candidate[] = [];

  glossary.forEach((entry, entryIndex) => {
    for (const { name, surface } of namesForEntry(entry)) {
      const matcher = new RegExp(escapeRegExp(surface), "giu");
      for (let match = matcher.exec(source); match; match = matcher.exec(source)) {
        const start = match.index;
        const end = start + match[0].length;
        if (!hasWordBoundaries(source, start, end) || hasMaskedCharacter(mask, start, end)) continue;
        candidates.push({ start, end, entryIndex, surface, name });
      }
    }
  });

  return candidates.sort((left, right) =>
    left.start - right.start || right.end - left.end || left.entryIndex - right.entryIndex,
  );
}

function collectForcedMatches(
  source: string,
  glossary: readonly MonolithicNoteGlossaryEntry[],
  mask: Uint8Array,
): { matches: MatchRange[]; protectedMask: Uint8Array } {
  const byName = new Map<string, Set<number>>();
  const namesByEntry = glossary.map((entry, entryIndex) => {
    const names = [entry.term, ...entry.aliases].map((name) => name.trim()).filter(Boolean);
    for (const name of names) {
      const entries = byName.get(foldedName(name)) ?? new Set<number>();
      entries.add(entryIndex);
      byName.set(foldedName(name), entries);
    }
    return names;
  });
  const protectedMask = new Uint8Array(mask);
  const matches: MatchRange[] = [];

  for (let start = source.indexOf("[["); start >= 0; start = source.indexOf("[[", start + 2)) {
    const close = source.indexOf("]]", start + 2);
    if (close < 0) continue;
    const end = close + 2;
    const inner = source.slice(start + 2, close);
    if (inner.includes("[") || inner.includes("]") || /[\r\n]/u.test(inner)) continue;
    markRange(protectedMask, start, end);
    if (hasMaskedCharacter(mask, start, end)) continue;

    const matchedName = inner.trim();
    const entryIndexes = byName.get(foldedName(matchedName));
    if (!entryIndexes || entryIndexes.size !== 1) continue;
    const entryIndex = [...entryIndexes][0];
    const name = namesByEntry[entryIndex].find((candidate) =>
      foldedName(candidate) === foldedName(matchedName),
    );
    if (!name) continue;

    matches.push({
      start,
      end,
      entryIndex,
      matchedName: name,
      displayText: matchedName,
      forced: true,
    });
  }

  return { matches, protectedMask };
}

function sectionAt(offset: number, sectionStarts: number[]): number {
  let low = 0;
  let high = sectionStarts.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (sectionStarts[middle] <= offset) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, low - 1);
}

function collectAutomaticMatches(
  source: string,
  glossary: readonly MonolithicNoteGlossaryEntry[],
  mask: Uint8Array,
  sectionStarts: number[],
  forcedMatches: MatchRange[],
): MatchRange[] {
  const candidates = collectCandidates(source, glossary, mask);
  const forced = [...forcedMatches].sort((left, right) => left.start - right.start);
  const usedBySection = new Map<number, Set<number>>();
  const matches: MatchRange[] = [];
  let forcedIndex = 0;
  let cursor = 0;

  for (let index = 0; index < candidates.length;) {
    const first = candidates[index];
    while (forcedIndex < forced.length && forced[forcedIndex].end <= first.start) forcedIndex += 1;
    if (first.start < cursor) {
      index += 1;
      continue;
    }
    if (forced[forcedIndex]
      && first.start < forced[forcedIndex].end
      && first.end > forced[forcedIndex].start) {
      cursor = forced[forcedIndex].end;
      index += 1;
      continue;
    }

    let groupEnd = index + 1;
    while (groupEnd < candidates.length && candidates[groupEnd].start === first.start) groupEnd += 1;
    const longestEnd = candidates[index].end;
    const longest = candidates.slice(index, groupEnd).filter(({ end }) => end === longestEnd);
    const entryIndexes = new Set(longest.map(({ entryIndex }) => entryIndex));
    cursor = longestEnd;

    if (entryIndexes.size !== 1) {
      index = groupEnd;
      continue;
    }

    const entryIndex = longest[0].entryIndex;
    const section = sectionAt(first.start, sectionStarts);
    const used = usedBySection.get(section) ?? new Set<number>();
    usedBySection.set(section, used);
    if (!used.has(entryIndex)) {
      const selected = longest.find((candidate) => candidate.entryIndex === entryIndex) ?? longest[0];
      matches.push({
        start: selected.start,
        end: selected.end,
        entryIndex,
        matchedName: selected.name,
        displayText: source.slice(selected.start, selected.end),
        forced: false,
      });
      used.add(entryIndex);
    }
    index = groupEnd;
  }

  return matches;
}

function buildSegments(
  source: string,
  glossary: readonly MonolithicNoteGlossaryEntry[],
  matches: MatchRange[],
): MonolithicNoteOverlaySegment[] {
  const ordered = matches.sort((left, right) => left.start - right.start || left.end - right.end);
  const segments: MonolithicNoteOverlaySegment[] = [];
  let offset = 0;

  for (const match of ordered) {
    if (match.start < offset) continue;
    if (match.start > offset) {
      segments.push({
        type: "text",
        start: offset,
        end: match.start,
        text: source.slice(offset, match.start),
      });
    }
    const entry = glossary[match.entryIndex];
    segments.push({
      type: "glossary",
      start: match.start,
      end: match.end,
      text: source.slice(match.start, match.end),
      displayText: match.displayText,
      term: entry.term,
      definition: entry.definition,
      matchedName: match.matchedName,
      forced: match.forced,
    });
    offset = match.end;
  }

  if (offset < source.length) {
    segments.push({
      type: "text",
      start: offset,
      end: source.length,
      text: source.slice(offset),
    });
  }

  return segments;
}

/**
 * Splits clean Markdown into source-preserving text and glossary match segments.
 * All offsets are UTF-16 indices into the original cleanMarkdown string.
 */
export function overlayMonolithicNoteGlossary(
  cleanMarkdown: string,
  glossary: readonly MonolithicNoteGlossaryEntry[],
  enabled = true,
): MonolithicNoteOverlaySegment[] {
  if (!enabled || cleanMarkdown.length === 0 || glossary.length === 0) {
    return cleanMarkdown.length === 0
      ? []
      : [{ type: "text", start: 0, end: cleanMarkdown.length, text: cleanMarkdown }];
  }

  const { mask, sectionStarts } = markBlockExclusions(cleanMarkdown);
  markInlineExclusions(cleanMarkdown, mask);
  const { matches: forcedMatches, protectedMask } = collectForcedMatches(cleanMarkdown, glossary, mask);
  const automaticMatches = collectAutomaticMatches(
    cleanMarkdown,
    glossary,
    protectedMask,
    sectionStarts,
    forcedMatches,
  );

  return buildSegments(cleanMarkdown, glossary, [...forcedMatches, ...automaticMatches]);
}
