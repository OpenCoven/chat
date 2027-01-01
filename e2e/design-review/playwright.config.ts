import { defineConfig, devices } from '@playwright/test';
import { readPreviewPort } from '../preview-port';

// Only for the rendered-screen pass in capture.review.ts; see that file.
// Several worktrees may review at once; each picks its own port.
const port = readPreviewPort('COVEN_REVIEW_PORT', 4187);
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  outputDir: '../../test-results/design-review',
  testDir: '.',
  testMatch: '*.review.ts',
  fullyParallel: true,
  reporter: 'list',
  workers: 4,
  timeout: 240_000,
  use: { baseURL: url },
  projects: [
    // The macOS window is WKWebView, so WebKit is the reference.
    { name: 'webkit', use: { ...devices['Desktop Safari'], deviceScaleFactor: 1 } },
    // Safari-style Tab skips buttons by default; the focus walk also runs here.
    {
      name: 'chromium',
      grep: /mention portal and focus/,
      use: { ...devices['Desktop Chrome'], deviceScaleFactor: 1 },
    },
  ],
  webServer: {
    command: `corepack pnpm build && corepack pnpm exec vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: '../..',
    url,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
