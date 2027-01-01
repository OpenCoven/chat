import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Components, defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Disclosure, FamButton } from '../design/familiars-ui';
import { CopyButton } from './copy-button';
import { LinkReviewScope, ReviewLink, useLinkReviewHost } from './external-link-review';
import './formatted-message.css';
import { MarkdownTable } from './markdown-table';
import { usePreferences } from './preferences';
import { createStreamedMarkdown } from './streamed-markdown';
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

const Prose = memo(function Prose({ text }: { text: string }) {
  const [renderMarkdown] = useState(() =>
    createStreamedMarkdown({
      remarkPlugins: plugins,
      components,
      skipHtml: true,
      urlTransform: markdownUrlTransform,
    }),
  );
  return useMemo(() => renderMarkdown(text), [renderMarkdown, text]);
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
  // The first group wraps a previously standalone row. Keep the reader's
  // expansion here so it survives that change of parent.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback(
    (key: string, next: boolean) => {
      setExpanded((current) => {
        const updated = new Set(current);
        if (next) updated.add(key);
        else updated.delete(key);
        return updated;
      });
      if (!grouped) setOpen(next);
    },
    [grouped],
  );
  const focus = useRef<{ call: string; index: number } | null>(null);
  const calls = <ToolRows focus={focus} rows={rows} expanded={expanded} toggle={toggle} />;
  if (!grouped) return calls;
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
        <div className="coven-tool-group-rows">{calls}</div>
      </Disclosure>
    </div>
  );
});

function callKey(row: ToolRow, index: number) {
  // Structured ids are positions in the transcript and may be reused. A
  // result can arrive later without changing which input the reader opened.
  return JSON.stringify([row.id ?? index, row.name, row.args]);
}

type CallFocus = { current: { call: string; index: number } | null };
type ToggleCall = (key: string, next: boolean) => void;

const ToolRowItem = memo(function ToolRowItem({
  row,
  call,
  expanded,
  toggle,
  focus,
}: {
  row: ToolRow;
  call: string;
  expanded: boolean;
  toggle: ToggleCall;
  focus: CallFocus;
}) {
  const name = toolLabel(row.name);
  // When React moves a row between lists, its old controls unmount before
  // their replacements attach. Carry focus only across that same commit.
  const trackFocus = useCallback(
    (node: HTMLLIElement | null) => {
      if (!node) return;
      const pending = focus.current;
      if (pending?.call === call && document.activeElement === document.body) {
        focus.current = null;
        // A focused but collapsed call can move under a closed disclosure.
        // Keep it closed and focus the outermost visible trigger instead.
        let target: HTMLButtonElement | null | undefined =
          node.querySelectorAll('button')[pending.index];
        while (target) {
          const hidden: Element | null = target.closest('.fr-disclosure-panel[hidden]');
          if (!hidden) break;
          target = hidden.parentElement?.querySelector<HTMLButtonElement>(':scope > button');
        }
        target?.focus({ preventScroll: true });
      }
      return () => {
        if (!node.contains(document.activeElement)) return;
        if (!(document.activeElement instanceof HTMLButtonElement)) return;
        const index = Array.from(node.querySelectorAll('button')).indexOf(document.activeElement);
        if (index < 0) return;
        const saved = { call, index };
        focus.current = saved;
        queueMicrotask(() => {
          if (focus.current === saved) focus.current = null;
        });
      };
    },
    [call, focus],
  );
  return (
    <li
      ref={trackFocus}
      className="coven-tool"
      data-find-id={row.id}
      data-error={row.isError || undefined}
      data-running={row.running || undefined}
    >
      <Disclosure
        label={name}
        summary={row.args}
        open={expanded}
        onOpenChange={(next) => toggle(call, next)}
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

const ToolRows = memo(function ToolRows({
  rows,
  expanded,
  toggle,
  focus,
}: {
  rows: readonly ToolRow[];
  expanded: ReadonlySet<string>;
  toggle: ToggleCall;
  focus: CallFocus;
}) {
  const item = (row: ToolRow, index: number) => {
    const call = callKey(row, index);
    return (
      <ToolRowItem
        focus={focus}
        key={call}
        call={call}
        row={row}
        expanded={expanded.has(call)}
        toggle={toggle}
      />
    );
  };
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
  // Reveal only calls that just moved behind the fold. A reader's explicit
  // collapse stands when a later, unopened call moves there too.
  const [previousFirst, setPreviousFirst] = useState(0);
  if (first !== previousFirst) {
    setPreviousFirst(first);
    for (let index = previousFirst; index < first; index++) {
      const row = rows[index];
      if (row && expanded.has(callKey(row, index))) {
        setOpen(true);
        break;
      }
    }
  }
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
                {rows.slice(0, first).map(item)}
              </ul>
            </div>
          </Disclosure>
        </li>
      ) : null}
      {rows.slice(first).map((row, offset) => item(row, first + offset))}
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
