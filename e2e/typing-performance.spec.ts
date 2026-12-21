import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

declare global {
  interface Window {
    __typingMeter: { commits: number };
  }
}

// Measure a production build. Elapsed time varies with the runner. The regression
// signal is the number of React commits for a plain edit, away from mentions.
for (const [population, history] of [
  [1, 120],
  [500, 120],
  [500, 1000],
] as const) {
  const streaming = history === 1000;
  test(`typing with ${population} familiars and ${history} messages${streaming ? ' while streaming' : ''}`, async ({
    page,
    browserName,
  }) => {
    // The long WebKit fixture can take 40 seconds on a hosted runner.
    if (streaming) test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(
      ({ size, history }) => {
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
            const events = Array.from({ length: index ? 0 : history }, (_, row) => {
              const role = row % 2 ? 'assistant' : 'user';
              return {
                type: role,
                source: row % 2 ? 'engine' : 'chat-input',
                session_id: id,
                message: {
                  role,
                  content: [
                    {
                      type: 'text',
                      text:
                        history > 120 && row % 10 === 1
                          ? '**Example**\n\n```ts\nconst value = 42;\n```'
                          : `Transcript row ${row}`,
                    },
                  ],
                },
              };
            });
            return [familiarId, { session, events }];
          }),
        );
        localStorage.setItem(
          'coven-browser-fixture',
          JSON.stringify({ heads, calls: [], inputs: [] }),
        );
      },
      { size: population, history },
    );
    await installRuntimeFixture(page, {
      population,
      ...(streaming ? { stream: [{ type: 'text_delta', text: 'Example output\n\n```ts\n' }] } : {}),
    });
    await page.goto('/');
    await expect(page.locator('.coven-agent-row')).toHaveCount(population);
    await expect(page.getByText(`Transcript row ${history - 1}`, { exact: true })).toBeVisible();
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    if (streaming) {
      await composer.fill('Show a small program');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
      await expect(page.getByText('Example output', { exact: true })).toBeVisible();
    }
    await composer.focus();
    const samples = await composer.evaluate(async (box: HTMLTextAreaElement, active) => {
      const meter = window.__typingMeter;
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (!set) throw new Error('Missing native textarea setter');
      const frame = () => new Promise(requestAnimationFrame);
      const rows = [];
      for (let i = 0; i < 35; i++) {
        await frame();
        meter.commits = 0;
        if (active) {
          const append = window.__covenFixture.appendDelta;
          if (!append) throw new Error('Missing live channel');
          append(`const line${i} = ${i};\n`);
        }
        const start = performance.now();
        set.call(box, `${box.value}x`);
        box.dispatchEvent(
          new InputEvent('input', { bubbles: true, data: 'x', inputType: 'insertText' }),
        );
        const dispatch = performance.now() - start;
        await Promise.resolve();
        const sync = performance.now() - start;
        await frame();
        const nextFrame = performance.now() - start;
        if (box.value !== 'x'.repeat(i + 1)) throw new Error('Draft changed during input');
        if (
          document.activeElement !== box ||
          box.selectionStart !== i + 1 ||
          box.selectionEnd !== i + 1
        )
          throw new Error('Lost composer focus or selection');
        rows.push({ dispatch, sync, nextFrame, commits: meter.commits });
      }
      return rows;
    }, streaming);
    const dispatch = samples.map((row) => row.dispatch).sort((a, b) => a - b);
    const frames = samples.map((row) => row.nextFrame).sort((a, b) => a - b);
    const times = samples.map((row) => row.sync).sort((a, b) => a - b);
    const commits = samples.map((row) => row.commits).sort((a, b) => a - b);
    const p95 = Math.ceil(samples.length * 0.95) - 1;
    console.log({
      browserName,
      population,
      history,
      streaming,
      samples: samples.length,
      p95DispatchMs: dispatch[p95],
      p95NextFrameMs: frames[p95],
      medianMs: times[Math.floor(samples.length / 2)],
      p95Ms: times[p95],
      p95Commits: commits[p95],
    });
    await expect(page.locator('.coven-agent-row').first()).toContainText('Draft:');
    expect(commits[0]).toBeGreaterThan(0);
    if (!streaming) expect(commits[p95]).toBe(1);
    else {
      await expect(page.getByText(/const line34 = 34;/)).toBeVisible();
      await page.evaluate(() => {
        window.__covenFixture.appendDelta?.('```\n\nComplete.');
        window.__covenFixture.finish?.();
      });
      await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
      await expect(composer).toHaveValue('x'.repeat(35));
      await expect(page.locator('pre').filter({ hasText: 'const line34 = 34;' })).toBeVisible();
      await expect(page.getByText('Complete.', { exact: true })).toBeVisible();
    }
  });
}
