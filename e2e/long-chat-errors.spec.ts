import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';
import { tab } from './journeys/journey';

async function refuseOnce(page: Page, reason: string, operation = 'coven_runtime_send') {
  await page.evaluate(
    ({ message, operation }) => {
      type Host = { invoke(command: string, args?: unknown): Promise<unknown> };
      const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      host.invoke = async (command, args) => {
        if (command !== operation) return invoke(command, args);
        host.invoke = invoke;
        throw new Error(message);
      };
    },
    { message: reason, operation },
  );
}

test('a long failure keeps its first line and actions visible below a previous reply', async ({
  page,
  browserName,
}) => {
  const reason = `Unable to start the run.\n${'Module failed at /the/long/path/to/file.js:345\n'.repeat(20)}See diagnostics.`;
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page, { reply: 'Previous response. '.repeat(150) });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Previous question');
  await composer.press('Enter');
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });
  await expect(stop).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(stop).toHaveCount(0);
  await composer.fill('Check the weather');
  await refuseOnce(page, reason);
  await composer.press('Enter');
  const alert = page.getByRole('alert');
  const retry = alert.getByRole('button', { name: 'Try again', exact: true });
  const copy = alert.getByRole('button', { name: 'Copy error' });
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await expect(composer).toHaveValue('Check the weather');
  const diagnostic = alert.locator('p');
  await expect(diagnostic).toHaveJSProperty('scrollTop', 0);
  await copy.focus();
  await tab(page, true);
  await expect(diagnostic).toBeFocused();
  await page.keyboard.press('End');
  await expect
    .poll(() => diagnostic.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThan(2);
  await expect(retry).toBeInViewport({ ratio: 1 });
  await tab(page);
  await expect(copy).toBeFocused();
  if (browserName === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(reason);
  }
  await expect(page.getByRole('alert')).toBeVisible();
  await retry.click();
  await expect(stop).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(stop).toHaveCount(0);
  await expect(alert).toHaveCount(0);
  expect(await page.evaluate(() => window.__covenFixture.inputs)).toHaveLength(2);
});

test('short failures stay out of the tab order and wrapped text becomes reachable on resize', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Show me');
  await refuseOnce(page, 'Please retry after the service is available. '.repeat(5).trim());
  await composer.press('Enter');
  const reason = page.getByRole('alert').locator('p');
  await expect(reason).toBeVisible();
  await expect(reason).not.toHaveAttribute('tabindex', '0');
  await page.setViewportSize({ width: 480, height: 520 });
  await expect(reason).toHaveAttribute('tabindex', '0');
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(reason).not.toHaveAttribute('tabindex', '0');
});

test('a failed stop leaves earlier messages in view', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page, {
    reply: Array.from({ length: 50 }, (_, i) => `Line ${i}.`).join('\n\n'),
  });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Review');
  await composer.press('Enter');
  await expect(page.getByText('Line 49.', { exact: true })).toBeInViewport();
  const log = page.getByRole('log', { name: 'Messages' });
  await log.evaluate((el) => {
    el.scrollTop = 0;
  });
  const first = page.getByText('Line 0.', { exact: true });
  await expect(first).toBeInViewport();
  await expect(page.getByRole('button', { name: /^Jump to latest/ })).toBeVisible();
  await refuseOnce(page, 'Cancellation failed.\n'.repeat(40).trim(), 'coven_runtime_cancel');
  await page.getByRole('button', { name: 'Stop run', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Cancellation failed.');
  await expect(first).toBeInViewport();
  await expect(log).toHaveJSProperty('scrollTop', 0);
  await page.evaluate(() => window.__covenFixture.finish?.());
});
