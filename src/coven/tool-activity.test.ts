import { describe, expect, it } from 'vitest';
import { segmentToolCalls, toolGroupSummary, toolKind } from './tool-activity';

describe('segmentToolCalls', () => {
  it.each([
    '`⚒ Bash(example)`',
    '``Example ` ⚒ Bash(example)``',
    '~~~text\n⚒ Bash(example)\n~~~',
    '~~~text\n⚒ Bash(incomplete',
  ])('leaves literal Markdown tool examples intact: %s', (example) => {
    expect(segmentToolCalls(example)).toEqual([{ kind: 'text', text: example }]);
  });

  it('separates actual tools beside inline examples without altering shell backticks', () => {
    expect(segmentToolCalls('Use `⚒ Read(example)`.\n⚒ Bash(echo `pwd`)')).toEqual([
      { kind: 'text', text: 'Use `⚒ Read(example)`.\n' },
      { kind: 'tool', name: 'Bash', args: 'echo `pwd`' },
    ]);
  });

  it.each(['⚒', '⚒\uFE0E', '⚒\uFE0F', '✶', '✳'])(
    'separates concatenated %s calls from surrounding prose',
    (marker) => {
      expect(segmentToolCalls(`Before.${marker} Bash(echo ok)${marker} Read(a.ts)After.`)).toEqual([
        { kind: 'text', text: 'Before.' },
        { kind: 'tool', name: 'Bash', args: 'echo ok' },
        { kind: 'tool', name: 'Read', args: 'a.ts' },
        { kind: 'text', text: 'After.' },
      ]);
    },
  );

  it.each(['⚒', '✶', '✳'])('preserves quoted and nested arguments for %s', (marker) => {
    const args = '  echo ")" && printf \'(\' && (echo "⚒ Read(example)")  ';
    expect(segmentToolCalls(`${marker} Bash(${args})Done.`)).toEqual([
      { kind: 'tool', name: 'Bash', args },
      { kind: 'text', text: 'Done.' },
    ]);
  });

  it('preserves raw whitespace including multiline arguments', () => {
    const args = ' \tfirst\nsecond  ';
    expect(segmentToolCalls(`⚒ Edit(${args})`)).toEqual([{ kind: 'tool', name: 'Edit', args }]);
  });

  it.each(['⚒', '✶', '✳'])('stops truncated calls at the next %s marker', (marker) => {
    expect(segmentToolCalls(`⚒ Bash(echo ...${marker} Read(a.ts)`)).toEqual([
      { kind: 'tool', name: 'Bash', args: 'echo ...' },
      { kind: 'tool', name: 'Read', args: 'a.ts' },
    ]);
  });

  it('ends a crossed-tools truncated summary at a line break or end of stream', () => {
    expect(segmentToolCalls('⚒ Bash(echo "oops\nDone.')).toEqual([
      { kind: 'tool', name: 'Bash', args: 'echo "oops' },
      { kind: 'text', text: '\nDone.' },
    ]);
    expect(segmentToolCalls('⚒ Read(src/app')).toEqual([
      { kind: 'tool', name: 'Read', args: 'src/app' },
    ]);
  });

  it.each(['```text\n⚒ Bash(echo ok)\n✶ Read(a.ts)\n✳ Edit(b.ts)\n```', '```text\n⚒ Read(a.ts)'])(
    'preserves fenced examples including unclosed streamed fences',
    (fence) => {
      const text = `Example:\n\n${fence}`;
      expect(segmentToolCalls(text)).toEqual([{ kind: 'text', text }]);
    },
  );

  it('keeps every argument character when a truncated marker ends at a newline', () => {
    expect(segmentToolCalls('✶ Read(src/app.ts\nDone.')).toEqual([
      { kind: 'tool', name: 'Read', args: 'src/app.ts' },
      { kind: 'text', text: '\nDone.' },
    ]);
  });

  it('does not swallow the next marker after a truncated one', () => {
    expect(segmentToolCalls('✶ Bash(gh api user ...✶ Read(src/app.ts)')).toEqual([
      { kind: 'tool', name: 'Bash', args: 'gh api user ...' },
      { kind: 'tool', name: 'Read', args: 'src/app.ts' },
    ]);
  });

  it('treats later balanced parentheses in prose as prose, not as the closing paren', () => {
    const segments = segmentToolCalls('✶ Bash(gh api user/orgs ...\n\nThat worked (mostly).');
    expect(segments[0]).toEqual({ kind: 'tool', name: 'Bash', args: 'gh api user/orgs ...' });
    expect(segments[1]).toEqual({ kind: 'text', text: '\n\nThat worked (mostly).' });
  });

  it('treats a closing paren after a paragraph break as prose', () => {
    expect(segmentToolCalls('✶ Bash(gh api user ...\n\nDone (finally).')).toEqual([
      { kind: 'tool', name: 'Bash', args: 'gh api user ...' },
      { kind: 'text', text: '\n\nDone (finally).' },
    ]);
  });

  it('ignores parentheses inside quoted arguments', () => {
    expect(segmentToolCalls('✶ Bash(echo ")" && printf \'(\') ok')).toEqual([
      { kind: 'tool', name: 'Bash', args: 'echo ")" && printf \'(\'' },
      { kind: 'text', text: ' ok' },
    ]);
  });

  it('treats a backslash-escaped quote as part of the quoted argument', () => {
    expect(segmentToolCalls('✶ Bash(echo "a\\")b") done')).toEqual([
      { kind: 'tool', name: 'Bash', args: 'echo "a\\")b"' },
      { kind: 'text', text: ' done' },
    ]);
  });

  it('still ends an unterminated quote at the line boundary', () => {
    expect(segmentToolCalls('✶ Bash(echo "oops\nNext line (prose).')).toEqual([
      { kind: 'tool', name: 'Bash', args: 'echo "oops' },
      { kind: 'text', text: '\nNext line (prose).' },
    ]);
  });

  it('does not let a lone apostrophe swallow the closing paren', () => {
    expect(segmentToolCalls("✶ Read(notes/Sam's plan.md) done")).toEqual([
      { kind: 'tool', name: 'Read', args: "notes/Sam's plan.md" },
      { kind: 'text', text: ' done' },
    ]);
  });
});

