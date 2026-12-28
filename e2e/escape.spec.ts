import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

// How many small wheel steps does it take to leave the end while a reply streams every frame?
for (const step of [4, 25, 60]) {
  test(`scrolling up by ${step} during a fast reply`, async ({ page, browserName }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1100, height: 700 });
    await installRuntimeFixture(page, { reply: 'Here is what I found.', population: 2 });
    await page.goto('/');
    const box = page.getByRole('textbox', { name: 'Message Local familiar' });
    await expect(box).toBeEnabled();
    await box.fill('Question');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Here is what I found.', { exact: true })).toHaveCount(1);
    await page.evaluate(() => {
      const tell = (window as any).__covenFixture.appendDelta;
      let line = 0;
      const more = () => {
        tell(line % 6 === 5 ? `end of line ${line}.\n\n` : `some more words ${line} `);
        line += 1;
        if (line < 1500) requestAnimationFrame(more);
      };
      requestAnimationFrame(more);
    });
    await page.waitForTimeout(2500);
    const log = page.getByRole('log', { name: 'Messages' });
    const at = await log.boundingBox();
    if (!at) throw new Error('No message list');
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    const jump = page.getByRole('button', { name: /^Jump to latest/ });
    let steps = 0;
    while (steps < 80 && !(await jump.count())) {
      await page.mouse.wheel(0, -step);
      steps += 1;
      await page.waitForTimeout(16);
    }
    const top = await log.evaluate((list) => list.scrollTop);
    await page.waitForTimeout(700);
    const held = Math.abs((await log.evaluate((list) => list.scrollTop)) - top) <= 2;
    console.log(`ESCAPE ${JSON.stringify({ browserName, step, steps, held })}`);
  });
}
