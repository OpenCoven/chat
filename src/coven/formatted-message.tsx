import { memo, type ReactNode, useEffect, useRef, useState } from 'react';
import Markdown, { type Components, defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Disclosure } from '../design/familiars-ui';
import { CopyButton } from './copy-button';
import { LinkReviewScope, ReviewLink } from './external-link-review';
import './formatted-message.css';
import { MarkdownTable, ProseSourceContext } from './markdown-table';
import { usePreferences } from './preferences';
import { segmentToolCalls, toolGroupSummary, toolKind, toolLabel } from './tool-activity';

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

function CodeBlock({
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
        <button
          type="button"
          className="coven-code-wrap"
          aria-pressed={wrap}
          onClick={() => setWrap((value) => !value)}
        >
          Wrap lines
        </button>
        <CopyButton text={text} label={language ? `Copy ${language} code` : 'Copy code'} />
      </div>
      <pre>{children}</pre>
    </div>
  );
}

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

function Prose({ text }: { text: string }) {
  return (
    // Tables resolve their source positions against exactly this text.
    <ProseSourceContext.Provider value={text}>
      <Markdown
        remarkPlugins={plugins}
        components={components}
        skipHtml
        urlTransform={(url, key) =>
          key === 'href' && /^(https?:\/\/|#)/i.test(url) ? defaultUrlTransform(url) : undefined
        }
      >
        {text}
      </Markdown>
    </ProseSourceContext.Provider>
  );
}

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
  if (!result.trim()) return 'no output';
  const lines = result.replace(/\n$/, '').split('\n').length;
  return lines === 1 ? '1 line' : `${lines} lines`;
}

/** Dispatched (bubbling) on a tool row to unfold the group holding it. */
export const REVEAL_EVENT = 'coven:reveal';

/** Consecutive calls from this many on fold into one summary line, when the reader keeps grouping on. */
export const TOOL_GROUP_AT = 2;
/** How many calls the summary line draws as pips before counting the rest. */
const TOOL_PIPS = 12;

/**
 * A run of tool calls. Two or more fold into one line that says what they did
 * ("Ran 4 commands and read 2 files") or are doing ("Running 1 command"), with a pip per call so a failure or the
 * live call shows without opening it; the line expands to the rows.
 */
export function ToolActivity({ rows }: { rows: readonly ToolRow[] }) {
  const { groupTools } = usePreferences();
  const [open, setOpen] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  // Find in the conversation asks a folded group to show the call it landed on.
  useEffect(() => {
    const node = group.current;
    if (!node) return;
    const reveal = () => setOpen(true);
    node.addEventListener(REVEAL_EVENT, reveal);
    return () => node.removeEventListener(REVEAL_EVENT, reveal);
  });
  if (!groupTools || rows.length < TOOL_GROUP_AT) return <ToolRows rows={rows} />;
  const failed = rows.filter((row) => row.isError).length;
  const running = rows.find((row) => row.running);
  const pips = rows.slice(-TOOL_PIPS);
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
            <span className="coven-tool-group-pips" aria-hidden="true">
              {rows.length > TOOL_PIPS ? (
                <span className="coven-tool-group-more">+{rows.length - TOOL_PIPS}</span>
              ) : null}
              {pips.map((row, index) => (
                <span
                  key={`${index}-${row.name}`}
                  className="coven-tool-pip"
                  data-kind={toolKind(row.name)}
                  data-error={row.isError || undefined}
                  data-running={row.running || undefined}
                />
              ))}
            </span>
            {running ? (
              <span className="coven-tool-state coven-tool-state--running">
                Running {toolLabel(running.name)}
              </span>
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
}

function ToolRowItem({ row }: { row: ToolRow }) {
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
            <span className="coven-tool-glyph" aria-hidden="true" />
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
}

function ToolRows({ rows }: { rows: readonly ToolRow[] }) {
  const [open, setOpen] = useState(false);
  const earlier = useRef<HTMLDivElement>(null);
  // Find in the conversation asks a folded run to show the call it landed on.
  useEffect(() => {
    const node = earlier.current;
    if (!node) return;
    const reveal = () => setOpen(true);
    node.addEventListener(REVEAL_EVENT, reveal);
    return () => node.removeEventListener(REVEAL_EVENT, reveal);
  });
  const folds = rows.length > TOOL_FOLD_AT;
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
}

export const FormattedMessage = memo(function FormattedMessage({ text }: { text: string }) {
  const segments = segmentToolCalls(text);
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
  return (
    <LinkReviewScope>
      <div className="coven-formatted">{blocks}</div>
    </LinkReviewScope>
  );
});
