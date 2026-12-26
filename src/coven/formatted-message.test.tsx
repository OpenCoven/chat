import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { watchNavigation } from '../test/watch-navigation';
import { projectEvents } from './events';
import {
  FormattedMessage,
  REVEAL_EVENT,
  resultSize,
  splitMarkdownBlocks,
  TOOL_FOLD_KEEP,
  ToolActivity,
  toolFoldLabel,
} from './formatted-message';
import { DEFAULT_PREFERENCES, PreferencesContext } from './preferences';

/** Row-level behaviour, with grouping off so each call renders as its own row. */
const ungrouped = {
  wrapper: ({ children }: { children: ReactNode }) => (
    <PreferencesContext.Provider value={{ ...DEFAULT_PREFERENCES, groupTools: false }}>
      {children}
    </PreferencesContext.Provider>
  ),
};

test('renders headings, emphasis, lists, quotes, and fenced code as formatted text', () => {
  const { container } = render(
    <FormattedMessage
      text={
        '## Summary\n\n**Strong** and *gentle* with `inline()`.\n\n1. First\n2. Second\n\n- Item\n\n> Quoted\n\n```ts\nconst result = "<safe>";\n```'
      }
    />,
  );
  expect(screen.getByRole('heading', { name: 'Summary', level: 2 })).toBeInTheDocument();
  expect(container.querySelector('strong')).toHaveTextContent('Strong');
  expect(container.querySelector('em')).toHaveTextContent('gentle');
  expect(container.querySelector('ol')).toHaveTextContent('First');
  expect(container.querySelector('ul')).toHaveTextContent('Item');
  expect(container.querySelector('blockquote')).toHaveTextContent('Quoted');
  expect(container.querySelector('pre code.language-ts')).toHaveTextContent(
    'const result = "<safe>";',
  );
  expect(container.querySelector('p code')).toHaveTextContent('inline()');
});

test('renders GitHub tables, strikethrough, and noninteractive task lists', () => {
  const { container } = render(
    <FormattedMessage
      text={
        '| Name | State |\n| --- | --- |\n| Item | **Ready** |\n\n~~Old~~\n\n- [x] Completed\n- [ ] Pending'
      }
    />,
  );
  expect(screen.getByRole('columnheader', { name: 'Name' })).toBeInTheDocument();
  expect(screen.getByRole('cell', { name: 'Ready' })).toBeInTheDocument();
  expect(container.querySelector('del')).toHaveTextContent('Old');
  const checkboxes = screen.getAllByRole('checkbox');
  expect(checkboxes[0]).toBeChecked();
  expect(checkboxes[1]).not.toBeChecked();
  for (const checkbox of checkboxes) expect(checkbox).toBeDisabled();
});

test('keeps external links separate from the app and blocks active markup or tracking images', () => {
  const { container } = render(
    <FormattedMessage
      text={
        '[Docs](https://example.com/docs)\n\n[unsafe](javascript:alert%281%29)\n\n[local](file:///etc/passwd)\n\n[relative](/settings)\n\n![Tracking image](https://example.com/pixel.png)\n\n<script>alert("bad")</script>\n\n<iframe src="https://example.com"></iframe>'
      }
    />,
  );
  // The one surviving link carries no address the webview could open by itself.
  const link = screen.getByRole('link', { name: 'Docs' });
  expect(link).not.toHaveAttribute('href');
  expect(link).not.toHaveAttribute('target');
  expect(link).toHaveAttribute('aria-haspopup', 'dialog');
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(container.querySelector('a[href], script, iframe, img')).toBeNull();
  expect(screen.getByText(/Tracking image/)).toBeInTheDocument();
});

