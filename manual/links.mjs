import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const links = readFileSync('.artifacts/manual/links.txt', 'utf8').trim().split('\n');
const checked = new Set();
const api = (path) =>
  JSON.parse(
    execFileSync('gh', ['api', 'repos/' + path], { encoding: 'utf8', maxBuffer: 16000000 }),
  );
const releases = JSON.parse(
  execFileSync(
    'gh',
    ['api', '--paginate', '--slurp', 'repos/OpenCoven/chat/releases?per_page=100'],
    {
      encoding: 'utf8',
      maxBuffer: 16000000,
    },
  ),
).flat();
const published = releases.find((r) => !r.draft && r.tag_name.startsWith('v'));
const [snapshot] = JSON.parse(readFileSync('manual/releases.json', 'utf8'));
if (!published || snapshot.tag !== published.tag_name)
  throw Error('Refresh manual/releases.json and check the latest published installation guide.');
const manifest = api('OpenCoven/chat/contents/runtime-compatibility.json?ref=' + snapshot.tag);
const pins = JSON.parse(Buffer.from(manifest.content, 'base64').toString('utf8'));
const { requirements } = JSON.parse(readFileSync('manual/dist/requirements.json', 'utf8'));
const runtime = requirements.find((row) => row.title === 'Engine compatibility and migration');
const missions = requirements.find((row) => row.title === 'Missions and handoffs');
if (
  !runtime.behavior.includes('Coven ' + pins.recommended) ||
  !runtime.behavior.includes('Coven Code ' + pins.engine.chatMinimum) ||
  !missions.behavior.includes('Coven ' + pins.recommended)
)
  throw Error('Review setup and Missions against the published runtime manifest.');
const snapshots = new Map();
let errors = 0;
for (const link of links) {
  try {
    const { hostname, pathname, hash } = new URL(link);
    if (hostname !== 'github.com') {
      execFileSync('curl', ['--fail', '-LsS', '--max-time', '30', '-o', '/dev/null', link]);
      continue;
    }
    const [, org, project, kind, id, ...parts] = pathname.split('/');
    const repo = org + '/' + project;
    if (kind === 'blob') {
      const key = repo + '/' + id;
      if (!snapshots.has(key))
        snapshots.set(
          key,
          new Set(api(repo + '/git/trees/' + id + '?recursive=1').tree.map((x) => x.path)),
        );
      if (!snapshots.get(key).has(parts.join('/'))) throw Error('Missing source');
      if (
        hash &&
        !Buffer.from(api(repo + '/contents/' + parts.join('/') + '?ref=' + id).content, 'base64')
          .toString('utf8')
          .split('\n')
          .some(
            (s) =>
              s.startsWith('#') &&
              '#' + s.replace(/^#+ /, '').replaceAll('`', '').toLowerCase().replaceAll(' ', '-') ===
                hash,
          )
      )
        throw Error('Missing anchor');
    } else if (kind === 'actions' && id === 'runs') {
      const [run, type, job] = parts;
      if (type === 'job') {
        const record = api(repo + '/actions/jobs/' + job);
        if (String(record.run_id) !== run || record.conclusion !== 'success')
          throw Error('Check passing job evidence');
      } else if (api(repo + '/actions/runs/' + run).conclusion !== 'success')
        throw Error('Check passing run evidence');
    } else if (kind === 'releases') {
      if (!id) continue;
      const release = releases.find((r) => r.tag_name === parts[0]);
      if (
        !release ||
        (id === 'download' && !release.assets.some((a) => a.browser_download_url === link))
      )
        throw Error('Missing release or asset');
    } else {
      const path =
        kind === 'issues' || kind === 'pull'
          ? repo + '/issues' + (id ? '/' + id : '?per_page=1')
          : kind === 'compare'
            ? repo + '/compare/' + id
            : repo;
      if (!checked.has(path)) {
        api(path);
        checked.add(path);
      }
      if (hash.startsWith('#issuecomment-')) api(repo + '/issues/comments/' + hash.slice(14));
    }
  } catch (e) {
    console.error(link, e.message.slice(0, 140));
    errors++;
  }
}
console.log(links.length, 'references,', errors, 'failures');
process.exitCode = errors ? 1 : 0;
