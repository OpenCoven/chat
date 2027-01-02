// Match the CLI field only, just as cli_selection.rs does. The parenthetical
// engine and pin are separate versions, not evidence of the CLI identity.
export function isCoven(output, version) {
  if (typeof output !== 'string') return false;
  const match = /^coven v?(\d+\.\d+\.\d+)(?: \(engine .*\))?$/.exec(output.trim());
  return !!match && match[1] === version;
}

export function setupNames(text, candidate, recommended) {
  const installed =
    /This computer has (coven v?\d+\.\d+\.\d+(?: \(engine [^)]*\))?)\.(?=\s|$)/.exec(text);
  const supported = /Chat supports Coven (\d+\.\d+\.\d+)\.(?=\s|$)/.exec(text);
  return isCoven(installed?.[1], candidate) && supported?.[1] === recommended;
}

// setup.rs::version_triple requires three canonical unsigned 64-bit components.
export function stableTriple(version) {
  if (typeof version !== 'string') return null;
  const parts = version.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^(0|[1-9]\d{0,19})$/.test(part))) return null;
  const numbers = parts.map(BigInt);
  return numbers.every((value) => value <= 18446744073709551615n) ? numbers : null;
}

export function engineMeetsMinimum(version, minimum) {
  if (typeof version !== 'string') return false;
  const actual = stableTriple(version.trim().replace(/^v/, ''));
  const required = stableTriple(minimum);
  if (!actual || !required) return false;
  for (let i = 0; i < 3; i++) {
    if (actual[i] !== required[i]) return actual[i] > required[i];
  }
  return true;
}
