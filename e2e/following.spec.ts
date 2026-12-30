import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

// Chat follows a reply until the reader scrolls away. Only a real browser reports
// scrolls late and moves the list by itself, so each case is checked in both (#1131).

const log = (page: Page) => page.getByRole('log', { name: 'Messages' });
const jump = (page: Page) => page.getByRole('button', { name: /^Jump to latest/ });
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message Local familiar' });
const away = (page: Page) =>
  log(page).evaluate((list) => list.scrollHeight - list.clientHeight - list.scrollTop);
const add = (page: Page, text: string) =>
  page.evaluate((delta) => window.__covenFixture.appendDelta?.(delta), text);
const lines = (name: string, count: number) =>
  Array.from({ length: count }, (_, line) => `${name} ${line}.`).join('\n\n');
const frames = (page: Page, count = 3) =>
  page.evaluate(async (left) => {
    for (let frame = 0; frame < left; frame += 1)
      await new Promise((done) => requestAnimationFrame(done));
  }, count);

/** Leaves a long reply running, with the list at its end and the pointer over it. */
async function openReply(page: Page) {
  await composer(page).fill('Question');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Here is what I found.', { exact: true })).toHaveCount(1);
  await add(page, `\n\n${lines('Opening line', 40)}`);
  await expect(page.getByText('Opening line 39.', { exact: true })).toBeInViewport();
  const at = await log(page).boundingBox();
  if (!at) throw new Error('The message list is not laid out.');
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await installRuntimeFixture(page, { reply: 'Here is what I found.', population: 2 });
  await page.goto('/');
  await expect(composer(page)).toBeEnabled();
});

for (const step of [4, 25, 60])
  test(`scrolling up ${step} at a time gets away from a fast reply`, async ({ page }) => {
    await openReply(page);
    await page.evaluate(() => {
      let line = 0;
      const more = () => {
        window.__covenFixture.appendDelta?.(line % 6 === 5 ? `end ${line}.\n\n` : ` word ${line}`);
        line += 1;
        if (line < 900) requestAnimationFrame(more);
      };
      requestAnimationFrame(more);
    });
    await frames(page, 20);
    for (let count = 0; count < 40 && !(await jump(page).count()); count += 1) {
      await page.mouse.wheel(0, -step);
      await frames(page, 1);
    }
    await expect(jump(page)).toBeVisible();
    // Let a smooth scroll finish; then only the reader may move the list.
    await page.waitForTimeout(300);
    const top = await log(page).evaluate((list) => list.scrollTop);
    await frames(page, 30);
    expect(
      Math.abs((await log(page).evaluate((list) => list.scrollTop)) - top),
    ).toBeLessThanOrEqual(2);
  });

test('scrolling up a pixel at a time stops following', async ({ page }) => {
  await openReply(page);
  for (let count = 0; count < 6; count += 1) {
    await log(page).evaluate((list) => {
      list.scrollTop -= 1;
    });
    await frames(page);
  }
  const top = await log(page).evaluate((list) => list.scrollTop);
  await add(page, `\n\n${lines('Later line', 12)}`);
  await expect(jump(page)).toBeVisible();
  expect(await log(page).evaluate((list) => list.scrollTop)).toBe(top);
});

test('follows again when a tall line arrives just as the reader is back at the end', async ({
  page,
}) => {
  await openReply(page);
  for (const [round, tall] of [lines('Tall', 3), lines('Taller', 12)].entries()) {
    await log(page).evaluate((list) => {
      list.scrollTop -= 5;
    });
    await frames(page);
    await add(page, `\n\nWhile away ${round}.`);
    await frames(page);
    expect(await away(page)).toBeGreaterThan(3);
    await page.evaluate((text) => {
      const list = document.querySelector('[role="log"][aria-label="Messages"]');
      if (!list) throw new Error('No message list');
      // In the frame that shows the line, so Chat hears of both at once.
      requestAnimationFrame(() => {
        list.scrollTop = list.scrollHeight;
      });
      window.__covenFixture.appendDelta?.(`\n\n${text}`);
    }, tall);
    await expect.poll(() => away(page)).toBeLessThanOrEqual(1);
    await add(page, `\n\n${lines(`After ${round}`, 8)}`);
    await expect(page.getByText(`After ${round} 7.`, { exact: true })).toBeInViewport();
    await expect(jump(page)).toHaveCount(0);
  }
});

test('a nudge up before sending still shows the message and its reply', async ({ page }) => {
  await openReply(page);
  await page.evaluate(() => window.__covenFixture.finish?.('saved-once'));
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
  await expect(page.getByText('Checking…')).toHaveCount(0);
  await frames(page);
  await log(page).evaluate((list) => {
    list.scrollTop -= 5;
  });
  await frames(page);
  await expect(jump(page)).toHaveCount(0);
  await composer(page).fill('Another question');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Another question', { exact: true })).toBeInViewport();
  await add(page, `\n\n${lines('Second reply', 40)}`);
  await expect(page.getByText('Second reply 39.', { exact: true })).toBeInViewport();
  await expect(jump(page)).toHaveCount(0);
});

test('keeps following when a shorter draft makes the list taller', async ({ page }) => {
  await openReply(page);
  for (const round of [1, 2, 3]) {
    const before = await log(page).evaluate((list) => list.clientHeight);
    await composer(page).fill('a\nb\nc\nd\ne\nf');
    await expect
      .poll(() => log(page).evaluate((list) => list.clientHeight))
      .toBeLessThan(before - 20);
    await add(page, `\n\nWhile typing ${round}.`);
    await expect(page.getByText(`While typing ${round}.`, { exact: true })).toBeInViewport();
    await composer(page).fill('');
    await add(page, `\n\n${lines(`After ${round}, line`, 12)}`);
    await expect(page.getByText(`After ${round}, line 11.`, { exact: true })).toBeInViewport();
    await expect.poll(() => away(page)).toBeLessThanOrEqual(1);
    await expect(jump(page)).toHaveCount(0);
  }
});

test('scrolling down far from the end keeps Jump to latest', async ({ page }) => {
  await openReply(page);
  await log(page).evaluate((list) => {
    list.scrollTop = 0;
  });
  await expect(jump(page)).toBeVisible();
  for (let count = 0; count < 5; count += 1) {
    await page.mouse.wheel(0, 60);
    await frames(page);
  }
  await page.waitForTimeout(300);
  expect(await away(page)).toBeGreaterThan(80);
  await expect(jump(page)).toBeVisible();
  const top = await log(page).evaluate((list) => list.scrollTop);
  await add(page, `\n\n${lines('Later line', 12)}`);
  await frames(page);
  expect(await log(page).evaluate((list) => list.scrollTop)).toBe(top);

  // Reaching the end by scrolling follows again.
  await log(page).evaluate((list) => {
    list.scrollTop = list.scrollHeight;
  });
  await expect(jump(page)).toHaveCount(0);
  await add(page, `\n\n${lines('Last line', 12)}`);
  await expect(page.getByText('Last line 11.', { exact: true })).toBeInViewport();
});
