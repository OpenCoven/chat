import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('a pending attachment belongs to its original familiar through navigation', async ({
  page,
}) => {
  await installRuntimeFixture(page, true, undefined, 2);
  await page.goto('/');
  const first = page.getByRole('textbox', { name: 'Message Local familiar' });
  await first.fill('First draft');
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === 'slow.txt') {
        await new Promise<void>((resolve) => {
          window.addEventListener('finish-file-read', () => resolve(), { once: true });
        });
      }
      return read.call(this);
    };
  });
  const picker = page.getByLabel('Select text attachments');
  await picker.setInputFiles({
    name: 'slow.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('first'),
  });
  await expect(page.getByText('Reading files…')).toBeVisible();
  await expect(first).toBeDisabled();
  await page
    .getByRole('button', { name: 'Familiar 1', exact: true })
    .locator('.coven-agent-face')
    .click();
  const second = page.getByRole('textbox', { name: 'Message Familiar 1' });
  await expect(second).toBeEnabled();
  await expect(page.getByText('Reading files…')).toHaveCount(0);
  await second.fill('Second draft');
  await picker.setInputFiles({
    name: 'other.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('second'),
  });
  await expect(page.getByRole('button', { name: 'Remove other.txt' })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('finish-file-read')));
  await expect(second).toHaveValue('Second draft');
  await expect(page.getByRole('button', { name: 'Remove slow.txt' })).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Local familiar (unsent draft)' })
    .locator('.coven-agent-face')
    .click();
  await expect(first).toHaveValue('First draft');
  await expect(page.getByRole('button', { name: 'Remove slow.txt' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove other.txt' })).toHaveCount(0);
});
