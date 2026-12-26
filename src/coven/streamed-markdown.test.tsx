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

  test('starts again when the text is replaced', () => {
    const render = createStreamedMarkdown(options);
    render('One.\n\nTwo\nmore.\n\nThree\nmore.');
    expect(drawn(render('Other.\n\nWords.'))).toEqual(whole('Other.\n\nWords.'));
  });
});
