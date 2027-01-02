import { cloneElement, createElement, isValidElement, type ReactNode } from 'react';
import Markdown, { type Options } from 'react-markdown';

/** The parts of a syntax-tree node used here, typed structurally so no parser types are needed. */
type Node = {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { source?: string };
  children?: Node[];
};
type Found = { cut: number; lineEnd: number; index: number };
type OpenFenceCandidate = {
  bodyStart: number;
  indent: number;
  fenceChar: '`' | '~';
  fenceLen: number;
  codeProperties: Record<string, unknown>;
};
type ActiveOpenFence = {
  prefix: string;
  prefixBlocks: ReactNode[];
  preKey: string;
  indent: number;
  fenceChar: '`' | '~';
  fenceLen: number;
  codeProperties: Record<string, unknown>;
  className: string | undefined;
  /** Offset in `text` at the start of the last line already verified not to close the fence. */
  lastLineStart: number;
};

/** A link or footnote definition changes how the rest of the reply reads, wherever it is. */
function defines(node: Node): boolean {
  return (
    node.type === 'definition' ||
    node.type === 'footnoteDefinition' ||
    Boolean(node.children?.some(defines))
  );
}

/** A fence is never indented by more than three spaces; code without one always is. */
function indentedCode(node: Node | undefined, text: string, line: number): boolean {
  return node?.type === 'code' && !/^ {0,3}(?:`{3}|~{3})/.test(text.slice(line, line + 6));
}

/** CommonMark §4.5 closing fence: 0–3 spaces, >= fenceLen matching chars, optional spaces/tabs. */
function isClosingFenceLine(
  text: string,
  start: number,
  end: number,
  fenceChar: '`' | '~',
  fenceLen: number,
): boolean {
  let i = start;
  let spaces = 0;
  while (i < end && text.charCodeAt(i) === 32 && spaces < 3) {
    i += 1;
    spaces += 1;
  }
  const code = fenceChar.charCodeAt(0);
  let count = 0;
  while (i < end && text.charCodeAt(i) === code) {
    i += 1;
    count += 1;
  }
  if (count < fenceLen) return false;
  while (i < end) {
    const ch = text.charCodeAt(i);
    if (ch !== 32 && ch !== 9) return false;
    i += 1;
  }
  return true;
}

/** Scans lines in `text` from `from` to end; returns true if any line closes the fence. */
function scanForClosingFence(
  text: string,
  from: number,
  fenceChar: '`' | '~',
  fenceLen: number,
): { closed: boolean; lastLineStart: number } {
  let lineStart = from;
  while (lineStart <= text.length) {
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? text.length : nl;
    const contentEnd =
      lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    if (isClosingFenceLine(text, lineStart, contentEnd, fenceChar, fenceLen)) {
      return { closed: true, lastLineStart: lineStart };
    }
    if (nl === -1) break;
    lineStart = nl + 1;
  }
  return { closed: false, lastLineStart: lineStart };
}

/** Detects whether the last top-level block in `tree` is an unclosed fenced code block. */
function detectOpenFence(tree: Node, text: string): OpenFenceCandidate | null {
  const blocks = tree.children ?? [];
  const last = blocks[blocks.length - 1];
  if (last?.type !== 'code') return null;
  const start = last.position?.start.offset;
  const end = last.position?.end.offset;
  if (start === undefined || end !== text.length) return null;
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  if (text.slice(lineStart, start).trim()) return null;
  const openLineEnd = text.indexOf('\n', lineStart);
  if (openLineEnd === -1) return null;
  const openLine = text.slice(
    lineStart,
    openLineEnd > lineStart && text.charCodeAt(openLineEnd - 1) === 13
      ? openLineEnd - 1
      : openLineEnd,
  );
  const match = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/.exec(openLine);
  if (!match) return null;
  const indent = match[1]?.length ?? 0;
  const fence = match[2] ?? '';
  const fenceChar = fence[0] as '`' | '~';
  const fenceLen = fence.length;
  const bodyStart = openLineEnd + 1;
  if (scanForClosingFence(text, bodyStart, fenceChar, fenceLen).closed) return null;
  return { bodyStart, indent, fenceChar, fenceLen, codeProperties: {} };
}

/** Formats raw unclosed fence body text to match micromark + mdast-util-to-hast output. */
function formatOpenFenceBody(rawBody: string, indent: number): string | null {
  if (rawBody.length === 0) return '';
  if (rawBody.includes('\0') || rawBody.includes('\r')) return null;
  let value = rawBody.endsWith('\n') ? rawBody.slice(0, -1) : rawBody;
  if (indent > 0 && value.length > 0) {
    const lines = value.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      if (line.startsWith('\t')) return null;
      let strip = 0;
      while (strip < indent && strip < line.length && line.charCodeAt(strip) === 32) {
        strip += 1;
      }
      if (strip > 0) lines[i] = line.slice(strip);
    }
    value = lines.join('\n');
  }
  return value.length > 0 ? `${value}\n` : '';
}

