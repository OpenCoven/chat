import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('what the reader opened in a reply stays open while the reply grows', async ({ page }) => {
  const start = [
    'Here it is.',
    '| Lane | Owner |\n| --- | --- |\n| Updater | Release steward |',
    '```ts\nconst one = 1;\n\nconst two = 2;\n```',
    'More to come.\n\n',
  ].join('\n\n');
  await installRuntimeFixture(page, { reply: 'Working on it.' });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Show me.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => window.__covenFixture.appendDelta);
  const stream = (text: string) =>
    page.evaluate((more) => window.__covenFixture.appendDelta?.(more), text);
  await stream(start);
  const wrap = page.getByRole('button', { name: 'Wrap lines' }).first();
  await wrap.click();
  await expect(wrap).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Expand table' }).click();
  const sheet = page.getByRole('dialog', { name: 'Expanded table' });
  await expect(sheet).toBeVisible();
  const table = await page.locator('.coven-markdown-table').first().elementHandle();

  // Raw HTML, code that reads like it, and a definition that applies to the whole reply.
  for (const [more, shown] of [
    ['```html\n<div>\n\n</div>\n```\n\n', '<div>'],
    ['<section>\n\nPlain words.\n\n', 'Plain words.'],
    ['[notes]: https://example.com/notes\n\nThe [notes] are linked.\n\n', 'The notes are linked.'],
  ] as const) {
    await stream(more);
    await expect(page.getByRole('log', { name: 'Messages' })).toContainText(shown);
    await expect(sheet).toBeVisible();
    await expect(wrap).toHaveAttribute('aria-pressed', 'true');
    expect(await table?.evaluate((node) => node.isConnected)).toBe(true);
  }
});

test('Recall, Handoffs and Missions open at once', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installRuntimeFixture(page, { reply: 'Here is what I found.' });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Hello.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Here is what I found.').first()).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByRole('button', { name: 'Stop run' })).toHaveCount(0);
  // Their code loads shortly after the chat starts.
  await page.waitForTimeout(1_500);
  for (const name of ['Recall', 'Handoffs', 'Missions']) {
    const tab = page
      .getByRole('complementary', { name: 'Familiar inspector' })
      .getByRole('button', { name, exact: true });
    const filled = await tab.evaluate(async (button: HTMLElement, label) => {
      const panel = () => document.querySelector(`.fr-inspector-panel[aria-label="${label}"]`);
      const started = performance.now();
      button.click();
      while (!panel()?.childElementCount && performance.now() - started < 2_000)
        await new Promise((done) => requestAnimationFrame(done));
      return performance.now() - started;
    }, name);
    // React holds a lazy panel back for 300 ms.
    expect(filled, name).toBeLessThan(250);
  }
});
