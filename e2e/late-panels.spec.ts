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
