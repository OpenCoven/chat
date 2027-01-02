// Evidence checks for the candidate workflow. Keep the supported releases and
// minimum engine version in runtime-compatibility.json.
import { stableTriple } from '../runtime-compatibility-versions.mjs';

export function installedEngine(status) {
  if (status?.installed !== true || typeof status.path !== 'string' || !status.path.trim())
    throw new Error('Expected engine status to identify an installed engine path');
  const version = typeof status.version === 'string' && status.version.trim().replace(/^v/, '');
  if (!stableTriple(version)) throw new Error('Expected engine status to report a stable version');
  return { path: status.path, version };
}
