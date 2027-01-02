import { render as mount } from '@testing-library/react';
import { isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { describe, expect, test } from 'vitest';
import { createStreamedMarkdown } from './streamed-markdown';

const options = { remarkPlugins: [remarkGfm], skipHtml: true };
const list = (children: ReactNode): ReactNode[] =>
  Array.isArray(children) ? children : children === undefined ? [] : [children];
const drawn = (blocks: ReactNode) => ({
  keys: list(blocks).map((block) => (isValidElement(block) ? block.key : block)),
  html: renderToStaticMarkup(blocks),
});
const whole = (text: string) =>
  drawn(
    list((Markdown({ ...options, children: text }).props as { children?: ReactNode }).children),
  );

// Whatever a model writes: every kind of block, opened, closed, nested and cut off.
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

function randomReplies(seed: number, rounds: number) {
  let state = seed;
  const pick = (count: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % count;
  };
  let reused = 0;
  for (let round = 0; round < rounds; round += 1) {
    let reply = '';
    for (let line = 3 + pick(9); line > 0; line -= 1) {
      reply += `${LINES[pick(LINES.length)]}\n`;
      if (pick(2)) reply += pick(6) ? '\n' : '  \n';
    }
    const render = createStreamedMarkdown(options);
    let last: ReactNode[] = [];
    // Frames cut the reply anywhere, in the middle of a marker too.
    for (let end = 1 + pick(30); ; end += 1 + pick(30)) {
      const text = reply.slice(0, end);
      const blocks = list(render(text));
      expect(drawn(blocks), JSON.stringify(text)).toEqual(whole(text));
      if (isValidElement(blocks[0]) && blocks[0] === last[0]) reused += 1;
      last = blocks;
      if (end >= reply.length) break;
    }
  }
  return reused;
}

describe('createStreamedMarkdown', () => {
  test('draws random replies at every frame exactly as reading them whole', () => {
    expect(randomReplies(99, 250)).toBeGreaterThan(100);
  }, 60_000);

  test.each([
    [
      'a fence opened on a list line',
      '- ```js\n  a()\n  ```\n\nOut:\n\n```\none\n\ntwo\n```\n\nThen **go**.\n',
    ],
    [
      'a fence indented by a tab',
      '1. Install:\n\t```\n\tx\n\t```\n\n```\none\n\ntwo\n```\n\n**Go**.\n',
    ],
    ['indented code that looks like a fence', '-\n\n\t```\n\n    - deeper\n\n    code\n\nEnd.\n'],
    ['indented code after an empty item', '-\n\n    one\n    - two\n\n    three\n\nEnd.\n'],
    ['a label with an escaped bracket', 'See [a\\]b].\n\nMore.\n\n[a\\]b]: https://example.com\n'],
    ['a line holding only a hard space', 'One\n\u00a0\ntwo.\n\nThree.\n\nFour.\n'],
  ])('draws %s as reading it whole does', (_, reply) => {
    const render = createStreamedMarkdown(options);
    for (let end = 1; end <= reply.length; end += 1) {
      const text = reply.slice(0, end);
      expect(drawn(render(text)), JSON.stringify(text)).toEqual(whole(text));
    }
  });

  test('keeps finished blocks while the last one grows', () => {
    const render = createStreamedMarkdown(options);
    const start = 'First.\n\n```ts\nlet a;\n\nlet b;\n```\n\nThird\nline';
    const before = list(render(start));
    const after = list(render(`${start} grows`));
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[2]);
    expect(after[4]).not.toBe(before[4]);
  });

  test('keeps the place of every block when a definition arrives', () => {
    const render = createStreamedMarkdown(options);
    const start = 'See [notes].\n\n| a |\n| - |\n| 1 |\n\nMore\nwords\n\n';
    const before = drawn(render(start));
    const after = drawn(render(`${start}[notes]: https://example.com\n`));
    expect(after.html).toContain('<a href="https://example.com">');
    expect(after.keys).toEqual(before.keys);
  });

  test.each([
    ['1. one\n\nNext\nline', '1. one\n\n2. two\n'],
    ['1. one\n\nNext\nline', '1. one\n\n   More of one.\n'],
    ['- a\n\nb\n', '- a\n\n'],
    ['One.\n\nTwo\nmore.\n\nThree\nmore.', 'Other.\n\nWords.'],
  ])('reads %j again when it becomes %j', (before, after) => {
    const render = createStreamedMarkdown(options);
    render(before);
    expect(drawn(render(after))).toEqual(whole(after));
  });

  test('keeps a byte-order mark in the middle of a reply', () => {
    const render = createStreamedMarkdown(options);
    for (const text of ['P\n\n\uFEFFq\nr', 'P\n\n\uFEFFq\nr\n\ns\n\nt\nu'])
      expect(drawn(render(text))).toEqual(whole(text));
  });

  test('draws a finished table once, with its exact source, however long the reply grows', () => {
    const drawnTables: string[] = [];
    const rows = '| a | b |\n| - | - |\n| 1 | 2 |';
    const render = createStreamedMarkdown({
      ...options,
      components: {
        table({ node }) {
          const { position, data } = node as unknown as {
            position: { start: { offset: number }; end: { offset: number } };
            data: { source: string };
          };
          drawnTables.push(data.source.slice(position.start.offset, position.end.offset));
          return null;
        },
      },
    });
    const Reply = ({ text }: { text: string }) => render(text);
    const start = `One.\n\n${rows}\n\nTwo.\n\n${rows}\n\nThree\nlines`;
    const view = mount(<Reply text={start} />);
    for (const more of [' more', ' more words', ' more words.\n\nFour\nfive'])
      view.rerender(<Reply text={start + more} />);
    expect(drawnTables).toEqual([rows, rows]);
  });

  test('streams a 200-line fenced code block with O(1) Markdown parses and exact equivalence', () => {
    let parses = 0;
    const countParses = () => () => {
      parses += 1;
    };
    const render = createStreamedMarkdown({
      ...options,
      remarkPlugins: [remarkGfm, countParses],
    });
    let text = 'Intro paragraph.\n\n```ts\n';
    expect(drawn(render(text))).toEqual(whole(text));
    expect(parses).toBe(1);
    for (let i = 0; i < 200; i += 1) {
      text += `export const line${i} = ${i};\n`;
      const result = render(text);
      if (i === 0 || i === 1 || i === 50 || i === 199) {
        expect(drawn(result)).toEqual(whole(text));
      }
    }
    // Streaming 200 lines inside the unclosed fence must not re-run remark.
    expect(parses).toBe(1);
    text += '```\n\nDone.';
    expect(drawn(render(text))).toEqual(whole(text));
    expect(parses).toBe(2);
  });

  test('preserves custom pre component identity and node shape across open and closed fences', () => {
    let parses = 0;
    const countParses = () => () => {
      parses += 1;
    };
    const customOptions = {
      ...options,
      remarkPlugins: [remarkGfm, countParses],
      components: {
        pre({ children, node }: { children?: ReactNode; node?: unknown }) {
          const code = (
            node as {
              children?: Array<{
                tagName?: string;
                properties?: { className?: string[] };
                children?: Array<{ value?: string }>;
              }>;
            }
          )?.children?.find((child) => child.tagName === 'code');
          const lang = code?.properties?.className?.[0] ?? 'none';
          const raw = code?.children?.map((c) => c.value ?? '').join('') ?? '';
          return (
            <div data-lang={lang} data-len={raw.length}>
              <pre>{children}</pre>
            </div>
          );
        },
      },
    };
    const render = createStreamedMarkdown(customOptions);
    const wholeCustomOptions = { ...customOptions, remarkPlugins: [remarkGfm] };
    const wholeCustom = (text: string) =>
      drawn(
        list(
          (Markdown({ ...wholeCustomOptions, children: text }).props as { children?: ReactNode })
            .children,
        ),
      );
    let text = '```rust\n';
    expect(drawn(render(text))).toEqual(wholeCustom(text));
    for (let i = 0; i < 30; i += 1) {
      text += `let x_${i} = ${i};\n`;
      expect(drawn(render(text))).toEqual(wholeCustom(text));
    }
    expect(parses).toBe(1);
    text += '```\n';
    expect(drawn(render(text))).toEqual(wholeCustom(text));
    expect(parses).toBe(2);
  });
});
