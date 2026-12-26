import { Fragment, memo, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import Markdown, { type Components, defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Disclosure, FamButton } from '../design/familiars-ui';
import { CopyButton } from './copy-button';
import { LinkReviewScope, ReviewLink, useLinkReviewHost } from './external-link-review';
import './formatted-message.css';
import { MarkdownTable, ProseSourceContext } from './markdown-table';
import { usePreferences } from './preferences';
import { segmentToolCalls, toolGroupSummary, toolLabel } from './tool-activity';

/**
 * The shape of the syntax-tree node react-markdown hands a component. Typed
 * structurally so this file needs no `hast` dependency of its own.
 */
type TreeNode = Readonly<{
  type: string;
  value?: string | undefined;
  tagName?: string | undefined;
  properties?: Readonly<Record<string, unknown>> | undefined;
  children?: readonly TreeNode[] | undefined;
}>;

/** The text a fenced block would copy: its nodes' text, exactly as written. */
function treeText(node: TreeNode | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(treeText).join('');
}

function codeLanguage(code: TreeNode | undefined): string | undefined {
  const classes = code?.properties?.className;
  const list = Array.isArray(classes) ? classes.map(String) : [];
  return list.find((name) => name.startsWith('language-'))?.slice('language-'.length);
}

const CodeBlock = memo(function CodeBlock({
  language,
  text,
  children,
}: {
  language: string | undefined;
  text: string;
  children: ReactNode;
}) {
  const [wrap, setWrap] = useState(false);
  return (
    <div className="coven-code" data-language={language} data-wrap={wrap}>
      <div className="coven-code-bar">
        <span className="coven-code-lang" title={language}>
          {language ?? 'code'}
        </span>
        <FamButton
          variant="ghost"
          size="sm"
          className="coven-code-wrap"
          aria-pressed={wrap}
          onClick={() => setWrap((value) => !value)}
        >
          Wrap lines
        </FamButton>
        <CopyButton text={text} label={language ? `Copy ${language} code` : 'Copy code'} />
      </div>
      <pre>{children}</pre>
    </div>
  );
});

const components: Components = {
  a({ href, children, title }) {
    if (!href) return <span>{children}</span>;
    return href.startsWith('#') ? (
      <a href={href} title={title}>
        {children}
      </a>
    ) : (
      // An external address opens only from its review, never straight from the message.
      <ReviewLink destination={href}>{children}</ReviewLink>
    );
  },
  img({ alt }) {
    return <span className="coven-markdown-image">{alt ? `[Image: ${alt}]` : '[Image]'}</span>;
  },
  pre({ children, node }) {
    const tree: TreeNode | undefined = node;
    const code = tree?.children?.find(
      (child) => child.type === 'element' && child.tagName === 'code',
    );
    const language = codeLanguage(code);
    const text = treeText(code).replace(/\n$/, '');
    return (
      <CodeBlock language={language} text={text}>
        {children}
      </CodeBlock>
    );
  },
  table({ children, node }) {
    return <MarkdownTable node={node}>{children}</MarkdownTable>;
  },
};
const plugins = [remarkGfm];

function markdownUrlTransform(url: string, key: string): string | undefined {
  return key === 'href' && /^(https?:\/\/|#)/i.test(url) ? defaultUrlTransform(url) : undefined;
}

// A definition, even inside a quote or a list, applies to the whole reply.
const REFERENCE_OR_FOOTNOTE_DEF = /^[\s>*+\-\d.)]*\[[^\]]+\]:/m;
// Raw HTML can run on past blank lines, and a fence inside it isn't one.
const RAW_HTML = /^[\s>*+\-\d.)]*<[a-z/!?]/im;
const INDENTED_CODE = /^(?: {4}|\t)/;
const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;
const LIST_ITEM = /^\s{0,3}(?:[-*+]|\d+[.)])(?:\s|$)/;

/**
 * Splits a reply where a blank line ends a top-level block, so while it streams
 * only its last block is read again. The parts must render exactly as the whole
 * would: where that isn't certain, the text stays in one piece.
 */