describe('tool group summaries', () => {
  it('classifies calls by what they do, whatever the provider calls them', () => {
    expect(toolKind('Bash')).toBe('command');
    expect(toolKind('functions.exec_command')).toBe('command');
    expect(toolKind('Read')).toBe('read');
    expect(toolKind('apply_patch')).toBe('edit');
    expect(toolKind('MultiEdit')).toBe('edit');
    expect(toolKind('Grep')).toBe('search');
    expect(toolKind('WebFetch')).toBe('web');
    expect(toolKind('TodoWrite')).toBe('other');
  });

  it('says what a run of calls did, most frequent first', () => {
    expect(toolGroupSummary(['Bash', 'Read', 'Bash', 'Bash', 'Edit', 'Read'])).toBe(
      'Ran 3 commands, read 2 files and edited 1 file',
    );
    expect(toolGroupSummary(['Grep', 'Glob'])).toBe('Searched 2 times');
    expect(toolGroupSummary(['Bash', 'TodoWrite'])).toBe('Ran 1 command and used 1 other tool');
  });

  it('says what is still running in the present, before what finished', () => {
    expect(toolGroupSummary([], ['Bash'])).toBe('Running 1 command');
    expect(toolGroupSummary([], ['Bash', 'Read', 'Bash'])).toBe(
      'Running 2 commands and reading 1 file',
    );
    expect(toolGroupSummary(['Read', 'Read', 'Bash'], ['Bash'])).toBe(
      'Running 1 command; read 2 files and ran 1 command',
    );
    expect(toolGroupSummary(['Bash'], ['Grep'])).toBe('Searching; ran 1 command');
    expect(toolGroupSummary([], ['Grep', 'Glob'])).toBe('Running 2 searches');
    expect(toolGroupSummary(['Bash'], ['TodoWrite'])).toBe('Calling TodoWrite; ran 1 command');
  });

  it('names unrecognised tools rather than counting them', () => {
    expect(toolGroupSummary(['TodoWrite', 'Task'])).toBe('Called TodoWrite, Task');
    expect(toolGroupSummary(['A', 'B', 'C', 'D', 'E'])).toBe('Called A, B, C and 2 more');
  });
});

