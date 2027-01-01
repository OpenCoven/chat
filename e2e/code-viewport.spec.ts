import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';
import { tab } from './journeys/journey';

test('a keyboard reader can pan long unwrapped code and skip it after wrapping', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page, { reply: `~~~ts\nconst value = "${'x'.repeat(120)}";\n~~~` });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Show code');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const code = page.locator('.coven-code-viewport');
  const copy = page.getByRole('button', { name: 'Copy ts code' });
  const wrap = page.getByRole('button', { name: 'Wrap lines' });
  await expect(code).toBeVisible();
  await copy.focus();
  await tab(page);
  await expect(code).toBeFocused();
  await expect(code).toHaveAccessibleName('ts code');
  await expect(code).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => code.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => code.evaluate((el) => el.scrollLeft)).toBe(0);
  await expect(code).toBeFocused();
  await wrap.press('Enter');
  await expect(wrap).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => code.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await copy.focus();
  await tab(page);
  await expect(composer).toBeFocused();
  await wrap.press('Enter');
  await copy.focus();
  await tab(page);
  await expect(code).toBeFocused();
  await page.evaluate(() => window.__covenFixture.finish?.());
});

test('the keyboard target follows the code width during streaming and resize', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 650 });
  await installRuntimeFixture(page, { stream: [{ type: 'text_delta', text: '~~~\nshort' }] });
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Stream code');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const code = page.locator('.coven-code-viewport');
  await expect(code).toHaveText(/short/);
  await expect(code).not.toHaveAttribute('tabindex', '0');
  await page.evaluate(() => window.__covenFixture.appendDelta?.('x'.repeat(48)));
  await expect(code).toHaveAttribute('tabindex', '0');
  await expect(code).toHaveAccessibleName('Code block');
  await page.setViewportSize({ width: 1680, height: 1000 });
  await expect.poll(() => code.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(code).not.toHaveAttribute('tabindex', '0');
  await page.setViewportSize({ width: 480, height: 650 });
  await expect(code).toHaveAttribute('tabindex', '0');
  await page.evaluate(() => window.__covenFixture.finish?.());
});
