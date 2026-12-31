import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('the composer follows wrapped draft text through resizing and deletion', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRuntimeFixture(page, { population: 2 });
  await page.goto('/');
  const draft = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(draft).toBeEnabled();
  const metrics = () =>
    draft.evaluate((field: HTMLTextAreaElement) => ({
      height: field.clientHeight,
      content: field.scrollHeight,
      native: CSS.supports('field-sizing', 'content'),
    }));
  const empty = await metrics();
  const text = 'Read this passage and keep going. '.repeat(5);
  await draft.fill(text);
  const wide = await metrics();
  expect(wide.height).toBeGreaterThan(empty.height);
  await page.setViewportSize({ width: 440, height: 850 });
  // The media query notification can arrive after the viewport resize.
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-tier', 'compact');
  const narrow = await metrics();
  if (narrow.native) {
    expect(narrow.height).toBeGreaterThan(wide.height);
    expect(narrow.content).toBeLessThanOrEqual(narrow.height + 1);
  }
  await expect(draft).toHaveValue(text);
  await draft.fill(text.repeat(20));
  const long = await metrics();
  expect(long.height).toBeGreaterThan(narrow.height);
  expect(long.height).toBeLessThanOrEqual(212);
  expect(long.content).toBeGreaterThan(long.height);
  await draft.fill('');
  await expect.poll(async () => (await metrics()).height).toBe(empty.height);
  await expect(draft).toBeFocused();
});