/**
 * Finds the start of the last block whose first line is complete. That line settled
 * where every block before it ends, so more text can't change them. Until the line
 * is complete it could still turn out to continue them: "1" can become "1. item".
 */
function findCut(found: Found, text: string) {
  return (tree: Node) => {
    const blocks = tree.children ?? [];
    if (defines(tree)) return;
    for (let at = blocks.length - 1; at > 0; at -= 1) {
      const start = blocks[at]?.position?.start.offset;
      const before = blocks[at - 1];
      if (start === undefined || !before || blocks[at]?.type === 'html') continue;
      const lineEnd = text.indexOf('\n', start) + 1;
      if (!lineEnd) continue;
      const line = text.lastIndexOf('\n', start - 1) + 1;
      const from = before.position?.start.offset ?? 0;
      const above = text.lastIndexOf('\n', from - 1) + 1;
      // The parser reads indented code differently after an empty list item, and
      // reads the line after indented code differently.
      if (text.slice(line, start).trim() || indentedCode(blocks[at], text, line)) continue;
      if (indentedCode(before, text, above)) continue;
      if (!/\n[ \t]*\n$/.test(text.slice(from, line))) continue;
      // The parser drops a byte-order mark where it starts reading.
      if (text[line] === '\uFEFF') continue;
      found.cut = line;
      found.lineEnd = lineEnd;
      return;
    }
  };
}

/** Finds the same place among the rendered blocks, and gives each table the text it was read from. */
function place(found: Found, text: string, openFence: { current: OpenFenceCandidate | null }) {
  return (tree: Node) => {
    // Raw HTML is never shown. Taken out here, so the count matches what is drawn.
    const blocks = (tree.children ?? []).filter((node) => node.type !== 'raw');
    tree.children = blocks;
    if (found.cut)
      found.index = blocks.findIndex((node) => (node.position?.start.offset ?? -1) >= found.cut);
    if (openFence.current) {
      const lastPre = blocks[blocks.length - 1];
      const code = lastPre?.children?.find(
        (child) => child.type === 'element' && child.tagName === 'code',
      );
      if (lastPre?.tagName === 'pre' && code) {
        openFence.current.codeProperties = code.properties ?? {};
      } else {
        openFence.current = null;
      }
    }
    attachSource(tree, text);
  };
}

function attachSource(node: Node, source: string) {
  if (node.tagName === 'table') node.data = { ...node.data, source };
  for (const child of node.children ?? []) attachSource(child, source);
}

/**
 * Renders a reply as it grows without reading its finished blocks again. What it
 * returns is always what reading the whole reply returns, with the same keys, so
 * nothing on screen is replaced when it has to go back to the start.
 */
