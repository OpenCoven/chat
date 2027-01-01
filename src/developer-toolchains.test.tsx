import { readFileSync } from 'node:fs';
import { render } from '@testing-library/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { expect, test } from 'vitest';
import { dependencies, devDependencies } from '../package.json';

test('the developer guide lists the package versions used by a frozen install', () => {
  const guide = readFileSync('docs/developer-toolchains.md', 'utf8');
  const { container } = render(<Markdown remarkPlugins={[remarkGfm]}>{guide}</Markdown>);
  // Compare rendered cells so edits to prose, code spans and row order are harmless.
  const pins = Object.fromEntries(
    Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr'), (row) =>
      Array.from(row.cells, (cell) => cell.textContent.trim()),
    ),
  );
  expect(pins).toMatchObject({
    React: dependencies.react,
    'React DOM': dependencies['react-dom'],
    TypeScript: devDependencies.typescript,
    Vite: devDependencies.vite,
    Vitest: devDependencies.vitest,
    'Testing Library React': devDependencies['@testing-library/react'],
    'Testing Library jest-dom': devDependencies['@testing-library/jest-dom'],
    Playwright: devDependencies['@playwright/test'],
    Biome: devDependencies['@biomejs/biome'],
    'Tauri CLI': devDependencies['@tauri-apps/cli'],
  });
});
