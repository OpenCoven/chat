import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Guards that keep the window on one icon set and one type system.
 *
 * Icons: every glyph comes from the official Phosphor kit through
 * src/design/minimal-icons.tsx, in its light weight, so a new control can't
 * quietly bring a second icon library or a hand-drawn SVG with other strokes.
 *
 * Type: Inter's optical-size build, with the character variants the shell
 * sets, and JetBrains Mono for code.
 */

const ROOT = process.cwd();
const SOURCE = resolve(ROOT, 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'vendor' ? [] : sourceFiles(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const files = sourceFiles(SOURCE).map((path) => ({
  path: relative(ROOT, path),
  text: readFileSync(path, 'utf8'),
}));

describe('icons', () => {
  const ICON_MODULE = 'src/design/minimal-icons.tsx';

  it('come from one module, which alone imports an icon library', () => {
    const libraries =
      /from ['"](@phosphor-icons\/[^'"]+|lucide[^'"]*|react-icons[^'"]*|@heroicons\/[^'"]+|@radix-ui\/react-icons|@tabler\/[^'"]+|react-feather)['"]/;
    const importers = files.filter((file) => libraries.test(file.text)).map((file) => file.path);
    expect(importers).toEqual([ICON_MODULE]);
  });

  it('are never drawn inline, so every glyph shares the kit’s strokes', () => {
    const drawn = files
      .filter((file) => file.path.endsWith('.tsx') && file.path !== ICON_MODULE)
      .filter((file) => /<svg[\s>]/.test(file.text))
      .map((file) => file.path);
    expect(drawn).toEqual([]);
  });

  it('use the light weight, and the fill weight only for names that say so', () => {
    const module = readFileSync(resolve(ROOT, ICON_MODULE), 'utf8');
    expect(module).toContain("weight={FILLED.has(name) ? 'fill' : 'light'}");
    const filled = /const FILLED = new Set<IconName>\(\[([^\]]*)\]\)/.exec(module)?.[1] ?? '';
    for (const name of filled.match(/'[^']+'/g) ?? []) expect(name).toMatch(/-fill'$/);
  });
});

describe('type', () => {
  const main = readFileSync(resolve(SOURCE, 'main.tsx'), 'utf8');
  const shell = readFileSync(resolve(SOURCE, 'design/familiars-shell.css'), 'utf8');

  it('loads Inter’s optical-size build and JetBrains Mono, both variable', () => {
    expect(main).toMatch(/^import '@fontsource-variable\/inter\/opsz\.css';$/m);
    expect(main).toMatch(/^import '@fontsource-variable\/jetbrains-mono';$/m);
    // The opsz build registers the same family the tokens name.
    const opsz = readFileSync(
      resolve(ROOT, 'node_modules/@fontsource-variable/inter/opsz.css'),
      'utf8',
    );
    expect(opsz).toContain("font-family: 'Inter Variable'");
    expect(opsz).toMatch(/font-weight: 100 900/);
  });

  it('sets Inter’s calmer UI forms, optical sizing and grayscale smoothing on the shell', () => {
    expect(shell).toContain('font-feature-settings: "cv02", "cv03", "cv04", "cv11";');
    expect(shell).toContain('font-optical-sizing: auto;');
    expect(shell).toContain('-webkit-font-smoothing: antialiased;');
  });

  it('names no other text face in the chat window', () => {
    // styles.css leads with the OS face on purpose (see its comment); the chat
    // shell, its design system and the composer use the tokens.
    const faces = files
      .filter((file) => /^src\/(coven|design|ui)\/.*\.css$/.test(file.path))
      .flatMap((file) =>
        [...file.text.matchAll(/font-family:\s*([^;]+);/g)].map((match) => ({
          path: file.path,
          family: match[1] ?? '',
        })),
      )
      .filter(
        ({ family }) =>
          !/^(var\(--font-[a-z-]+[,)]|inherit|"Inter Variable"|"JetBrains Mono Variable")/.test(
            family.trim(),
          ),
      );
    expect(faces).toEqual([]);
  });
});