export function createStreamedMarkdown(options: Omit<Options, 'children'>) {
  let source = '';
  // The finished blocks, and the line after them that showed they were finished.
  let proof = '';
  let finished: ReactNode[] = [];
  const finishedCounts = new Map<string, number>();
  let openFence: ActiveOpenFence | null = null;
  const allowOpenFenceFastPath =
    !(options.rehypePlugins && options.rehypePlugins.length > 0) && !options.components?.code;

  const restart = () => {
    source = '';
    proof = '';
    finished = [];
    finishedCounts.clear();
    openFence = null;
  };

  return (reply: string): ReactNode => {
    // Markdown ignores exactly one leading byte-order mark when counting
    // positions. Keep every slice in that coordinate system, but give the
    // parser the original reply so a second mark remains part of the text.
    const text = reply.startsWith('\uFEFF') ? reply.slice(1) : reply;
    if (!text.startsWith(proof)) restart();

    // O(delta) fast path while streaming inside an unclosed top-level fenced
    // code block: avoid re-running unified + remark-gfm from byte 0 on every
    // frame until a closing fence arrives.
    if (openFence && text.startsWith(openFence.prefix)) {
      const scanFrom = Math.min(openFence.lastLineStart, text.length);
      const scan = scanForClosingFence(text, scanFrom, openFence.fenceChar, openFence.fenceLen);
      if (!scan.closed) {
        const rawBody = text.slice(openFence.prefix.length);
        const codeContent = formatOpenFenceBody(rawBody, openFence.indent);
        if (codeContent !== null) {
          openFence.lastLineStart = scan.lastLineStart;
          const codeNode = {
            type: 'element',
            tagName: 'code',
            properties: openFence.codeProperties,
            children: codeContent ? [{ type: 'text', value: codeContent }] : [],
          };
          const preNode = {
            type: 'element',
            tagName: 'pre',
            properties: {},
            children: [codeNode],
          };
          const codeElement = createElement(
            'code',
            openFence.className ? { className: openFence.className } : null,
            codeContent || undefined,
          );
          const preComponent = options.components?.pre;
          const preElement =
            typeof preComponent === 'function'
              ? createElement(
                  preComponent as (props: Record<string, unknown>) => ReactNode,
                  { key: openFence.preKey, node: preNode },
                  codeElement,
                )
              : createElement('pre', { key: openFence.preKey }, codeElement);
          return finished.length
            ? [...finished, ...openFence.prefixBlocks, preElement]
            : openFence.prefixBlocks.length
              ? [...openFence.prefixBlocks, preElement]
              : [preElement];
        }
      }
      openFence = null;
    } else if (openFence) {
      openFence = null;
    }

    const read = (base: number) => {
      const rest = base ? text.slice(base) : text;
      const found: Found = { cut: 0, lineEnd: 0, index: -1 };
      const candidate: { current: OpenFenceCandidate | null } = { current: null };
      let definitions = false;
      const root = Markdown({
        ...options,
        children: base ? rest : reply,
        remarkPlugins: [
          ...(options.remarkPlugins ?? []),
          () => (tree: Node) => {
            definitions = defines(tree);
            if (!definitions) {
              findCut(found, rest)(tree);
              if (allowOpenFenceFastPath) {
                candidate.current = detectOpenFence(tree, rest);
              }
            }
          },
        ],
        rehypePlugins: [...(options.rehypePlugins ?? []), () => place(found, rest, candidate)],
      });
      const children = (root.props as { children?: ReactNode }).children;
      const blocks: ReactNode[] = Array.isArray(children)
        ? children
        : children === undefined
          ? []
          : [children];
      return { found, definitions, blocks, candidate: candidate.current, base };
    };
    let result = read(source.length);
    if (result.definitions && source) {
      restart();
      result = read(0);
    }
    const { found } = result;
    const seen = new Map(finishedCounts);
    const count = (block: ReactNode) => {
      if (!isValidElement(block)) return '';
      const name = String(block.key).replace(/-\d+$/, '');
      const at = seen.get(name) ?? 0;
      seen.set(name, at + 1);
      return `${name}-${at}`;
    };
    const blocks = result.blocks.map((block) => {
      const key = count(block);
      return isValidElement(block) && block.key !== key ? cloneElement(block, { key }) : block;
    });
    const all = finished.length ? [...finished, ...blocks] : blocks;
    let tailStart = 0;
    if (found.cut && found.index > 0) {
      const added = blocks.slice(0, found.index);
      for (const block of added) {
        if (!isValidElement(block)) continue;
        const name = String(block.key).replace(/-\d+$/, '');
        finishedCounts.set(name, (finishedCounts.get(name) ?? 0) + 1);
      }
      finished = [...finished, ...added];
      proof = text.slice(0, source.length + found.lineEnd);
      source = text.slice(0, source.length + found.cut);
      tailStart = found.index;
    }
    if (result.candidate) {
      const tailBlocks = blocks.slice(tailStart);
      const lastBlock = tailBlocks[tailBlocks.length - 1];
      if (isValidElement(lastBlock) && typeof lastBlock.key === 'string') {
        const absBodyStart = result.base + result.candidate.bodyStart;
        const rawClass = result.candidate.codeProperties.className;
        const className = Array.isArray(rawClass)
          ? rawClass.map(String).join(' ')
          : typeof rawClass === 'string'
            ? rawClass
            : undefined;
        const scan = scanForClosingFence(
          text,
          absBodyStart,
          result.candidate.fenceChar,
          result.candidate.fenceLen,
        );
        if (!scan.closed) {
          openFence = {
            prefix: text.slice(0, absBodyStart),
            prefixBlocks: tailBlocks.slice(0, -1),
            preKey: lastBlock.key,
            indent: result.candidate.indent,
            fenceChar: result.candidate.fenceChar,
            fenceLen: result.candidate.fenceLen,
            codeProperties: result.candidate.codeProperties,
            className,
            lastLineStart: scan.lastLineStart,
          };
        }
      }
    }
    return all;
  };
}
