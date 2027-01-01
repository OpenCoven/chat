/**
 * Tool invocations can appear in the assistant's text stream as
 * `⚒ Name(arguments)` summaries (also legacy ✶/✳ markers). Left alone,
 * Markdown runs them together with the surrounding prose. This lifts them
 * out into their own segments so the transcript can render activity rows.
 */
export type MessageSegment =
  | Readonly<{ kind: 'text'; text: string }>
  | Readonly<{ kind: 'tool'; name: string; args: string }>;

const MARKER = /[⚒✶✳][\uFE0E\uFE0F]?[^\S\r\n]*([A-Za-z][\w.-]*)\(/gu;
const NEXT_MARKER = new RegExp(MARKER.source, 'uy');
const HAS_MARKER = /[⚒✶✳]/u;
// A closing fence uses the opener's character, at least as many times,
// followed only by spaces or tabs. Leave the line break in the prose.
// Either can sit inside a list item or a quote; only an opener can share its
// line with a list marker.
const FENCE_LINE =
  /^((?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t])))*[ \t]*)(`{3,}|~{3,})([^\r\n]*)/gmu;
function* fencedRanges(text: string) {
  let open: { start: number; delimiter: string; column: number } | undefined;
  for (const line of text.matchAll(FENCE_LINE)) {
    const prefix = line[1] ?? '';
    const delimiter = line[2];
    const rest = line[3] ?? '';
    if (!delimiter) continue;
    if (!open) {
      if (delimiter.startsWith('`') && rest.includes('`')) continue;
      open = { start: line.index, delimiter, column: prefix.length };
    } else if (
      delimiter.startsWith(open.delimiter) &&
      !/[^ \t]/.test(rest) &&
      !/[^ \t>]/.test(prefix) &&
      prefix.length <= open.column + 3
    ) {
      yield { start: open.start, end: line.index + line[0].length };
      open = undefined;
    }
  }
  if (open) yield { start: open.start, end: text.length };
}

const INLINE_CODE = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/gu;

/**
 * Finds the `)` matching `openIndex`, or -1 when the summary was truncated.
 * Parentheses inside `"…"` or `'…'` are argument text (shell quoting), and a
 * backslash escapes the next character inside double quotes. A quote that
 * never closes on its line is a plain apostrophe, so the scan retries without
 * quoting rather than swallowing the rest of the line.
 */
function closingParen(text: string, openIndex: number): number {
  const quoted = scanClosingParen(text, openIndex, true);
  if (quoted !== 'unterminated-quote') return quoted;
  const plain = scanClosingParen(text, openIndex, false);
  return plain === 'unterminated-quote' ? -1 : plain;
}

function scanClosingParen(
  text: string,
  openIndex: number,
  quoting: boolean,
): number | 'unterminated-quote' {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\n' || char === '\r') {
      if (quote) return 'unterminated-quote';
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      // Markdown also permits spaces and tabs on an otherwise blank line.
      let next = index + 1;
      while (text[next] === ' ' || text[next] === '\t') next += 1;
      if (text[next] === '\n' || text[next] === '\r') return -1;
      continue;
    }
    if (quote) {
      if (char === '\\' && quote === '"') index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    // A new unquoted summary on its own line ends a truncated one; mid-line it
    // is argument text. Avoid rescanning the rest of a streaming reply for
    // every unfinished call.
    if (
      depth === 1 &&
      /[\r\n]/.test(text[index - 1] ?? '') &&
      (char === '⚒' || char === '✶' || char === '✳')
    ) {
      NEXT_MARKER.lastIndex = index;
      if (NEXT_MARKER.test(text)) return -1;
    }
    if (quoting && (char === '"' || char === "'")) quote = char;
    else if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return quote ? 'unterminated-quote' : -1;
}

function segmentProse(text: string, into: MessageSegment[]): void {
  if (!text) return;
  if (!HAS_MARKER.test(text)) {
    into.push({ kind: 'text', text });
    return;
  }
  let cursor = 0;
  const codeSpans = Array.from(text.matchAll(INLINE_CODE), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  let codeIndex = 0;
  MARKER.lastIndex = 0;
  for (let match = MARKER.exec(text); match; match = MARKER.exec(text)) {
    let code = codeSpans[codeIndex];
    while (code && code.end <= match.index) code = codeSpans[++codeIndex];
    if (code && match.index >= code.start && match.index < code.end) continue;
    const open = match.index + match[0].length - 1;
    const close = closingParen(text, open);
    let argsEnd: number;
    let resume: number;
    if (close === -1) {
      // A truncated summary never closes; end it at the next marker or line
      // and leave that terminator in place for the next pass.
      const stop = text.slice(open + 1).search(/[⚒✶✳\r\n]/u);
      argsEnd = stop === -1 ? text.length : open + 1 + stop;
      resume = argsEnd;
    } else {
      argsEnd = close;
      resume = close + 1;
    }
    if (match.index > cursor) into.push({ kind: 'text', text: text.slice(cursor, match.index) });
    into.push({
      kind: 'tool',
      name: match[1] ?? '',
      args: text.slice(open + 1, argsEnd),
    });
    cursor = resume;
    MARKER.lastIndex = cursor;
  }
  if (cursor < text.length) into.push({ kind: 'text', text: text.slice(cursor) });
}

export function segmentToolCalls(text: string): readonly MessageSegment[] {
  // Most replies contain no activity. Leave their Markdown as a single
  // source string without walking every code block during streaming.
  if (!HAS_MARKER.test(text)) return text.trim() ? [{ kind: 'text', text }] : [];
  const segments: MessageSegment[] = [];
  let cursor = 0;
  for (const { start, end } of fencedRanges(text)) {
    segmentProse(text.slice(cursor, start), segments);
    segments.push({ kind: 'text', text: text.slice(start, end) });
    cursor = end;
  }
  segmentProse(text.slice(cursor), segments);

  // Adjacent prose pieces (around a fence) belong to one Markdown document.
  const merged: MessageSegment[] = [];
  for (const segment of segments) {
    const last = merged[merged.length - 1];
    if (segment.kind === 'text' && last?.kind === 'text') {
      merged[merged.length - 1] = { kind: 'text', text: last.text + segment.text };
    } else {
      merged.push(segment);
    }
  }
  return merged.filter((segment) => segment.kind === 'tool' || segment.text.trim() !== '');
}

/** What a tool call did, for the one-line summary of a group of calls. */
export type ToolKind = 'command' | 'read' | 'edit' | 'search' | 'web' | 'other';

const KIND_NAMES: Readonly<Record<Exclude<ToolKind, 'other'>, readonly string[]>> = {
  command: [
    'bash',
    'shell',
    'exec',
    'execcommand',
    'localshell',
    'shellcommand',
    'powershell',
    'terminal',
    'run',
  ],
  read: ['read', 'readfile', 'view', 'cat', 'notebookread', 'open'],
  edit: [
    'edit',
    'multiedit',
    'write',
    'writefile',
    'applypatch',
    'patch',
    'strreplace',
    'create',
    'notebookedit',
  ],
  search: [
    'grep',
    'glob',
    'search',
    'find',
    'ls',
    'list',
    'listdir',
    'listfiles',
    'rg',
    'codebasesearch',
  ],
  web: ['webfetch', 'websearch', 'fetch', 'browse', 'browser'],
};

const KIND_BY_NAME: ReadonlyMap<string, ToolKind> = new Map(
  (Object.entries(KIND_NAMES) as [Exclude<ToolKind, 'other'>, readonly string[]][]).flatMap(
    ([kind, names]) => names.map((name) => [name, kind] as const),
  ),
);

/**
 * The name a tool row shows. The runtime drops an empty name but can still
 * send one that is only whitespace; such a call reads as "Tool" rather than
 * leaving the row without a label.
 */
export function toolLabel(name: string): string {
  return name.trim() || 'Tool';
}

/** Names compare without case, separators or a namespace (`functions.exec_command`). */
export function toolKind(name: string): ToolKind {
  const dot = name.lastIndexOf('.');
  const base = dot >= 0 ? name.slice(dot + 1) : name;
  const key = base.toLowerCase().replace(/[^a-z]/g, '');
  return KIND_BY_NAME.get(key) ?? 'other';
}

const KIND_PHRASE: Readonly<Record<ToolKind, (count: number) => string>> = {
  command: (n) => `ran ${n} ${n === 1 ? 'command' : 'commands'}`,
  read: (n) => `read ${n} ${n === 1 ? 'file' : 'files'}`,
  edit: (n) => `edited ${n} ${n === 1 ? 'file' : 'files'}`,
  search: (n) => `searched ${n} ${n === 1 ? 'time' : 'times'}`,
  web: (n) => `fetched ${n} ${n === 1 ? 'page' : 'pages'}`,
  other: (n) => `used ${n} other ${n === 1 ? 'tool' : 'tools'}`,
};

/** The same phrases for calls that haven't finished. */
const RUNNING_PHRASE: typeof KIND_PHRASE = {
  command: (n) => `running ${n} ${n === 1 ? 'command' : 'commands'}`,
  read: (n) => `reading ${n} ${n === 1 ? 'file' : 'files'}`,
  edit: (n) => `editing ${n} ${n === 1 ? 'file' : 'files'}`,
  search: (n) => (n === 1 ? 'searching' : `running ${n} searches`),
  web: (n) => `fetching ${n} ${n === 1 ? 'page' : 'pages'}`,
  other: (n) => `using ${n} other ${n === 1 ? 'tool' : 'tools'}`,
};

const KIND_ORDER: readonly ToolKind[] = ['command', 'read', 'edit', 'search', 'web', 'other'];

/**
 * A group of calls in one line, most frequent kind first:
 * "Ran 4 commands, read 2 files and edited 1 file". When every call is an
 * unrecognised tool, the names themselves say more than "used 3 other tools".
 * Calls still running come first and in the present: "Running 1 command; read
 * 2 files".
 */
export function toolGroupSummary(
  names: readonly string[],
  running: readonly string[] = [],
): string {
  const parts = [
    ...(running.length ? [summarize(running, RUNNING_PHRASE, 'calling')] : []),
    ...(names.length ? [summarize(names, KIND_PHRASE, 'called')] : []),
  ];
  const text = parts.join('; ');
  return `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
}

function summarize(names: readonly string[], phrase: typeof KIND_PHRASE, called: string): string {
  const counts = new Map<ToolKind, number>();
  for (const name of names) {
    const kind = toolKind(name);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  if (counts.size === 1 && counts.has('other')) {
    const unique = [...new Set(names)];
    const listed = unique.slice(0, 3).join(', ');
    const more = unique.length > 3 ? ` and ${unique.length - 3} more` : '';
    return `${called} ${listed}${more}`;
  }
  const phrases = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || KIND_ORDER.indexOf(a[0]) - KIND_ORDER.indexOf(b[0]))
    .map(([kind, count]) => phrase[kind](count));
  const last = phrases.pop() ?? '';
  return phrases.length ? `${phrases.join(', ')} and ${last}` : last;
}
