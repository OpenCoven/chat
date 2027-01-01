import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

async function rejectOnce(page: Page, operation: string) {
  await page.evaluate((target) => {
    type Host = { invoke(command: string, args?: unknown): Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    host.invoke = async (command, args) => {
      if (command !== target) return invoke(command, args);
      host.invoke = invoke;
      // The bridge supplies its own message for an empty string, but preserves whitespace.
      throw new Error('   ');
    };
  }, operation);
}

test('a silent rejection restores the draft and retries only at the reader’s request', async ({
  page,
}) => {
  await installRuntimeFixture(page, { reply: 'Second attempt delivered.' });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Check the weather');
  await rejectOnce(page, 'coven_runtime_send');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('The run failed. Coven gave no reason.')).toBeVisible();
  await expect(composer).toHaveValue('Check the weather');
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  await retry.click();
  await expect(page.getByText('Second attempt delivered.')).toBeVisible();
  await expect(retry).toHaveCount(0);
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByRole('button', { name: 'Stop run' })).toHaveCount(0);
  await expect(composer).toHaveValue('');
  expect(await page.evaluate(() => window.__covenFixture.inputs)).toHaveLength(1);
});

test('a rejected Stop remains actionable without starting a second run', async ({ page }) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Keep my draft');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const stop = page.getByRole('button', { name: 'Stop run' });
  await expect(stop).toBeEnabled();
  await rejectOnce(page, 'coven_runtime_cancel');
  await stop.click();
  const failure = page.getByText('Could not stop the run. Coven gave no reason.');
  await expect(failure).toBeVisible();
  await stop.click();
  await expect(composer).toHaveValue('Keep my draft');
  await expect(failure).toHaveCount(0);
  await expect(stop).toHaveCount(0);
  expect(await page.evaluate(() => window.__covenFixture.inputs)).toHaveLength(1);
});

test('Reload chat recovers a missing read without sending anything', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRuntimeFixture(page, { population: 2, reply: 'Reply saved in history.' });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Show a reply');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const reply = page.getByText('Reply saved in history.', { exact: true });
  await expect(reply).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByRole('button', { name: 'Stop run' })).toHaveCount(0);
  await page
    .locator('.coven-agent-row', { hasText: 'Familiar 1' })
    .locator('.coven-agent-face')
    .click();
  await expect(page.getByRole('textbox', { name: 'Message Familiar 1' })).toBeEnabled();
  await expect(reply).toHaveCount(0);
  await rejectOnce(page, 'coven_runtime_read');
  await page
    .locator('.coven-agent-row', { hasText: 'Local familiar' })
    .locator('.coven-agent-face')
    .click();
  await expect(page.getByText('Could not load this chat. Coven gave no reason.')).toBeVisible();
  const reload = page.getByRole('button', { name: 'Reload chat' });
  await reload.click();
  await expect(reply).toBeVisible();
  await expect(reload).toHaveCount(0);
  expect(await page.evaluate(() => window.__covenFixture.inputs)).toHaveLength(1);
});
