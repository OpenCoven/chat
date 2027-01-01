import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('keyboard readers can scroll long handoff text and skip short text', async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1440, height: 820 });
  await installRuntimeFixture(page, { population: 2 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Handoffs' })).toBeVisible();
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('coven-browser-fixture') ?? '{}');
    const lines = Array.from({ length: 50 }, (_, i) => `Result line ${i + 1}`).join('\n');
    state.handoffs = [
      {
        runId: 'handoff',
        fromFamiliarId: 'fixture-familiar',
        toFamiliarId: 'fixture-familiar-1',
        fromSessionId: null,
        toSessionId: 'receiver',
        startedMs: Date.now(),
        status: 'finished',
        events: [
          { type: 'user', message: { content: [{ type: 'text', text: 'Summarize.' }] } },
          { type: 'assistant', message: { content: [{ type: 'text', text: lines }] } },
        ],
      },
    ];
    localStorage.setItem(
      'coven-browser-fixture',
      JSON.stringify({ calls: [], heads: {}, inputs: [], ...state }),
    );
  });
  await page.reload();
  await page.getByRole('button', { name: 'Handoffs' }).click();
  const list = page.getByRole('list', { name: 'Handoffs' });
  const brief = list.getByRole('button', { name: 'Brief' });
  const reply = list.getByRole('button', { name: /Familiar 1’s reply/ });
  const text = list.getByText(/Result line 50/);
  const tab = () => page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await brief.press('Enter');
  await expect(list.getByText('Summarize.')).toBeVisible();
  await tab();
  await expect(reply).toBeFocused();
  await tab();
  await expect(text).toBeFocused();
  await expect(text).toHaveAccessibleName('Reply from Familiar 1');
  await page.keyboard.press('PageDown');
  await expect.poll(() => text.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await reply.press('Enter');
  await tab();
  await expect(list.getByRole('button', { name: 'Add result to message' })).toBeFocused();
});
