import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { chromium, expect, webkit } from '@playwright/test';
import { server } from './serve.mjs';

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port;
try {
  const get = async (route) => {
    const response = await fetch(baseURL + route);
    assert.equal(response.status, 200, route);
    return response;
  };
  const pages = await (await get('/index.json')).json();
  const text = async (path) => (await get(path)).text();
  const json = async (path) => (await get(path)).json();
  const full = await text('/llms-full.txt');
  const short = await text('/llms.txt');
  const search = await json('/search.json');
  const guide = await json('/requirements.json');
  // Pin the published contract independently of any in-flight package bump.
  const [release] = JSON.parse(readFileSync('manual/releases.json', 'utf8'));
  const install = await text('/install.md');
  const downloads = release.assets.filter((name) => /\.(?:dmg|deb|AppImage|msi|exe)$/.test(name));
  assert.equal(downloads.length, 6);
  for (const file of downloads) assert(install.includes('/download/' + release.tag + '/' + file));
  assert(install.includes('#962'));
  assert(pages.find((p) => p.id === 'mission').status.startsWith(release.tag));
  const runtime = guide.requirements.find(
    (row) => row.title === 'Engine compatibility and migration',
  );
  const missions = guide.requirements.find((row) => row.title === 'Missions and handoffs');
  assert(runtime.behavior.includes(release.tag));
  assert(missions.behavior.includes(release.tag));
  for (const route of ['mission', 'missions', 'architecture', 'requirements']) {
    const body = await text('/' + route + '.md');
    assert(body.includes('r0-read.2'), route);
    assert(!body.includes('Submission is available'), route);
    assert(
      search.some((row) => row.url.startsWith('/' + route + '/') && row.body.includes('r0-read.2')),
      route,
    );
  }
  assert.equal(guide.revision, pages.find((p) => p.id === 'requirements').revision);
  assert(short.includes('/requirements.json'));
  const markdown = await text('/requirements.md');
  for (const row of guide.requirements) {
    assert(search.some((s) => s.url === row.url && s.title.endsWith(row.title)));
    assert(
      row.owner && row.status && row.behavior && row.verify && Object.keys(row.sources).length,
    );
    for (const value of [
      row.owner,
      row.status,
      row.behavior,
      row.verify,
      ...Object.values(row.sources),
    ])
      assert(markdown.includes(value), value);
  }
  for (const feature of await json('/feature-map.json')) {
    const page = pages.find((p) => p.url === feature.url);
    assert.equal(feature.feature, page.title);
    assert.deepEqual(
      feature.sources,
      page.files.map(
        (file) => 'https://github.com/OpenCoven/chat/blob/' + page.revision + '/' + file,
      ),
    );
  }
  const tasks = await text('/tasks.md');
  for (const { task, command } of await json('/verification.json')) {
    assert(tasks.includes(task) && tasks.includes(command), task);
  }
  for (const page of pages) {
    const md = await (await get(page.markdown)).text();
    assert(full.includes(md.trim()) && short.includes(page.markdown), page.id);
    assert(md.startsWith('# ' + page.title));
  }
  for (const p of [
    'llms.txt',
    'llms-full.txt',
    'glossary.json',
    'verification.json',
    'feature-map.json',
    'search.json',
  ])
    assert((await (await get('/' + p)).text()).length > 100);
  assert.equal((await fetch(baseURL + '/missing')).status, 404);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
      for (const width of [1440, 820, 390]) {
        for (const colorScheme of ['light', 'dark']) {
          const page = await browser.newPage({
            baseURL,
            colorScheme,
            viewport: { width, height: 900 },
            ...(engine === chromium ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}),
          });
          const errors = [];
          page.on('pageerror', (e) => errors.push(e.message));
          page.setDefaultTimeout(5000);
          const shot = async (name) => {
            await page.evaluate(() => document.fonts.ready);
            await page.screenshot({
              path:
                '.artifacts/manual/' +
                engine.name() +
                '-' +
                width +
                '-' +
                colorScheme +
                '-' +
                name +
                '.png',
            });
          };
          const check = async () => {
            await page.waitForLoadState('load');
            await page.evaluate(() => document.fonts.ready);
            assert(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
              page.url(),
            );
            await expect(page.locator('h1')).toHaveCount(1);
            assert((await page.locator('main').getAttribute('id')) === 'content');
            const failures = await page.evaluate(() => {
              const rgb = (s) => s.match(/[\d.]+/g)?.map(Number);
              const lum = ([r, g, b]) =>
                [r, g, b]
                  .map((x) => x / 255)
                  .map((x) => (x < 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
                  .reduce((n, x, i) => n + [0.2126, 0.7152, 0.0722][i] * x, 0);
              const bad = [];
              for (const e of document.querySelectorAll(
                'a,p,button,h1,strong,small,kbd,code,summary,footer,select,.eyebrow,li',
              )) {
                if (!e.getClientRects().length) continue;
                let p = e;
                while (p && getComputedStyle(p).backgroundColor === 'rgba(0, 0, 0, 0)')
                  p = p.parentElement;
                if (!p) continue;
                const a = lum(rgb(getComputedStyle(e).color)),
                  b = lum(rgb(getComputedStyle(p).backgroundColor));
                if ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5)
                  bad.push(e.textContent.slice(0, 30));
              }
              return bad;
            });
            assert.deepEqual(failures, [], page.url());
          };
          await page.goto('/mission/');
          await check();
          await expect(page.locator('article')).toContainText('r0-read.2');
          await shot('mission');
          await page.goto('/');
          await check();
          await shot('start');
          await page.keyboard.press('Tab');
          if (engine === chromium) await expect(page.locator('.skip')).toBeFocused();
          if (width === 390) {
            await page.locator('.menu').click();
            await expect(page.locator('#sections')).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.locator('.menu')).toBeFocused();
          }
          await page.locator('article').getByText('Install Chat →', { exact: true }).click();
          await expect(page).toHaveURL(/install\/$/);
          await check();
          for (const platform of ['Windows', 'Linux', 'macOS']) {
            await page.getByRole('button', { name: platform }).click();
            await expect(page.locator('[data-panel]:visible h2')).toHaveText(platform);
          }
          await shot('install');
          for (const file of downloads)
            await expect(
              page.locator('article a[href$="/download/' + release.tag + '/' + file + '"]'),
            ).toHaveCount(1);

          if (engine === chromium) {
            const sample = page.locator('.sample:visible').first();
            await sample.locator('button').click();
            await expect(sample.locator('button')).toHaveText('Copied');
            assert.equal(
              await page.evaluate(() => navigator.clipboard.readText()),
              await sample.locator('code').textContent(),
            );
          }
          await page.keyboard.press('Control+k');
          const field = page.getByRole('searchbox');
          await field.fill('zzzzzzzzz');
          await expect(page.getByRole('status')).toContainText('No matches');
          await field.fill('Recall and memory');
          await page.locator('#results a').first().waitFor();
          await page.keyboard.press('Enter');
          await expect(page).toHaveURL(/\/recall\//);
          if (width === 390) {
            await page.goto('/drafts/');
            await page.locator('.menu').click();
            await page.keyboard.press('Control+k');
            await field.fill('quote a passage');
            await expect(page.locator('#results a').first()).toHaveAttribute(
              'href',
              '/drafts/#quote-a-passage',
            );
            await field.press('Enter');
            await expect(page).toHaveURL(/drafts\/#quote-a-passage$/);
            await expect(page.locator('.menu')).toHaveAttribute('aria-expanded', 'false');
            await expect(page.locator('main')).toHaveJSProperty('inert', false);
            await expect(page.locator('#quote-a-passage')).toBeInViewport();
          }
          await page.keyboard.press('Control+k');
          for (const [query, href] of [
            ['installation guide', '/install/'],
            ['phase 1', '/requirements/#phase-1-packaged-conformance'],
            ['phase 0', '/requirements/#phase-0-contract-canary'],
          ]) {
            await field.fill(query);
            await expect(page.locator('#results a').first()).toHaveAttribute('href', href);
          }
          await field.press('Enter');
          await expect(page.locator('#phase-0-contract-canary')).toBeInViewport();
          await check();
          await shot('requirements');
          if (width <= 1120) await page.locator('.contents summary').click();
          await page
            .locator(width <= 1120 ? '.contents' : 'aside')
            .getByText('Phase 1 packaged conformance')
            .click();
          await expect(page.locator('#phase-1-packaged-conformance')).toBeInViewport();
          await page.goto('/architecture/');
          await check();
          await expect(page.locator('svg.flow')).toHaveCount(10);
          await shot('architecture');
          await page.selectOption('#theme', colorScheme === 'light' ? 'Dark' : 'Light');
          await page.reload();
          await expect(page.locator('#theme')).toHaveValue(
            colorScheme === 'light' ? 'Dark' : 'Light',
          );
          if (engine === chromium && width === 390 && colorScheme === 'light') {
            for (const p of pages) {
              await page.goto(p.url);
              await check();
              await expect(page.locator('h1')).toHaveText(p.title);
            }
          }
          assert.deepEqual(errors, []);
          console.log(engine.name(), width, colorScheme, 'passed');
          await page.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
