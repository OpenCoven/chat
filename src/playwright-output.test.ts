// @vitest-environment node
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import review from '../e2e/design-review/playwright.config';
import browser from '../playwright.config';

// Playwright cleans each output directory before running. Its default also
// contains Vitest's live Git fixtures and retained Phase 1 evidence.
test.each([
  ['playwright', '.', browser],
  ['design-review', 'e2e/design-review', review],
] as const)('%s cleans only its own results', (suite, directory, config) => {
  expect(resolve(directory, config.outputDir ?? '')).toBe(resolve('test-results', suite));
});
