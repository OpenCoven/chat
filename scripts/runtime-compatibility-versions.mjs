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
