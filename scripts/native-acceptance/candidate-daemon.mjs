// 'daemon status --json' can succeed for stopped and stale daemons. Its
// running verdict alone doesn't identify which build answered the request.
import { get } from 'node:http';
import { join } from 'node:path';

export function daemonSocket(profile, status, windows) {
  if (
    status?.status !== 'running' ||
    status.ok !== true ||
    !Number.isSafeInteger(status.pid) ||
    status.pid < 1
  )
    throw new Error('Expected a running Coven daemon with a process ID');
  if (!windows) return join(profile, 'coven.sock');
  // The CLI reports the owner-only local pipe name, without the pipe prefix.
  if (
    typeof status.socket !== 'string' ||
    !/^coven-daemon-(?:v[12]-[0-9a-f]{32}|[0-9a-f]{16})\.sock$/.test(status.socket)
  )
    throw new Error('Expected a local Coven daemon pipe name');
  return `\\\\.\\pipe\\${status.socket}`;
}

async function readHealth(socketPath, signal) {
  try {
    const response = await new Promise((resolve, reject) => {
      get(
        { socketPath, path: '/api/v1/health', agent: false, signal, headers: { Host: 'coven' } },
        resolve,
      ).on('error', reject);
    });
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 64 * 1024) throw new Error();
      chunks.push(chunk);
    }
    if (response.statusCode !== 200 || !response.complete) throw new Error();
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error(
      signal.aborted
        ? 'Coven daemon health request timed out'
        : 'Expected a complete JSON response from Coven daemon health (HTTP 200, at most 64 KiB)',
    );
  }
}

export async function daemonEvidence({
  profile,
  windows,
  status,
  version,
  protocols,
  signal = AbortSignal.timeout(5000),
}) {
  const health = await readHealth(daemonSocket(profile, status, windows), signal);
  if (health?.ok !== true || health.daemon?.pid !== status.pid)
    throw new Error('Coven daemon health does not confirm the running process');
  if (!protocols.includes(health.apiVersion))
    throw new Error('Coven daemon health does not report an accepted protocol');
  if (health.covenVersion !== version)
    throw new Error(`Coven daemon health does not identify the expected Coven ${version}`);
  return { pid: status.pid, apiVersion: health.apiVersion, covenVersion: version };
}
