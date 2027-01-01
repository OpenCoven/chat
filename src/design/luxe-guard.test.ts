import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import pending from './luxe-guard.pending.json';

/**
 * Keeps the window on one set of tokens and one set of controls
 * (docs/design-authority.md). It only tightens.
 *
 * `luxe-guard.pending.json` counts what each file still has to move over. A
 * count may go down, never up, and a file that reaches zero leaves the list,
 * so the list can't quietly grow back. A lasting exception goes in EXCEPTIONS
 * with its reason.
 */

const ROOT = process.cwd();
const TOKENS = 'src/design/familiars-shell.css';

/** Exact text a file may keep, and why. */
const EXCEPTIONS: Readonly<Record<string, readonly { text: string; why: string }[]>> = {
  'src/design/familiars-shell.css': [
    {
      text: 'linear-gradient(to top, var(--thread-ground, var(--bg-base)), transparent)',
      why: 'Not decoration: it fades scrolled text out above the composer, where it was cut mid-letter.',
    },
  ],
  'src/coven/sidebar/sidebar.css': [
    {
      text: 'linear-gradient(transparent, black var(--from), black var(--to), transparent)',
      why: 'Not decoration: a mask, not a colour. The folded familiar column has no scrollbar, and this shows it scrolls.',
    },
  ],
  'src/ui/textarea.tsx': [
    {
      text: '<textarea',
      why: 'The composer has no frame of its own: the box around it draws the field, and this grows with the draft.',
    },
  ],
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'vendor' ? [] : walk(path);
    return [path];
  });
}

const paths = walk(resolve(ROOT, 'src')).map((path) => relative(ROOT, path).split(sep).join('/'));

function read(path: string): string {
  const text = readFileSync(resolve(ROOT, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return (EXCEPTIONS[path] ?? []).reduce((rest, { text: kept }) => rest.replaceAll(kept, ''), text);
}

type Declaration = Readonly<{ property: string; value: string }>;

function declarations(css: string): Declaration[] {
  return [...css.matchAll(/(?:^|[;{\s])(-?-?[a-z][\w-]*):\s*([^;{}]+)(?=[;}])/g)].map((match) => ({
    property: match[1] ?? '',
    value: (match[2] ?? '').replace(/\s+/g, ' ').trim(),
  }));
}

/** Gaps, and the padding and margin steps, a surface may use. */
const SPACE = new Set([0, 1, 2, 4, 6, 8, 12, 16, 20, 24, 32, 48, 64]);
const RAW_COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(|\boklch\(\s*[\d.]/i;
/** A ring or an edge drawn as a shadow: no blur, and its colour is a token. */
const RING = /^(inset )?-?\d+(px)? -?\d+(px)? 0 [\d.]+(px)? (var\(--[a-z-]+\)|color-mix\(.+\))$/;
const EDGE = /^(inset )?-?\d+(px)? -?\d+(px)? 0 (var\(--[a-z-]+\)|color-mix\(.+\))$/;

function shadowParts(value: string): string[] {
  return value.split(/,(?![^(]*\))/).map((part) => part.trim());
}

/** What is wrong with one declaration outside the token file, or null. */
function offence({ property, value }: Declaration): string | null {
  if (RAW_COLOUR.test(value)) return 'raw colour';
  if (property.startsWith('--')) return null;
  if (/gradient\(/.test(value)) return 'gradient';
  if (property === 'font-size' && /\d(px|rem)\b/.test(value)) return 'raw font size';
  if (property === 'font-weight' && /^\d+$/.test(value) && !/^[456]00$/.test(value))
    return 'font weight';
  if (/radius$/.test(property) && /\d(px|rem)\b/.test(value)) return 'raw corner';
  if (property === 'z-index' && !/^(var\(|calc\(var\(|-?1$|0$|auto$)/.test(value))
    return 'raw layer';
  if (property === 'text-transform' && value === 'uppercase') return 'capitals';
  if (property === 'box-shadow' && value !== 'none') {
    const bad = shadowParts(value).some(
      (part) =>
        !/^var\(--[a-z-]*shadow[a-z-]*\)$/.test(part) && !RING.test(part) && !EDGE.test(part),
    );
    if (bad) return 'raw shadow';
  }
  if (/^(row-|column-)?gap$/.test(property)) {
    const steps = [...value.matchAll(/(?<![\w.-])([\d.]+)(px|rem)/g)];
    if (steps.some(([, n, unit]) => unit === 'rem' || !SPACE.has(Number(n))))
      return 'gap off scale';
  }
  return null;
}

function offencesIn(path: string): string[] {
  if (path.endsWith('.css')) {
    return declarations(read(path)).flatMap((item) => {
      // In the token file, a custom property is where a raw value belongs.
      if (path === TOKENS && item.property.startsWith('--')) return [];
      const problem = offence(item);
      return problem ? [`${problem}: ${item.property}: ${item.value}`] : [];
    });
  }
  // The design system is where the browser's own controls are wrapped.
  if (path.startsWith('src/design/')) return [];
  return [...read(path).matchAll(/<(button|select|dialog|textarea)\b/g)].map(
    ([, tag]) => `raw <${tag}>`,
  );
}

const checked = paths.filter((path) => /\.(css|tsx)$/.test(path) && !/\.test\.tsx$/.test(path));
const allowed: Readonly<Record<string, number>> = pending;

describe('one set of tokens and controls', () => {
  it.each(checked)('%s', (path) => {
    const found = offencesIn(path);
    const limit = allowed[path] ?? 0;
    expect(
      found.length,
      `${path} has ${found.length} raw values or controls; ${limit} are listed as pending.\n` +
        `More: use a token or a shared component (docs/design-authority.md).\n` +
        `Fewer: lower the number in src/design/luxe-guard.pending.json, or remove the line at 0.\n${found.join('\n')}`,
    ).toBe(limit);
  });

  it('lists only files that exist and still have something pending', () => {
    for (const [path, count] of Object.entries(allowed)) {
      expect(checked, path).toContain(path);
      expect(count, path).toBeGreaterThan(0);
    }
  });

  it('keeps every exception real, with a reason', () => {
    for (const [path, items] of Object.entries(EXCEPTIONS)) {
      const text = readFileSync(resolve(ROOT, path), 'utf8');
      for (const { text: kept, why } of items) {
        expect(text, `${path} no longer contains its exception`).toContain(kept);
        expect(why.length).toBeGreaterThan(20);
      }
    }
  });
});

describe('tokens', () => {
  it('are all declared somewhere', () => {
    const sheets = paths
      .filter((path) => path.endsWith('.css'))
      .map((path) => ({ path, css: read(path) }));
    const code = paths
      .filter((path) => /\.tsx?$/.test(path))
      .map(read)
      .join('\n');
    const declared = new Set([
      ...sheets.flatMap(({ css }) => [...css.matchAll(/(--[a-z][\w-]*)\s*:/g)].map((m) => m[1])),
      // Set inline by a component, such as --size on an avatar.
      ...[...code.matchAll(/['"`](--[a-z][\w-]*)['"`]/g)].map((m) => m[1]),
      // Set by Base UI on its positioners.
      '--available-height',
      '--transform-origin',
    ]);
    const missing = sheets.flatMap(({ path, css }) =>
      [...css.matchAll(/var\((--[a-z][\w-]*)/g)]
        .filter(([, name]) => !declared.has(name))
        .map(([, name]) => `${path}: ${name}`),
    );
    expect([...new Set(missing)]).toEqual([]);
  });
});
