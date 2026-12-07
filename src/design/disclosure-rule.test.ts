import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(process.cwd(), 'src');
const EXEMPT = new Set(['design/familiars-ui.tsx']);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

function offenders(): string[] {
  return walk(SRC)
    .map((path) => relative(SRC, path).split(sep).join('/'))
    .filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
    .filter((file) => !file.startsWith('vendor/') && !EXEMPT.has(file))
    .filter((file) => /<(details|summary)\b/.test(readFileSync(join(SRC, file), 'utf8')));
}

describe('disclosure rule', () => {
  // Remove `.fails` once the last <details> is migrated (Task 3).
  it.fails('no component uses raw <details> or <summary>', () => {
    const files = offenders();
    expect(
      files,
      `Use the shared Disclosure control instead of <details>/<summary>. See docs/design-authority.md#disclosures. Offending files:\n${files.join('\n')}`,
    ).toEqual([]);
  });
});
