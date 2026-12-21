import { expect, test } from '@playwright/test';
import { contrastFailures } from './contrast';
import { installRuntimeFixture } from './fixtures/runtime';

for (const width of [1440, 900, 480]) {
  for (const colorScheme of ['dark', 'light'] as const) {
    test(`Recall navigation at ${width} in ${colorScheme}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await installRuntimeFixture(page);
      await page.goto('/');
      const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
      await composer.fill('Review current work');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Copy reply' })).toBeVisible();
      await page.evaluate(() => window.__covenFixture.finish?.());
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
      await composer.fill('Unsent follow-up');
      await page.evaluate((joined) => {
        const host = (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__;
        const invoke = host.invoke.bind(host);
        let memory: Record<string, string> | undefined;
        host.invoke = async (command, args) => {
          if (command !== 'coven_runtime_recall') return invoke(command, args);
          const request = args.request as Record<string, string>;
          const excerpt = 'Keep the archive local.';
          switch (request.action) {
            case 'step':
              return { more: false, partial: false };
            case 'groups':
              return { topics: [{ name: 'Archive', count: 2, day: '2026-04-01' }], projects: [] };
            case 'remember':
              memory = {
                body: request.body ?? '',
                kind: request.kind ?? '',
                state: request.state ?? '',
                changed: '2026-12-12 12:30:01',
                subject: '',
                expires: request.expires ?? '',
              };
              return true;
            case 'search':
              return {
                hits: [
                  {
                    session: 'old',
                    hash: 'abc',
                    first: joined ? 4 : 1,
                    last: joined ? 4 : 1,
                    role: joined ? 'assistant' : 'user',
                    excerpt,
                    day: '2026-01-01',
                    suggestion: memory ? undefined : 'Decision',
                    memory,
                  },
                ],
                more: false,
                stale: false,
                workspace: '/fixture',
              };
            case 'window':
              return {
                first: joined ? 4 : 1,
                events: [
                  { type: 'system', subtype: 'init', session_id: 'old' },
                  {
                    type: 'user',
                    message: {
                      content: [{ type: 'text', text: joined ? 'What did we decide?' : excerpt }],
                    },
                  },
                  { type: 'text_delta', text: 'Agreed in January.' },
                  // The index starts a new passage after the empty delta.
                  // The transcript still renders the passage inside row 2.
                  ...(joined
                    ? [
                        { type: 'text_delta', text: '' },
                        { type: 'text_delta', text: ' ' + excerpt },
                      ]
                    : []),
                ],
              };
            default:
              throw Error(request.action);
          }
        };
      }, width === 900);
      const toggle = page.getByRole('button', { name: 'Show inspector' });
      if (await toggle.isVisible()) await toggle.click();
      await page.getByRole('button', { name: 'Recall', exact: true }).click();
      const search = page.getByRole('searchbox', { name: 'Search this familiar’s history' });
      await search.fill('archive');
      const hit = page.getByRole('button', { name: /Keep the archive local/ });
      await expect(hit).toBeVisible();
      await page.getByRole('button', { name: 'Timeline', exact: true }).click();
      await expect(hit).toBeVisible();
      await expect(page.locator('.recall output')).toContainText('1 result for “archive”');
      await search.press('Enter');
      await expect(hit).toBeFocused();
      await hit.press('ArrowUp');
      await expect(search).toBeFocused();
      // A filter shows as a removable chip; Clear all removes it and the words.
      await page.getByRole('button', { name: 'Filters', exact: true }).click();
      await page.getByRole('button', { name: 'Today', exact: true }).click();
      await expect(page.getByLabel('From', { exact: true })).toHaveValue(/^[0-9]{4}-/);
      await page.screenshot({ path: info.outputPath('today.png') });
      await page.getByRole('button', { name: 'Clear dates' }).click();
      await expect(search).toHaveValue('archive');
      await expect(page.getByLabel('From', { exact: true })).toBeFocused();
      await page.getByRole('button', { name: 'Last month' }).click();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: /^Remove filter: / })).toBeVisible();
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect(page.getByRole('button', { name: /^Remove filter: / })).toHaveCount(0);
      await expect(search).toBeFocused();
      await expect(search).toHaveValue('');
      await search.fill('arch*');
      await expect(hit).toBeVisible();
      // Results from the last search stay, dimmed, until this one lands.
      await expect(page.locator('.recall output')).toContainText('1 result for “arch*”');
      await expect(page.locator('.recall[data-pending]')).toHaveCount(0);
      await page.screenshot({ path: info.outputPath('recall.png') });
      expect(
        await page.locator('.fr-inspector-panel').evaluate((e) => e.scrollWidth - e.clientWidth),
      ).toBeLessThanOrEqual(1);
      // The header is leaner than it was, so a narrow drawer shows fewer texts.
      expect(await contrastFailures(page, { minimum: 12 })).toEqual([]);
      if (width === 1440) {
        // Editing a quote makes it ordinary draft text. Adding its source
        // again must not strip the beginning of that edited block.
        await page.getByRole('button', { name: 'Memory and context' }).click();
        const quote = await page.locator('.fr-inspector-panel article pre').innerText();
        const edited = `Unsent follow-up\n\n${quote} Until tomorrow.`;
        await composer.fill(edited);
        await page.getByRole('button', { name: 'Add quote to draft' }).click();
        await expect(composer).toHaveValue(`${edited}\n\n${quote}`);
        await page.getByRole('button', { name: 'Remove quote from draft' }).click();
        await expect(composer).toHaveValue(edited);
        await composer.fill('Unsent follow-up');

        const note = page.getByLabel('Note for this familiar');
        const preview = page.locator('.fr-inspector-panel article pre');
        await note.fill('First plan');
        await page.getByRole('button', { name: 'Pin memory' }).click();
        await expect(preview).toContainText('First plan');
        await page.clock.setFixedTime(new Date('2030-01-02T23:59:59Z'));
        await page.getByLabel(/Keep through/).fill('2030-01-02');
        await note.fill('Revised plan');
        await page.getByRole('button', { name: 'Save correction' }).click();
        await expect(preview).toContainText('Revised plan');
        const revised = await preview.innerText();
        await page.getByRole('button', { name: 'Add quote to draft' }).click();
        await expect(composer).toHaveValue(`Unsent follow-up\n\n${revised}`);
        await page.clock.setFixedTime(new Date('2030-01-03T00:01:00Z'));
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await expect(page.getByText(/· expired/)).toBeVisible();
        await expect(preview).toContainText('Keep the archive local.');
        await expect(composer).toHaveValue(`Unsent follow-up\n\n${revised}`);
        await page.getByRole('button', { name: 'Retract', exact: true }).click();
        await expect(page.getByText(/· retracted/)).toBeVisible();
        await page.getByRole('button', { name: 'Memory and context' }).click();
        await expect(preview).toContainText('Keep the archive local.');
        await expect(composer).toHaveValue(`Unsent follow-up\n\n${revised}`);
        await composer.fill('Unsent follow-up');
      }
      await hit.focus();
      await page.keyboard.press('Enter');
      const log = page.getByRole('log', { name: 'Messages' });
      const reply =
        width === 900 ? 'Agreed in January. Keep the archive local.' : 'Agreed in January.';
      await expect(log.getByText(reply)).toBeVisible();
      await expect(composer).toHaveValue('Unsent follow-up');
      await log.getByRole('button', { name: 'Latest', exact: true }).click();
      await expect(log.getByText(reply)).toHaveCount(0);
      await expect(composer).toHaveValue('Unsent follow-up');
    });
  }
}

for (let pass = 0; pass < 24; pass++) {
  test(`arrow keys never leave the focused result under the header, observation ${pass}`, async ({
    page,
    browserName,
  }) => {
    test.skip(pass > 0 && browserName !== 'webkit');
    await page.setViewportSize({ width: 480, height: 520 });
    await installRuntimeFixture(page);
    await page.goto('/');
    // Recall opens once this familiar has a chat.
    await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Review current work');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Copy reply' })).toBeVisible();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
    await page.evaluate(() => {
      const host = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      host.invoke = async (command, args) => {
        if (command !== 'coven_runtime_recall') return invoke(command, args);
        const { action } = args.request as Record<string, string>;
        if (action === 'step') return { more: false, partial: false };
        if (action === 'groups') return { topics: [], projects: [] };
        return {
          hits: Array.from({ length: 12 }, (_, first) => ({
            session: 'old',
            hash: 'abc',
            first,
            last: first,
            role: 'user',
            excerpt: `Note ${first}.`,
            day: '2026-01-01',
          })),
          more: false,
          stale: false,
          workspace: '/fixture',
        };
      };
    });
    const toggle = page.getByRole('button', { name: 'Show inspector' });
    if (await toggle.isVisible()) await toggle.click();
    await page.getByRole('button', { name: 'Recall', exact: true }).click();
    // A chip makes the header taller than it starts.
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await page.getByRole('button', { name: 'Last month' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.recall[data-pending]')).toHaveCount(0);
    await page.locator('.recall-hit').first().focus();
    await page.keyboard.press('End');
    for (let row = 10; row >= 0; row--) {
      await page.keyboard.press('ArrowUp');
      const gap = await page.evaluate(() => {
        const header = document.querySelector('.recall-head')?.getBoundingClientRect();
        const focused = document.activeElement?.getBoundingClientRect();
        return focused && header ? focused.top - header.bottom : Number.NaN;
      });
      if (gap < 0) {
        const trace = await page.evaluate(async () => {
          const hit = document.activeElement!;
          const head = document.querySelector('.recall-head')!;
          const sample = () => {
            const parents = [];
            for (let p = hit.parentElement; p; p = p.parentElement) {
              if (p.scrollHeight > p.clientHeight)
                parents.push([p.className, p.scrollTop, p.clientHeight, p.scrollHeight]);
            }
            return {
              row: [...document.querySelectorAll('.recall-hit')].indexOf(hit),
              top: hit.getBoundingClientRect().top,
              margin: getComputedStyle(hit).scrollMarginTop,
              header: head.getBoundingClientRect().bottom,
              parents,
            };
          };
          const observations = [sample()];
          for (let i = 0; i < 12; i++) {
            await new Promise(requestAnimationFrame);
            observations.push(sample());
          }
          return observations;
        });
        console.log('GEOMETRY', JSON.stringify(trace));
      }
      expect(gap, `result ${row}`).toBeGreaterThanOrEqual(0);
    }
  });
}

for (const [width, reducedMotion] of [
  [1440, 'reduce'],
  [900, 'reduce'],
  [900, 'no-preference'],
  [480, 'reduce'],
  [480, 'no-preference'],
] as const) {
  test.describe(`Reading a result at ${width}, motion ${reducedMotion}`, () => {
    test.use({ timezoneId: 'America/Los_Angeles' });
    test('Results goes back to the result being read', async ({ page }) => {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ reducedMotion });
      await installRuntimeFixture(page);
      await page.goto('/');
      const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
      await composer.fill('Review current work');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Copy reply' })).toBeVisible();
      await page.evaluate(() => window.__covenFixture.finish?.());
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
      await page.evaluate(() => {
        const host = (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__;
        const invoke = host.invoke.bind(host);
        const texts = ['Archive one', 'Archive two', 'Archive three'];
        host.invoke = async (command, args) => {
          if (command !== 'coven_runtime_recall') return invoke(command, args);
          const request = args.request as Record<string, string>;
          if (request.action === 'step') return { more: false, partial: false };
          if (request.action === 'groups') return { topics: [], projects: [] };
          if (request.action === 'window')
            return {
              first: 1,
              events: [
                { type: 'system', subtype: 'init', session_id: request.session },
                {
                  type: 'user',
                  message: {
                    content: [{ type: 'text', text: `Saved ${texts[Number(request.session)]}` }],
                  },
                },
              ],
            };
          return {
            hits: texts.map((excerpt, at) => ({
              session: String(at),
              hash: 'abc',
              first: 1,
              last: 1,
              role: 'user',
              excerpt,
              // Still the evening of the 14th in Los Angeles.
              day: '2026-01-15T04:30:00.000Z',
            })),
            more: false,
            stale: false,
            workspace: '/fixture',
          };
        };
      });
      const toggle = page.getByRole('button', { name: 'Show inspector' });
      if (await toggle.isVisible()) await toggle.click();
      await page.getByRole('button', { name: 'Recall', exact: true }).click();
      await page.getByRole('searchbox', { name: 'Search this familiar’s history' }).fill('archive');
      const hit = (name: string) => page.locator('.recall-hit', { hasText: `Archive ${name}` });
      const log = page.getByRole('log', { name: 'Messages' });
      const results = log.getByRole('button', { name: 'Results', exact: true });
      await hit('two').focus();
      await page.keyboard.press('Enter');

      // The exchange shows first and takes focus, dated as the reader's own day.
      const saved = (name: string) => log.locator('.fr-msg', { hasText: `Saved Archive ${name}` });
      await expect(saved('two')).toBeFocused();
      await expect(log.getByText(/^Reading Jan 14/)).toBeVisible();

      await results.focus();
      await page.keyboard.press('Enter');
      await expect(hit('two')).toBeFocused();
      await expect(hit('two')).toBeInViewport();

      // The arrows carry on from there.
      await page.keyboard.press('ArrowDown');
      await expect(hit('three')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(saved('three')).toBeFocused();

      // After Back, the result being read is the earlier one again.
      await log.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(saved('two')).toBeFocused();
      await results.focus();
      await page.keyboard.press('Enter');
      await expect(hit('two')).toBeFocused();

      if (width !== 1440) {
        // Escape closes the drawer to where it was opened from, and reopening it
        // any other way still continues from the result.
        await page.keyboard.press('Escape');
        await expect(results).toBeFocused();
        await page.getByRole('button', { name: 'Show inspector' }).click();
        await expect(hit('two')).toBeFocused();
        await page.keyboard.press('Escape');
      }

      // Once back in the current conversation there is no result to return to.
      await log.getByRole('button', { name: 'Latest', exact: true }).click();
      await expect(saved('two')).toHaveCount(0);
      await expect(hit('two')).not.toBeFocused();
    });
  });
}
