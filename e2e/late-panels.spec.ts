import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

// Recall, Missions and Handoffs load a second after the chat. A stylesheet that
// arrives then makes the browser drop a focus change made at that moment, so a
// key pressed about a second after launch did nothing.
test('panels that load after the chat bring no stylesheet with them', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));
  await installRuntimeFixture(page);
  await page.goto('/');
  const atStart = requested.filter((path) => path.endsWith('.css'));
  expect(atStart.length).toBeGreaterThan(0);
  for (const panel of ['recall', 'mission-panel', 'handoff-panel'])
    await expect
      .poll(() => requested.some((path) => new RegExp(`/${panel}-[^/]*\\.js$`).test(path)))
      .toBe(true);
  expect(requested.filter((path) => path.endsWith('.css'))).toEqual(atStart);
});

test('a missing Recall module leaves the draft editable and other panels available', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await installRuntimeFixture(page);
  // A shared startup module also carries the recall- prefix.
  const html = await (await page.request.get('/')).text();
  await page.route(/\/recall-[^/]+\.js$/, (route) => {
    const path = new URL(route.request().url()).pathname;
    return html.includes(path) ? route.continue() : route.abort();
  });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  // Recall mounts only for an established session.
  await composer.fill('Start this chat');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(composer).toHaveValue('');
  await composer.fill('Still composing');
  await page.getByRole('button', { name: 'Recall', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('This panel couldn’t load');
  await expect(composer).toHaveValue('Still composing');
  await composer.fill('Draft after failure');
  // Nothing in this window can load it again, so the notice says what can.
  await expect(page.getByRole('alert')).toContainText('copy your draft, then quit Chat');
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Handoffs', exact: true }).click();
  await expect(page.getByText('No handoffs yet')).toBeVisible();
  await expect(composer).toHaveValue('Draft after failure');
});
