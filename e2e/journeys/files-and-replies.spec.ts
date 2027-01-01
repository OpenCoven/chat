import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, isWebKit, sends, watchConsole } from './journey';

const guide = 'https://docs.example.test/release?step=2#ship';
const table = [
  '| Item | Owner | Link |',
  '| --- | --- | --- |',
  '| Ship v1 | Astra | [Guide](https://docs.example.test/guide) |',
  `| ${'wide-column-'.repeat(30)} | Sol | none |`,
].join('\n');
const markdown = [
  '## Agenda summary',
  '',
  'Your agenda says to **ship v1** this week.',
  '',
  '```ts',
  `const plan = "${'ship-v1-'.repeat(40)}";`,
  '```',
  '',
  table,
  '',
  `Read [the release guide](${guide}) next.`,
].join('\n');

// Journey 4: attach a file by dropping it, send it, and work through a reply
// that reads the file with a tool and answers with code, a table and a link.
// README: "Attachments and formatted replies".
test('files and formatted replies: drop, send, inspect the tool, table and link, reopen the file', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const problems = watchConsole(page);
  const outside: string[] = [];
  context.on('request', (request) => {
    if (/example\.test/.test(request.url())) outside.push(request.url());
  });
  await installRuntimeFixture(page, {
    stream: [
      { type: 'text_delta', text: 'Let me read your agenda.' },
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_read',
              name: 'Read',
              input: { file_path: '/fixture/workspace/agenda.md' },
            },
          ],
        },
      },
      {
        type: 'tool_result',
        tool_use_id: 'toolu_read',
        content: [{ type: 'text', text: 'Agenda: ship v1.' }],
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: markdown }] } },
    ],
  });
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  const request = 'Summarize my agenda.';

  await test.step('Pick a file, navigate its preview by keyboard and remove it before sending', async () => {
    await page.goto('/');
    await expect(composer).toBeEnabled();
    const choosing = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Attach file', exact: true }).click();
    await (await choosing).setFiles({
      name: 'draft.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('note\r\n'.repeat(500).concat('final note')),
    });
    const card = page.getByRole('button', { name: 'Preview draft.txt' });
    await expect(card).toBeVisible();
    await expect(card).toHaveAccessibleDescription(/501 lines/);
    await card.press('Space');
    const preview = page.getByRole('dialog', { name: 'draft.txt' });
    await expect(preview).toBeVisible();
    const contents = preview.getByRole('region', { name: 'File contents' });
    await contents.focus();
    await contents.press('End');
    await expect.poll(() => contents.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await preview.getByRole('button', { name: 'Next' }).press('Enter');
    await expect(contents).toBeFocused();
    await expect(contents).toHaveText('final note');
    await expect(contents).toHaveJSProperty('scrollTop', 0);
    await page.keyboard.press('Escape');
    await expect(card).toBeFocused();
    await page.getByRole('button', { name: 'Remove draft.txt' }).click();
    await expect(card).toHaveCount(0);
    expect(await sends(page)).toHaveLength(0);
  });

  await test.step('Drop a file onto the conversation to attach it', async () => {
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['Agenda: ship v1.'], 'agenda.md', { type: 'text/markdown' }));
      return data;
    });
    const thread = page.locator('main.fr-thread');
    await thread.dispatchEvent('dragenter', { dataTransfer: transfer });
    await expect(page.getByText('Drop text or code files to attach them')).toBeVisible();
    await thread.dispatchEvent('drop', { dataTransfer: transfer });
    await expect(page.getByRole('button', { name: 'Remove agenda.md' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Message composer' })).toContainText('16 bytes');
  });

  await test.step('Send it: the file’s actual bytes reach Coven', async () => {
    await composer.fill(request);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Remove agenda.md' })).toHaveCount(0);
    expect((await sends(page))[0]).toMatchObject({
      prompt: request,
      attachments: [{ name: 'agenda.md', bytes: Array.from(Buffer.from('Agenda: ship v1.')) }],
    });
  });

  await test.step('The tool call shows as a row with its input and result', async () => {
    const tools = page.getByRole('list', { name: 'Tool activity' });
    await expect(tools).toBeVisible();
    const read = page.locator('.coven-tool').first();
    await read.locator('.fr-disclosure-trigger').first().click();
    await expect(read.getByLabel('Read raw arguments', { exact: true })).toContainText(
      '/fixture/workspace/agenda.md',
    );
    await expect(read.getByLabel('Read result', { exact: true }).locator('pre')).toHaveText(
      'Agenda: ship v1.',
    );
  });

  await test.step('The reply renders Markdown, and wide code stays inside the message', async () => {
    await expect(page.getByRole('heading', { name: 'Agenda summary', level: 2 })).toBeVisible();
    await expect(page.locator('.coven-formatted strong')).toHaveText('ship v1');
    const copy = page.getByRole('button', { name: 'Copy ts code' });
    await expect(copy).toBeVisible();
    const block = page.locator('.coven-code pre').first();
    const source = await block.textContent();
    const wrap = page.getByRole('button', { name: 'Wrap lines' }).first();
    await wrap.focus();
    await page.keyboard.press('Space');
    await expect(wrap).toHaveAttribute('aria-pressed', 'true');
    expect(await block.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await block.textContent()).toBe(source);
    if (!isWebKit(page)) {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await copy.click();
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(source?.replace(/\n$/, ''));
    }
    await wrap.click();
    await expect(wrap).toHaveAttribute('aria-pressed', 'false');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });

  await test.step('Expand the table into a sheet, then close it back to its control', async () => {
    const expand = page.getByRole('button', { name: 'Expand table' });
    await expand.click();
    const sheet = page.getByRole('dialog', { name: 'Expanded table' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('cell', { name: 'Ship v1' })).toBeVisible();
    if (isWebKit(page)) {
      // Playwright WebKit exposes no clipboard permissions (docs/agents/working-here.md,
      // "Playwright WebKit"); Chromium runs this journey's clipboard check.
      test.info().annotations.push({
        type: 'webkit',
        description: 'Copy table Markdown clipboard read checked in Chromium only.',
      });
    } else {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      const copy = sheet.getByRole('button', { name: 'Copy table Markdown' });
      await copy.click();
      await expect(copy).toHaveText(/Copied/);
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(table);
    }
    const link = sheet.getByRole('link', { name: 'Guide', exact: true });
    await link.focus();
    await page.keyboard.press('Enter');
    const nested = page.getByRole('dialog', { name: 'Open this link?' });
    await expect(nested).toBeVisible();
    await page.keyboard.down('Escape');
    try {
      await expect(nested).toBeHidden();
      await expect(link).toBeFocused();
      await page.keyboard.down('Escape');
      await expect(sheet).toBeVisible();
      await expect(link).toBeFocused();
    } finally {
      await page.keyboard.up('Escape');
    }
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(expand).toBeFocused();
  });

  await test.step('A link opens only after review, and only the reviewed address', async () => {
    const link = page.getByRole('link', { name: 'the release guide' });
    await expect(page.locator('.fr-transcript a[href^="http"]')).toHaveCount(0);
    await link.click();
    const review = page.getByRole('dialog', { name: 'Open this link?' });
    await expect(review).toBeVisible();
    await expect(review.locator('.coven-link-review-host')).toHaveText('docs.example.test');
    await expect(review.locator('.coven-link-review-address')).toHaveText(guide);
    await review.getByRole('button', { name: 'Open' }).click();
    await expect(review).toContainText('Sent the address to your browser.');
    expect(await page.evaluate(() => window.__openedLinks)).toEqual([guide]);
    await page.keyboard.press('Escape');
    await expect(review).toBeHidden();
    expect(context.pages()).toHaveLength(1);
    expect(outside).toEqual([]);
  });

  await test.step('After the run, the sent file reopens from its card in history', async () => {
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
    const card = page
      .getByRole('list', { name: 'Message attachments' })
      .getByRole('button', { name: 'Preview agenda.md' });
    await card.click();
    const preview = page.getByRole('dialog', { name: 'agenda.md' });
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('Agenda: ship v1.');
    // The text is Chat's saved copy, read back from the host, not the draft's bytes.
    expect(await page.evaluate(() => window.__covenFixture.requests)).toContainEqual({
      command: 'coven_runtime_read_attachment',
      args: { familiarId: 'fixture-familiar', source: 'head-fixture-familiar', index: 0 },
    });
    await preview.getByRole('button', { name: 'Close preview' }).click();
    await expect(preview).toBeHidden();
    // Still exactly one of each piece after the persisted read replaces the stream.
    await expect(page.getByRole('heading', { name: 'Agenda summary' })).toHaveCount(1);
    await expect(page.getByRole('list', { name: 'Tool activity' })).toHaveCount(1);
  });

  await endJourney(page, problems, [request, 'Agenda: ship v1.', 'Agenda summary']);
});

test('recovers after an outside file drop and attaches only the next file', async ({ page }) => {
  await installRuntimeFixture(page, {});
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  const thread = page.locator('main.fr-thread');
  const transfer = (name: string) =>
    page.evaluateHandle((filename) => {
      const data = new DataTransfer();
      data.items.add(new File(['hello'], filename, { type: 'text/plain' }));
      return data;
    }, name);
  const outside = await transfer('outside.txt');
  await thread.dispatchEvent('dragenter', { dataTransfer: outside });
  await expect(thread).toHaveAttribute('data-dragging', 'true');
  await page.locator('body').dispatchEvent('drop', { dataTransfer: outside });
  await expect(thread).not.toHaveAttribute('data-dragging', 'true');
  const inside = await transfer('inside.txt');
  await thread.dispatchEvent('dragenter', { dataTransfer: inside });
  await thread.dispatchEvent('drop', { dataTransfer: inside });
  await expect(page.getByRole('button', { name: 'Preview inside.txt' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview outside.txt' })).toHaveCount(0);
  expect(await sends(page)).toHaveLength(0);
});