test('an external link opens nothing until the reader reviews its destination', () => {
  const navigation = watchNavigation();
  try {
    render(<FormattedMessage text="Read [the docs](https://example.com/docs)." />);
    const link = screen.getByRole('link', { name: 'the docs' });
    fireEvent.click(link);
    fireEvent(link, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    fireEvent.click(link, { metaKey: true });
    expect(navigation.opened).toEqual([]);
    const review = screen.getByRole('dialog', { name: 'Open this link?' });
    fireEvent.click(within(review).getByRole('link', { name: 'Open' }));
    expect(navigation.opened).toEqual(['https://example.com/docs']);
  } finally {
    navigation.stop();
  }
});

test('handles incomplete streamed Markdown and updates to the complete message', () => {
  const view = render(<FormattedMessage text={'### Progress\n\n```js\nconst value ='} />);
  expect(view.container.querySelector('pre code')).toHaveTextContent('const value =');
  view.rerender(
    <FormattedMessage text={'### Progress\n\n```js\nconst value = 1;\n```\n\n**Done**'} />,
  );
  expect(screen.getAllByRole('heading', { name: 'Progress' })).toHaveLength(1);
  expect(view.container.querySelectorAll('pre')).toHaveLength(1);
  expect(view.container.querySelector('strong')).toHaveTextContent('Done');
});

test('lifts tool activity summaries out of prose into labelled rows', () => {
  render(
    <FormattedMessage
      text={
        'I will check access first.✶ Bash(gh auth status 2>&1 | head -30; echo "---ORGS---"; gh api user/orgs ...)✶ Bash(find . -iname "*.html" 2>/dev/null ...)Then I will build the site.\n✶ Read(src/index.html)\nDone.'
      }
    />,
    ungrouped,
  );
  const lists = screen.getAllByRole('list', { name: 'Tool activity' });
  const rows = screen.getAllByRole('listitem');
  expect(lists).toHaveLength(2);
  expect(rows).toHaveLength(3);
  expect(lists[0]).toContainElement(rows[1] as HTMLElement);
  expect(lists[1]).toContainElement(rows[2] as HTMLElement);
  expect(rows[0]).toHaveTextContent('Bash');
  expect(rows[0]).toHaveTextContent(
    'gh auth status 2>&1 | head -30; echo "---ORGS---"; gh api user/orgs ...',
  );
  expect(rows[1]).toHaveTextContent('find . -iname "*.html" 2>/dev/null ...');
  expect(rows[2]).toHaveTextContent('Read');
  expect(rows[2]).toHaveTextContent('src/index.html');
  const paragraphs = Array.from(document.querySelectorAll('.coven-formatted p')).map(
    (node) => node.textContent,
  );
  expect(paragraphs).toEqual([
    'I will check access first.',
    'Then I will build the site.',
    'Done.',
  ]);
  expect(document.body.textContent).not.toContain('✶');
});

test('leaves ordinary prose, parenthesised asides, and code untouched when no tool marker is present', () => {
  const { container } = render(
    <FormattedMessage text={'Check the tooling (GitHub org, hosting) and `run(x)` twice.'} />,
  );
  expect(screen.queryByRole('list')).not.toBeInTheDocument();
  expect(container.querySelector('p')).toHaveTextContent(
    'Check the tooling (GitHub org, hosting) and run(x) twice.',
  );
});

test('crossed-tools calls have concise, independently expandable native argument details', () => {
  const args = '  echo "<script>alert(1)</script>" && printf \'[link](https://example.com)\'  ';
  const { container } = render(
    <FormattedMessage text={`Before.⚒ Bash(${args})⚒\uFE0F Read(src/app.ts)After.`} />,
    ungrouped,
  );
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  const summary = screen.getByRole('button', { name: 'Bash tool arguments: Bash' });
  expect(summary.tagName).toBe('BUTTON');
  expect(summary).toHaveAttribute('type', 'button');
  expect(summary).toHaveAttribute('aria-expanded', 'false');
  expect(summary.querySelector('.fr-disclosure-summary')?.textContent).toBe(args);
  expect(screen.getByLabelText('Bash raw arguments').querySelector('pre')?.textContent).toBe(args);
  expect(screen.getByLabelText('Bash raw arguments')).not.toBeVisible();

  fireEvent.click(summary);
  expect(summary).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByLabelText('Bash raw arguments')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Read tool arguments: Read' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  expect(container.querySelector('script, a')).toBeNull();
  fireEvent.click(summary);
  expect(summary).toHaveAttribute('aria-expanded', 'false');
  expect(Array.from(container.querySelectorAll('p'), (node) => node.textContent)).toEqual([
    'Before.',
    'After.',
  ]);
});

test('raw details retain multiline, empty, and truncated arguments without formatting them', () => {
  const args = ' \tfirst\nsecond  ';
  render(<FormattedMessage text={`⚒ Edit(${args})✳ Read()✶ Bash(echo "unfinished`} />, ungrouped);
  expect(screen.getByLabelText('Edit raw arguments').querySelector('pre')?.textContent).toBe(args);
  expect(screen.getByLabelText('Read raw arguments').querySelector('pre')?.textContent).toBe('');
  expect(screen.getByLabelText('Bash raw arguments').querySelector('pre')?.textContent).toBe(
    'echo "unfinished',
  );
});

test('keeps crossed-tools examples inside fenced code out of activity rows', () => {
  const { container } = render(
    <FormattedMessage text={'```sh\n⚒ Bash(echo "example")\n```\n\n⚒ Read(real.ts)'} />,
  );
  expect(container.querySelector('pre code.language-sh')).toHaveTextContent(
    '⚒ Bash(echo "example")',
  );
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Read tool arguments: Read' })).toBeInTheDocument();
});

test('structured rows show the full input and the result once reported, and mark failures', () => {
  const raw = JSON.stringify({ command: 'ls -la', description: 'List' }, null, 2);
  const { container } = render(
    <div className="coven-formatted">
      <ToolActivity
        rows={[
          { name: 'Bash', args: 'ls -la', raw },
          { name: 'Read', args: 'src/app.ts', result: 'file body' },
          { name: 'Grep', args: 'false', result: 'exit 1', isError: true },
        ]}
      />
    </div>,
    ungrouped,
  );
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByLabelText('Bash raw arguments').querySelector('pre')?.textContent).toBe(raw);
  expect(screen.getByRole('button', { name: 'Copy Bash input', hidden: true })).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Copy Bash result', hidden: true }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Copy Read result', hidden: true }),
  ).toBeInTheDocument();
  expect(screen.getByLabelText('Read result')).toHaveTextContent(/^Result/);
  expect(screen.queryByLabelText('Bash result')).toBeNull();
  expect(screen.getByLabelText('Read result')).toHaveTextContent('file body');
  expect(screen.getByLabelText('Read result')).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Read tool arguments: Read' }));
  expect(screen.getByLabelText('Read result')).toBeVisible();
  const failed = container.querySelectorAll('.coven-tool[data-error]');
  expect(failed).toHaveLength(1);
  expect(failed[0]).toHaveTextContent('failed');
  expect(failed[0]?.querySelector('.coven-tool-result')).toHaveTextContent('exit 1');
});

