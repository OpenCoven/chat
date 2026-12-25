import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ACTION_ROLES, type ActionRole } from './action-roles';

/**
 * The role table is only worth having if it matches the one button the app
 * draws and the names the vendored composer calls it by.
 */

const shell = readFileSync(resolve(process.cwd(), 'src/design/familiars-shell.css'), 'utf8');
const shared = readFileSync(resolve(process.cwd(), 'src/ui/ui.css'), 'utf8');
const adapter = readFileSync(resolve(process.cwd(), 'src/ui/button.tsx'), 'utf8');

const ROLES: readonly ActionRole[] = ['default', 'emphasized', 'destructive', 'quiet', 'inline'];
/** `.fr-btn--*` modifiers that change size or shape, not meaning. */
const SHAPES = new Set(['sm', 'full', 'icon']);

const names = adapter.match(/const VARIANT[^{]*\{([\s\S]*?)\}/)?.[1] ?? '';
const translated = new Map(
  [...names.matchAll(/(\w+): '(\w+)'/g)].map((m) => [m[1] ?? '', m[2] ?? ''] as const),
);

describe('action roles', () => {
  it('covers exactly the five roles, each drawn its own way', () => {
    expect(Object.keys(ACTION_ROLES).sort()).toEqual([...ROLES].sort());
    expect(new Set(ROLES.map((role) => ACTION_ROLES[role].shell)).size).toBe(ROLES.length);
  });

  it.each(ROLES)('%s names a variant the stylesheet draws', (role) => {
    expect(shell).toMatch(new RegExp(`^\\.fr-btn--${ACTION_ROLES[role].shell}\\s*\\{`, 'm'));
  });

  it('accounts for every .fr-btn modifier that is a variant, not a shape', () => {
    const modifiers = [...shell.matchAll(/^\.fr-btn--([a-z]+)\s*\{/gm)].map((m) => m[1] ?? '');
    const variants = [...new Set(modifiers)].filter((name) => !SHAPES.has(name)).sort();
    expect(variants).toEqual(ROLES.map((role) => ACTION_ROLES[role].shell).sort());
  });

  it('translates every name the composer uses to the same role', () => {
    const table = ROLES.flatMap((role) => {
      const { shared: name, shell: variant } = ACTION_ROLES[role];
      return name ? [[name, variant] as const] : [];
    });
    expect([...translated].sort()).toEqual([...table].sort());
  });

  it('leaves the vendored sheet without a button of its own', () => {
    expect(shared).not.toContain('[data-slot="button"]');
  });
});