export function splitMarkdownBlocks(text: string): readonly string[] {
  if (!text.includes('\n\n') || REFERENCE_OR_FOOTNOTE_DEF.test(text) || RAW_HTML.test(text)) {
    return [text];
  }
  const lines = text.split('\n');
  const blocks: string[] = [];
  let blockStart = 0;
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let inList = false;
  let inBlockquote = false;
  let lastLine = '';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (fenceChar) {
      const trimmed = line.trim();
      if (
        !INDENTED_CODE.test(line) &&
        trimmed.length >= fenceLen &&
        trimmed.startsWith(fenceChar.repeat(fenceLen)) &&
        trimmed.replaceAll(fenceChar, '') === ''
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    const openFence = FENCE_OPEN.exec(line);
    if (openFence?.[1]) {
      const marker = openFence[1];
      const char = marker[0] as '`' | '~';
      // Backtick info strings cannot contain backticks in CommonMark.
      if (char === '~' || !line.slice(openFence.index + openFence[0].length).includes('`')) {
        fenceChar = char;
        fenceLen = marker.length;
        continue;
      }
    }
    if (line.trim() === '') {
      // Find the next non-blank line to decide if a top-level split is safe.
      let nextIdx = i + 1;
      while (nextIdx < lines.length && (lines[nextIdx] ?? '').trim() === '') nextIdx += 1;
      if (nextIdx >= lines.length) break;
      const nextLine = lines[nextIdx] ?? '';
      const indented = nextLine.startsWith('  ') || nextLine.startsWith('\t');
      const listContinuation = inList && LIST_ITEM.test(nextLine);
      const quoteContinuation = inBlockquote && nextLine.trimStart().startsWith('>');
      // Indented code changes how the parser reads the line after it.
      const afterCode = INDENTED_CODE.test(lastLine);
      if (!indented && !listContinuation && !quoteContinuation && !afterCode) {
        const chunk = lines.slice(blockStart, i).join('\n');
        if (chunk.trim()) blocks.push(chunk);
        blockStart = nextIdx;
        inList = false;
        inBlockquote = false;
        i = nextIdx - 1;
      }
      continue;
    }
    // A line with no indent can still belong to the item above it.
    if (LIST_ITEM.test(line)) inList = true;
    inBlockquote = line.trimStart().startsWith('>');
    lastLine = line;
  }

  const tail = lines.slice(blockStart).join('\n');
  if (tail.trim() || !blocks.length) blocks.push(tail);
  return blocks;
}

const MemoProseBlock = memo(function MemoProseBlock({ text }: { text: string }) {
  return (
    // Tables resolve their source positions against exactly this block's text.
    <ProseSourceContext.Provider value={text}>
      <Markdown
        remarkPlugins={plugins}
        components={components}
        skipHtml
        urlTransform={markdownUrlTransform}
      >
        {text}
      </Markdown>
    </ProseSourceContext.Provider>
  );
});

const Prose = memo(function Prose({ text }: { text: string }) {
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text]);
  return (
    <>
      {blocks.map((block, index) => (
        // The line break Markdown leaves between blocks: a copied or quoted selection includes it.
        // biome-ignore lint/suspicious/noArrayIndexKey: finished blocks never move or change.
        <Fragment key={index}>
          {index ? '\n' : null}
          <MemoProseBlock text={block} />
        </Fragment>
      ))}
    </>
  );
});

/**
 * One tool call. Prose-derived rows carry only `name` and `args`; rows the
 * runtime reported as data may add the full input (`raw`) and, once the
 * harness reports it, the outcome.
 */
export type ToolRow = Readonly<{
  /** The message this call came from, when the runtime reported it as data. */
  id?: string | undefined;
  name: string;
  args: string;
  raw?: string | undefined;
  result?: string | undefined;
  isError?: boolean | undefined;
  /** The call the live run is executing right now. */
  running?: boolean | undefined;
}>;

/** A run of more than this many consecutive calls folds to its newest ones. */
export const TOOL_FOLD_AT = 10;
/** How many of the newest calls a folded run keeps in view. */
export const TOOL_FOLD_KEEP = 6;

/** The fold control's label, naming what it hides and how much of it failed. */
export function toolFoldLabel(hidden: number, failed: number): string {
  const calls = `${hidden} earlier tool ${hidden === 1 ? 'call' : 'calls'}`;
  return failed ? `Show ${calls} (${failed} failed)` : `Show ${calls}`;
}

/** How much a reported result holds, so a collapsed row says whether it is worth opening. */
export function resultSize(result: string): string {
  if (!/\S/.test(result)) return 'no output';
  const end = result.endsWith('\n') ? result.length - 1 : result.length;
  let lines = 1;
  for (let i = 0; i < end; i += 1) {
    if (result.charCodeAt(i) === 10) lines += 1;
  }
  return lines === 1 ? '1 line' : `${lines} lines`;
}

/** Dispatched (bubbling) on a tool row to unfold the group holding it. */
export const REVEAL_EVENT = 'coven:reveal';

/** Consecutive calls from this many on fold into one summary line, when the reader keeps grouping on. */
export const TOOL_GROUP_AT = 2;

/**
 * A run of tool calls. Two or more fold into one line that says what they did
 * ("Ran 4 commands and read 2 files") or are doing ("Running 1 command"), with a pip per call so a failure or the
 * live call shows without opening it; the line expands to the rows.
 */
