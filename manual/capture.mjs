import { chromium } from '@playwright/test';
import { installRuntimeFixture } from '../e2e/fixtures/runtime.ts';
import { preview } from 'vite';
const server = await preview({ preview: { host: '127.0.0.1', port: 4361, strictPort: true } });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 840 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  });
  await installRuntimeFixture(page);
  await page.goto('http://127.0.0.1:4361/');
  await page
    .getByRole('textbox', { name: 'Message Local familiar' })
    .fill('What did we decide about the archive?');
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: '.artifacts/manual/window.png' });
} finally {
  await browser.close();
  await server.close();
}
