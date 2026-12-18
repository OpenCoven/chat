import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

declare global {
  interface Window {
    __typingMeter: { commits: number };
  }
}

// Measure a production build. Elapsed time varies with the runner. The regression
// signal is the number of React commits for a plain edit, away from mentions.
for (const population of [1, 500]) {
  test(`typing with ${population} familiars and 120 messages`, async ({ page, browserName }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript((size) => {
      const meter = { commits: 0 };
      Object.assign(window, {
        __typingMeter: meter,
        __REACT_DEVTOOLS_GLOBAL_HOOK__: {
          supportsFiber: true,
          inject: () => 1,
          onCommitFiberRoot: () => {
            meter.commits++;
          },
          onCommitFiberUnmount() {},
          onPostCommitFiberRoot() {},
        },
      });
      const heads = Object.fromEntries(
        Array.from({ length: size }, (_, index) => {
          const familiarId = index ? `fixture-familiar-${index}` : 'fixture-familiar';
          const id = `head-${familiarId}`;
          const session = {
            id,
            familiarId,
            title: 'Example',
            harness: 'coven-code',
            status: 'completed',
            updatedAt: new Date(Date.UTC(2026, 8, 20) - index * 60000).toISOString(),
            projectRoot: '/fixture/workspace',
          };
          const events = Array.from({ length: index ? 0 : 120 }, (_, row) => {
            const role = row % 2 ? 'assistant' : 'user';
            return {
              type: role,
              source: row % 2 ? 'engine' : 'chat-input',
              session_id: id,
              message: { role, content: [{ type: 'text', text: `Transcript row ${row}` }] },
            };
          });
          return [familiarId, { session, events }];
        }),
      );
      localStorage.setItem(
        'coven-browser-fixture',
        JSON.stringify({ heads, calls: [], inputs: [] }),
      );
    }, population);
    await installRuntimeFixture(page, { population });
    await page.goto('/');
    await expect(page.locator('.coven-agent-row')).toHaveCount(population);
    await expect(page.getByText('Transcript row 119', { exact: true })).toBeVisible();
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await composer.focus();
    const samples = await composer.evaluate(async (box: HTMLTextAreaElement) => {
      const meter = window.__typingMeter;
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (!set) throw new Error('Missing native textarea setter');
      const frame = () => new Promise(requestAnimationFrame);
      const rows = [];
      for (let i = 0; i < 35; i++) {
        await frame();
        meter.commits = 0;
        const start = performance.now();
        set.call(box, `${box.value}x`);
        box.dispatchEvent(
          new InputEvent('input', { bubbles: true, data: 'x', inputType: 'insertText' }),
        );
        await Promise.resolve();
        const sync = performance.now() - start;
        await frame();
        if (box.value !== 'x'.repeat(i + 1)) throw new Error('Draft changed during input');
        rows.push({ sync, commits: meter.commits });
      }
      return rows;
    });
    const times = samples.map((row) => row.sync).sort((a, b) => a - b);
    const commits = samples.map((row) => row.commits).sort((a, b) => a - b);
    const p95 = Math.ceil(samples.length * 0.95) - 1;
    console.log({
      browserName,
      population,
      samples: samples.length,
      medianMs: times[Math.floor(samples.length / 2)],
      p95Ms: times[p95],
      p95Commits: commits[p95],
    });
    await expect(page.locator('.coven-agent-row').first()).toContainText('Draft:');
    expect(commits[0]).toBeGreaterThan(0);
    expect(commits[p95]).toBe(1);
  });
}