export const ToolActivity = memo(function ToolActivity({ rows }: { rows: readonly ToolRow[] }) {
  const { groupTools } = usePreferences();
  const [open, setOpen] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  const grouped = groupTools && rows.length >= TOOL_GROUP_AT;
  // Find in the conversation asks a folded group to show the call it landed on.
  useEffect(() => {
    if (!grouped) return;
    const node = group.current;
    if (!node) return;
    const reveal = () => setOpen(true);
    node.addEventListener(REVEAL_EVENT, reveal);
    return () => node.removeEventListener(REVEAL_EVENT, reveal);
  }, [grouped]);
  if (!grouped) return <ToolRows rows={rows} />;
  const failed = rows.filter((row) => row.isError).length;
  const running = rows.find((row) => row.running);
  const names = (live: boolean) =>
    rows.filter((row) => Boolean(row.running) === live).map((row) => toolLabel(row.name));
  const summary = toolGroupSummary(names(false), names(true));
  return (
    <div
      ref={group}
      className="coven-tool-group"
      data-open={open || undefined}
      data-running={running ? true : undefined}
      data-error={failed ? true : undefined}
    >
      {/* Folded rows stay in the page, hidden, so find can still reach them. */}
      <Disclosure
        label={summary}
        open={open}
        onOpenChange={setOpen}
        className="coven-tool-group-disclosure"
        trailing={
          <>
            {/* On screen the live row under the thread names it; aloud, this line does. */}
            {running ? (
              <span className="coven-sr-only">Running {toolLabel(running.name)}</span>
            ) : null}
            {failed ? <span className="coven-tool-state">{failed} failed</span> : null}
          </>
        }
      >
        <div className="coven-tool-group-rows">
          <ToolRows rows={rows} />
        </div>
      </Disclosure>
    </div>
  );
});

const ToolRowItem = memo(function ToolRowItem({ row }: { row: ToolRow }) {
  const name = toolLabel(row.name);
  return (
    <li
      className="coven-tool"
      data-find-id={row.id}
      data-error={row.isError || undefined}
      data-running={row.running || undefined}
    >
      <Disclosure
        label={name}
        summary={row.args}
        aria-label={`${name} tool arguments`}
        className="coven-tool-details"
        trailing={
          <>
            {row.running ? (
              <span className="coven-tool-state coven-tool-state--running">running</span>
            ) : row.isError ? (
              <span className="coven-tool-state">failed</span>
            ) : null}
            {!row.running && row.result !== undefined ? (
              <span className="coven-tool-size">{resultSize(row.result)}</span>
            ) : null}
          </>
        }
      >
        <section aria-label={`${name} raw arguments`}>
          <div className="coven-tool-section-bar">
            <span className="coven-tool-section-label">Input</span>
            <CopyButton text={row.raw ?? row.args} label={`Copy ${name} input`} />
          </div>
          <pre className="coven-tool-raw">
            <code>{row.raw ?? row.args}</code>
          </pre>
        </section>
        {row.result !== undefined ? (
          <section className="coven-tool-result" aria-label={`${name} result`}>
            <div className="coven-tool-section-bar">
              <span className="coven-tool-section-label">Result</span>
              <CopyButton text={row.result} label={`Copy ${name} result`} />
            </div>
            <pre className="coven-tool-raw">
              <code>{row.result}</code>
            </pre>
          </section>
        ) : null}
      </Disclosure>
    </li>
  );
});

const ToolRows = memo(function ToolRows({ rows }: { rows: readonly ToolRow[] }) {
  const [open, setOpen] = useState(false);
  const earlier = useRef<HTMLDivElement>(null);
  const folds = rows.length > TOOL_FOLD_AT;
  // Find in the conversation asks a folded run to show the call it landed on.
  useEffect(() => {
    if (!folds) return;
    const node = earlier.current;
    if (!node) return;
    const reveal = () => setOpen(true);
    node.addEventListener(REVEAL_EVENT, reveal);
    return () => node.removeEventListener(REVEAL_EVENT, reveal);
  }, [folds]);
  const first = folds ? rows.length - TOOL_FOLD_KEEP : 0;
  const hiddenFailed = rows.slice(0, first).filter((row) => row.isError).length;
  return (
    <ul className="coven-tools" aria-label="Tool activity">
      {folds ? (
        <li className="coven-tools-fold">
          <Disclosure
            label={toolFoldLabel(first, hiddenFailed)}
            open={open}
            onOpenChange={setOpen}
            className="coven-tools-fold-disclosure"
          >
            <div ref={earlier}>
              <ul className="coven-tools" aria-label="Earlier tool activity">
                {rows.slice(0, first).map((row, index) => (
                  <ToolRowItem key={`${index}-${row.name}`} row={row} />
                ))}
              </ul>
            </div>
          </Disclosure>
        </li>
      ) : null}
      {rows.slice(first).map((row, offset) => (
        <ToolRowItem key={`${first + offset}-${row.name}`} row={row} />
      ))}
    </ul>
  );
});

export const FormattedMessage = memo(function FormattedMessage({ text }: { text: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const hasParentScope = useLinkReviewHost(hostRef);
  const segments = useMemo(() => segmentToolCalls(text), [text]);
  const blocks: ReactNode[] = [];
  let pendingTools: ToolRow[] = [];
  const flushTools = () => {
    if (pendingTools.length) {
      blocks.push(<ToolActivity rows={pendingTools} key={`tools-${blocks.length}`} />);
      pendingTools = [];
    }
  };
  for (const segment of segments) {
    if (segment.kind === 'tool') {
      pendingTools.push({ name: segment.name, args: segment.args });
      continue;
    }
    flushTools();
    blocks.push(<Prose text={segment.text} key={`prose-${blocks.length}`} />);
  }
  flushTools();
  const content = (
    <div className="coven-formatted" ref={hostRef}>
      {blocks}
    </div>
  );
  return hasParentScope ? content : <LinkReviewScope>{content}</LinkReviewScope>;
});