describe('tool examples inside Markdown', () => {
  it.each(['`', '~'])('matches %s fences by line, character and length', (char) => {
    const fence = char.repeat(4);
    const sample = [
      `   ${fence}text`,
      char.repeat(3),
      '⚒ Read(sample)',
      `${fence} still code`,
      '✳ Edit(example)',
      `  ${char.repeat(5)}  `,
      '',
    ].join('\r\n');
    expect(segmentToolCalls(`${sample}⚒ Read(real)`)).toEqual([
      { kind: 'text', text: sample },
      { kind: 'tool', name: 'Read', args: 'real' },
    ]);
  });

  it.each(['notes ~~~ ', 'literal ``` here ', '```js`bad\n'])('keeps activity after %s', (text) => {
    expect(segmentToolCalls(`${text}⚒ Read(real)`)).toEqual([
      { kind: 'text', text },
      { kind: 'tool', name: 'Read', args: 'real' },
    ]);
  });
});

it.each(['\r\n', '\r', '\n'])('keeps a truncated call out of the next paragraph with %j', (eol) => {
  const paragraph = [eol, ' \t', eol, 'Continue here)'].join('');
  expect(segmentToolCalls('⚒ Read(file'.concat(paragraph))).toEqual([
    { kind: 'tool', name: 'Read', args: 'file' },
    { kind: 'text', text: paragraph },
  ]);
  const text = ['✳', '', 'Read(example)'].join(eol);
  expect(segmentToolCalls(text)).toEqual([{ kind: 'text', text }]);
  const args = ['before', 'after'].join(eol);
  expect(segmentToolCalls(['⚒ Edit(', args, ')'].join(''))).toEqual([
    { kind: 'tool', name: 'Edit', args },
  ]);
});

it('does not let a later closing parenthesis hide the next standalone activity', () => {
  expect(segmentToolCalls('⚒ Read(one\n⚒ Read(two)\nLater)')).toEqual([
    { kind: 'tool', name: 'Read', args: 'one' },
    { kind: 'tool', name: 'Read', args: 'two' },
    { kind: 'text', text: '\nLater)' },
  ]);
});

it('keeps a run of incomplete summaries separate as a reply streams', () => {
  const parts = segmentToolCalls('⚒ Read(file\n'.repeat(2000));
  expect(parts).toHaveLength(2000);
  expect(parts.at(-1)).toEqual({ kind: 'tool', name: 'Read', args: 'file' });
});

it('passes through ordinary Markdown exactly and omits whitespace-only replies', () => {
  const text = '  Intro\n\n~~~ts\nlet a = 1;\n~~~\n'.repeat(100);
  expect(segmentToolCalls(text)).toEqual([{ kind: 'text', text }]);
  expect(segmentToolCalls(' \r\n\t')).toEqual([]);
});

it.each([
  ['a list item', '1. ```text\n   ⚒ Read(sample)\n   ```\n\n'],
  ['a bullet', '- ~~~\n  ⚒ Read(sample)\n  ~~~\n\n'],
  ['a nested list', '- a\n  - b\n\n    ~~~\n    ⚒ Read(sample)\n    ~~~\n\n'],
  ['a quote', '> ~~~\n> ⚒ Read(sample)\n> ~~~\n\n'],
])('keeps an example inside %s literal and the next call visible', (_, sample) => {
  expect(segmentToolCalls(`${sample}⚒ Read(real)`)).toEqual([
    { kind: 'text', text: sample },
    { kind: 'tool', name: 'Read', args: 'real' },
  ]);
  const streaming = sample.slice(0, sample.indexOf(')') + 1);
  expect(segmentToolCalls(streaming)).toEqual([{ kind: 'text', text: streaming }]);
});

it('keeps a marker in the middle of unquoted arguments', () => {
  expect(segmentToolCalls('⚒ Bash(echo ⚒ Read(x))')).toEqual([
    { kind: 'tool', name: 'Bash', args: 'echo ⚒ Read(x)' },
  ]);
});