test('fenced code names its language and copies the block without the trailing newline', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    const { container } = render(
      <FormattedMessage text={'Run:\n\n```sh\necho "hi"\nls\n```\n\n```\nplain\n```'} />,
    );
    expect(container.querySelectorAll('.coven-code')).toHaveLength(2);
    expect(container.querySelector('.coven-code-lang')).toHaveTextContent('sh');
    expect(container.querySelectorAll('.coven-code-lang')[1]).toHaveTextContent('code');
    fireEvent.click(screen.getByRole('button', { name: 'Copy sh code' }));
    expect(writeText).toHaveBeenCalledWith('echo "hi"\nls');
    await screen.findByText('Copied');
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(writeText).toHaveBeenLastCalledWith('plain');
    // The copy control never becomes part of the code a reader selects.
    expect(container.querySelector('pre')?.textContent).toBe('echo "hi"\nls\n');
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

test('marks the call a live run is executing as running', () => {
  render(
    <ToolActivity
      rows={[
        { name: 'Read', args: 'a.ts', result: 'ok' },
        { name: 'Bash', args: 'ls', running: true },
      ]}
    />,
    ungrouped,
  );
  const rows = screen.getAllByRole('listitem');
  expect(rows[0]).not.toHaveAttribute('data-running');
  expect(rows[1]).toHaveAttribute('data-running', 'true');
  expect(rows[1]).toHaveTextContent('running');
  expect(screen.queryByText('failed')).not.toBeInTheDocument();
});

test('folds a long run of calls to its newest, naming what it hides and how much failed', () => {
  const rows = Array.from({ length: 14 }, (_, index) => ({
    name: index % 2 ? 'Read' : 'Bash',
    args: `step ${index}`,
    result: 'ok',
    ...(index === 1 || index === 4 ? { isError: true } : {}),
  }));
  render(<ToolActivity rows={rows} />, ungrouped);
  const calls = () =>
    screen.getAllByRole('listitem').filter((item) => item.classList.contains('coven-tool'));
  expect(calls()).toHaveLength(TOOL_FOLD_KEEP);
  // The earlier calls stay in the page but hidden until the fold opens.
  for (const node of screen.getAllByText('step 0')) expect(node).not.toBeVisible();
  expect(screen.getAllByText('step 13').length).toBeGreaterThan(0);
  const fold = screen.getByRole('button', { name: 'Show 8 earlier tool calls (2 failed)' });
  expect(fold).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(fold);
  expect(calls()).toHaveLength(14);
  expect(screen.getAllByText('step 0').length).toBeGreaterThan(0);
  // The label stays put; aria-expanded carries the state.
  expect(
    screen.getByRole('button', { name: 'Show 8 earlier tool calls (2 failed)' }),
  ).toHaveAttribute('aria-expanded', 'true');
  expect(toolFoldLabel(1, 0)).toBe('Show 1 earlier tool call');
});

test('a folded run opens when find asks for one of its earlier calls', () => {
  const rows = Array.from({ length: 14 }, (_, index) => ({
    id: `c${index}`,
    name: 'Bash',
    args: `step ${index}`,
  }));
  const { container } = render(<ToolActivity rows={rows} />, ungrouped);
  const row = container.querySelector('[data-find-id="c0"]') as HTMLElement;
  expect(row).not.toBeVisible();
  act(() => {
    row.dispatchEvent(new Event(REVEAL_EVENT, { bubbles: true }));
  });
  expect(screen.getByRole('button', { name: /earlier tool calls/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  expect(row).toBeVisible();
});

test('does not fold a short run of calls', () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({ name: 'Bash', args: `step ${index}` }));
  render(<ToolActivity rows={rows} />, ungrouped);
  expect(screen.getAllByRole('listitem')).toHaveLength(10);
  expect(screen.queryByRole('button', { name: /earlier tool/ })).not.toBeInTheDocument();
});

test('a collapsed row says how much its result holds, and nothing while it is running', () => {
  expect(resultSize('')).toBe('no output');
  expect(resultSize('   \n')).toBe('no output');
  expect(resultSize('one')).toBe('1 line');
  expect(resultSize('a\nb\nc\n')).toBe('3 lines');
  render(
    <ToolActivity
      rows={[
        { name: 'Read', args: 'a.ts', result: 'a\nb\nc' },
        { name: 'Grep', args: 'x', result: '', isError: true },
        { name: 'Bash', args: 'ls', running: true },
        { name: 'Write', args: 'b.ts' },
      ]}
    />,
    ungrouped,
  );
  const rows = screen.getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('3 lines');
  expect(rows[1]).toHaveTextContent('failed');
  expect(rows[1]).toHaveTextContent('no output');
  expect(rows[2]).not.toHaveTextContent(/line|output/);
  expect(rows[3]).not.toHaveTextContent(/line|output/);
});

test("an author's link title never stands in for the destination", () => {
  render(
    <FormattedMessage
      text={'See [docs](https://evil.example/docs "https://good.example/docs").'}
    />,
  );
  const link = screen.getByRole('link', { name: 'docs' });
  expect(link).not.toHaveAttribute('title');
  fireEvent.click(link);
  const review = screen.getByRole('dialog', { name: 'Open this link?' });
  expect(within(review).getByText('evil.example')).toBeInTheDocument();
  expect(review).not.toHaveTextContent('good.example');
});

test('names a call whose runtime name is only whitespace "Tool" instead of throwing', () => {
  const { messages } = projectEvents([
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'toolu_blank', name: '   ', input: { command: 'ls' } },
          { type: 'tool_use', id: 'toolu_tab', name: '\t', input: { path: 'a.ts' } },
        ],
      },
    },
  ]);
  const rows = messages.flatMap((message) =>
    message.tool ? [{ name: message.tool.name, args: message.tool.args }] : [],
  );
  expect(rows.map((row) => row.name)).toEqual(['   ', '\t']);
  // One row on its own, then the grouped summary over both.
  const single = render(<ToolActivity rows={rows.slice(0, 1)} />, ungrouped);
  expect(screen.getByRole('button', { name: 'Tool tool arguments: Tool' })).toBeVisible();
  single.unmount();
  render(<ToolActivity rows={rows} />);
  const summary = screen.getByRole('button', { name: /^Called Tool/ });
  fireEvent.click(summary);
  expect(screen.getAllByRole('button', { name: 'Tool tool arguments: Tool' }).length).toBe(2);
});

