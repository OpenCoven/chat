// Reads a stylesheet as text, for the tests that guard what its rules say.

/** The declarations of the first rule whose selector is exactly `selector`. */
export function declarations(source: string, selector: string): Map<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = source.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  if (!rule?.[1]) throw new Error(`no rule for ${selector}`);
  const found = new Map<string, string>();
  for (const [, name, value] of rule[1].matchAll(/([a-z-]+):\s*([^;]+);/g)) {
    if (name !== undefined && value !== undefined)
      found.set(name, value.replace(/\s+/g, ' ').trim());
  }
  return found;
}

/** A length in px from a declaration such as "6px" or "6px 4px" (its first value). */
export function px(value: string | undefined): number {
  const match = value?.match(/^(-?\d+(?:\.\d+)?)px/);
  if (!match?.[1]) throw new Error(`not a px length: ${value}`);
  return Number(match[1]);
}
