import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

const files = ['01', '02'].map((revision) => ({
  name: `signing-notes-for-the-december-release-${revision}.md`,
  mimeType: 'text/markdown',
  buffer: Buffer.from('Draft notes'),
}));

for (const fromPreview of [false, true]) {
  test(`returns keyboard focus to the draft after removing a file from its ${fromPreview ? 'preview' : 'card'}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 480, height: 520 });
    await installRuntimeFixture(page);
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await composer.fill('Still editing');
    await page.getByLabel('Select text attachments').setInputFiles(files);
    const name = files[0]?.name;
    const preview = page.getByRole('button', { name: `Preview ${name}` });
    if (fromPreview) await preview.press('Enter');
    const remove = page.getByRole('button', {
      name: fromPreview ? 'Remove' : `Remove ${name}`,
      exact: true,
    });
    await remove.press('Enter');
    await expect(preview).toHaveCount(0);
    await expect(page.getByRole('button', { name: `Preview ${files[1]?.name}` })).toBeVisible();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue('Still editing');
    expect(await page.evaluate(() => window.__covenFixture.calls)).not.toContain(
      'coven_runtime_send',
    );
  });
}

test('shows the differing revision on both cards and preserves each full name', async ({
  page,
}) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  await page.getByLabel('Select text attachments').setInputFiles(files);
  for (const width of [480, 1280]) {
    await page.setViewportSize({ width, height: width === 480 ? 520 : 800 });
    for (const file of files) {
      const preview = page.getByRole('button', { name: `Preview ${file.name}` });
      const remove = page.getByRole('button', { name: `Remove ${file.name}` });
      // Short windows intentionally show a single row. Keyboard focus
      // must scroll each subsequent remove control fully into view.
      await remove.focus();
      await expect(remove).toBeFocused();
      await expect(remove).toBeInViewport({ ratio: 1 });
      await expect(remove).toHaveAttribute('title', `Remove ${file.name}`);
      const name = preview.locator('.coven-attachment-name');
      await expect(name).toHaveText(file.name);
      const ending = name.locator('span').last();
      await expect(ending).toHaveText(file.name.slice(-8));
      expect(
        await ending.evaluate((node) => {
          const outer = node.parentElement?.getBoundingClientRect();
          const rect = node.getBoundingClientRect();
          return (
            outer &&
            rect.left > outer.left &&
            rect.right <= outer.right + 1 &&
            node.scrollWidth <= node.clientWidth
          );
        }),
      ).toBe(true);
    }
  }
});

test('draws spaces and right-to-left names as they are written', async ({ page }) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  const spaced = 'budget plan 2026.md';
  const hebrew = 'אבגדהוזחטיכלמנ.md';
  await page
    .getByLabel('Select text attachments')
    .setInputFiles(
      [spaced, hebrew].map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('x') })),
    );
  // Where one character of the full name is drawn.
  const drawn = (name: string, index: number) =>
    page
      .getByRole('button', { name: `Preview ${name}` })
      .locator('.coven-attachment-name')
      .evaluate((node, at) => {
        const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let start = at;
        for (let text = texts.nextNode(); text; text = texts.nextNode()) {
          const length = text.textContent?.length ?? 0;
          if (start < length) {
            const range = document.createRange();
            range.setStart(text, start);
            range.setEnd(text, start + 1);
            const { left, width } = range.getBoundingClientRect();
            return { left, width };
          }
          start -= length;
        }
        throw new Error('No such character.');
      }, index);
  expect((await drawn(spaced, spaced.lastIndexOf(' '))).width).toBeGreaterThan(1);
  // The first Hebrew letter is drawn to the right of the last one.
  expect((await drawn(hebrew, 0)).left).toBeGreaterThan((await drawn(hebrew, 13)).left);
});