describe('grouped tool calls', () => {
  const lint = { name: 'Bash', args: 'pnpm lint' };
  const rows = [
    lint,
    { name: 'Read', args: 'src/app.ts' },
    { name: 'Bash', args: 'pnpm test', isError: true },
  ];

  test('fold two or more calls into one summary line that opens to the rows', () => {
    render(<ToolActivity rows={rows} />);
    const summary = screen.getByRole('button', { name: /Ran 2 commands and read 1 file/ });
    expect(summary).toHaveAttribute('aria-expanded', 'false');
    expect(summary).toHaveTextContent('1 failed');
    expect(
      screen.getByRole('button', { name: 'Read tool arguments: Read', hidden: true }),
    ).not.toBeVisible();
    fireEvent.click(summary);
    expect(summary).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Read tool arguments: Read' })).toBeVisible();
  });

  test('name the live call on the folded line', () => {
    render(<ToolActivity rows={[lint, { name: 'Grep', args: 'TODO', running: true }]} />);
    expect(screen.getByRole('button', { name: /Running Grep/ })).toBeInTheDocument();
  });

  test('say a command is running until it has finished', () => {
    const live = { name: 'Bash', args: 'pnpm test', running: true };
    const read = { name: 'Read', args: 'src/app.ts' };
    const { rerender } = render(<ToolActivity rows={[read, live]} />);
    const summary = screen.getByRole('button', { name: /Running 1 command; read 1 file/ });
    expect(summary).not.toHaveTextContent(/Ran 1 command/);
    rerender(<ToolActivity rows={[read, { ...live, running: false }]} />);
    expect(summary).toHaveTextContent('Ran 1 command and read 1 file');
    expect(summary).not.toHaveTextContent(/Running/);
  });

  test('leave a single call as its own row', () => {
    render(<ToolActivity rows={[lint]} />);
    expect(screen.queryByRole('button', { expanded: false, name: /Ran/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Bash tool arguments: Bash' })).toBeVisible();
  });

  test('unfold when find asks for a call inside', () => {
    const { container } = render(
      <ToolActivity rows={rows.map((row, index) => ({ ...row, id: `c${index}` }))} />,
    );
    const row = container.querySelector('[data-find-id="c1"]');
    expect(row).not.toBeNull();
    act(() => {
      row?.dispatchEvent(new Event(REVEAL_EVENT, { bubbles: true }));
    });
    expect(screen.getByRole('button', { name: /Ran 2 commands/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  test('a tool group reveals its rows when REVEAL_EVENT targets a folded row', () => {
    const { container } = render(
      <ToolActivity rows={rows.map((row, index) => ({ ...row, id: `c${index}` }))} />,
    );
    const trigger = screen.getByRole('button', { name: /Ran 2 commands/ });
    const row = container.querySelector('[data-find-id="c1"]') as HTMLElement;
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(row).not.toBeVisible();
    act(() => {
      row.dispatchEvent(new Event(REVEAL_EVENT, { bubbles: true }));
    });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(row).toBeVisible();
  });
});

describe('splitMarkdownBlocks', () => {
  test('splits paragraphs at blank lines and keeps completed prefixes stable while streaming', () => {
    const first = 'First paragraph.\n\nSecond paragraph.\n\nThird ';
    const next = `${first}paragraph keeps growing`;
    const a = splitMarkdownBlocks(first);
    const b = splitMarkdownBlocks(next);
    expect(a).toEqual(['First paragraph.', 'Second paragraph.', 'Third ']);
    expect(b.slice(0, 2)).toEqual(a.slice(0, 2));
    expect(b[2]).toBe('Third paragraph keeps growing');
  });

  test('does not split inside fenced code blocks containing blank lines', () => {
    const md = 'Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nOutro';
    expect(splitMarkdownBlocks(md)).toEqual([
      'Intro',
      '```ts\nconst a = 1;\n\nconst b = 2;\n```',
      'Outro',
    ]);
  });

  test('keeps an unclosed streaming fence intact as a single block', () => {
    const md = 'Before\n\n```rust\nfn main() {\n\n  println!("hi");';
    expect(splitMarkdownBlocks(md)).toEqual([
      'Before',
      '```rust\nfn main() {\n\n  println!("hi");',
    ]);
  });

  test('falls back to a single block when reference link or footnote definitions are present', () => {
    const md = 'See [docs][ref].\n\n[ref]: https://example.com\n\nMore text';
    expect(splitMarkdownBlocks(md)).toEqual([md]);
    const fnMd = 'Claim[^1].\n\n[^1]: Footnote body.';
    expect(splitMarkdownBlocks(fnMd)).toEqual([fnMd]);
  });

  test('keeps multi-paragraph list items together', () => {
    const md = '1. First item\n\n   Continuation paragraph\n\n2. Second item\n\nAfter list';
    const blocks = splitMarkdownBlocks(md);
    expect(blocks).toEqual([
      '1. First item\n\n   Continuation paragraph\n\n2. Second item',
      'After list',
    ]);
  });

  test('keeps GFM tables intact with exact source slices for table copy', () => {
    const md = 'Summary\n\n| Name | Value |\n| --- | --- |\n| Alpha | 1 |\n\nDone';
    expect(splitMarkdownBlocks(md)).toEqual([
      'Summary',
      '| Name | Value |\n| --- | --- |\n| Alpha | 1 |',
      'Done',
    ]);
  });

  // The parts must render exactly as the whole reply would, whatever the model writes.
  const LINES = [
    'plain text',
    'more *words* here',
    '# Title',
    '## Sub ##',
    '- item',
    '* star',
    '+ plus',
    '1. one',
    '2) two',
    '  continuation',
    '   three',
    '    four code',
    '\ttab',
    '> quote',
    '> - q item',
    '>',
    '```ts',
    '```',
    '~~~',
    '````',
    '  ```',
    '    ```',
    '- ```js',
    '1. ```',
    '  code',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '---',
    '***',
    '===',
    '[ref]: https://a.b',
    '> [ref]: https://a.b',
    'see [ref] and [x](https://y.z)',
    '<div>',
    '</div>',
    '<!-- open',
    'close -->',
    '<pre>',
    '</pre>',
    '<script>',
    '</script>',
    '- [ ] task',
    '- [x] done',
    '[^1]: note',
    'claim[^1]',
    '  - nested',
    '    - deeper',
    '`inline',
    'code` end',
    '**bold',
    'end**',
    'a  ',
    'b\\',
    '<details>',
    '<?php',
    '?>',
    '<![CDATA[',
    ']]>',
    '<!DOCTYPE',
    '<b>',
    '-',
    '1.',
    '> ```',
    'lazy',
    '- [ref]: https://l.m',
    '  [ref]: https://n.o',
  ];

  test('renders random replies the same split as whole', () => {
    let seed = 99;
    const pick = (count: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % count;
    };
    const html = (parts: readonly string[]) => {
      const { container, unmount } = render(
        parts.map((part, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rendered once.
          <Markdown key={index} remarkPlugins={[remarkGfm]} skipHtml>
            {part}
          </Markdown>
        )),
      );
      const out = container.innerHTML.replace(/\s+</g, '<').replace(/\s+/g, ' ').trim();
      unmount();
      return out;
    };
    let split = 0;
    for (let round = 0; round < 500; round += 1) {
      const reply: string[] = [];
      for (let line = 2 + pick(7); line > 0; line -= 1) {
        reply.push(LINES[pick(LINES.length)] ?? '');
        if (pick(2)) reply.push(pick(6) ? '' : '  ');
      }
      const text = reply.join('\n');
      const parts = splitMarkdownBlocks(text);
      if (parts.length < 2) continue;
      split += 1;
      expect(html(parts), JSON.stringify(text)).toBe(html([text]));
    }
    expect(split).toBeGreaterThan(40);
  }, 30_000);
});
