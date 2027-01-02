// Loaded only by the disposable live-check CLI tests.
import child from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const policy = JSON.parse(readFileSync('runtime-compatibility.json', 'utf8'));
const scenario = process.env.DISTRIBUTION_FIXTURE;
const sources = Object.values(policy.reviewedSources);
let checkedSource = false;
child.execFileSync = (program, args, options) => {
  if (scenario === 'timeout' && options.timeout === 60000)
    throw Object.assign(new Error('fixture-private-body'), { code: 'ETIMEDOUT' });
  const url = args.find((value) => value.startsWith('repos/'));
  if (program !== 'gh' || !url) throw new Error('Unexpected invocation');
  if (url.includes('/commits/v')) {
    if (checkedSource && scenario === 'moved' && url.endsWith(policy.minimum))
      return '0'.repeat(40);
    return policy.reviewedSources[url.split('/commits/v')[1]].commit;
  }
  if (url.includes('/contents/')) {
    const { threads, engineDefault } = sources.find((row) => url.endsWith(row.commit));
    checkedSource = true;
    if (scenario === 'policy') writeFileSync('runtime-compatibility.json', '{}');
    if (url.includes('Cargo.lock'))
      return `[[package]]
name = "coven-threads-core"
version = "${policy.wardAudit.readWrite}"
source = "git+https://github.com/OpenCoven/coven-threads?rev=${threads}#${threads}"`;
    if (url.includes('models.rs'))
      return `pub const PROTOCOL_VERSION: &str = "${policy.daemon[0]}";`;
    return [
      `version = "${engineDefault}"`,
      'contract = 1',
      '[sha256]',
      ...Object.values(policy.targets).map(
        ({ engine }) => `"${engine.asset}" = "${engine.sha256}"`,
      ),
    ].join('\n');
  }
  if (scenario === 'truncated') return '{"secret":"fixture-private-body"';
  if (scenario === 'transport') throw new Error('fixture-private-body');
  const latest = url.endsWith('/latest');
  const kind = url.includes('/coven-code/') ? 'engine' : 'cli';
  const version = latest ? policy.minimum : url.split('/tags/v')[1];
  const assets = Object.values(policy.targets).map((row) => ({
    name: row[kind].asset,
    size: row[kind].size,
    digest: `sha256:${row[kind].sha256}`,
  }));
  if (checkedSource && scenario === 'asset' && kind === 'cli' && !latest) assets.pop();
  return JSON.stringify({
    tag_name: `v${version}`,
    assets,
    prerelease: false,
    draft:
      latest && scenario === 'draft' ? true : latest && scenario === 'missing' ? undefined : false,
  });
};
syncBuiltinESMExports();
globalThis.fetch = async () => {
  if (scenario === 'offline') throw new Error('fixture-private-body');
  return Response.json({
    name: '@opencoven/cli',
    version: checkedSource && scenario === 'npm' ? '99.0.0' : policy.recommended,
  });
};
