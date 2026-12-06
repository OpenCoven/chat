import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { outline, until } from './driver.mjs';

export async function observeIntelUpdate({ lane, appPath, out, attach, screen, originalPid, familiar, shot }) {
  const digest = () => createHash('sha256').update(readFileSync(appPath)).digest('hex');
  const expected = (version) => readFileSync(join(out, 'exe-' + version + '.sha256'), 'utf8').trim();
  const observations = { originalPid, baselineSha256: digest() };
  assert.equal(observations.baselineSha256, expected('0.1.4'));
  const record = async (name) => {
    const text = outline(await lane.app.snapshot(), 0, [], 1000).join('\n');
    writeFileSync(join(out, name + '.txt'), text);
    return text;
  };
  const about = async () => {
    await lane.app.click(await lane.app.one('button', 'Open settings'));
    const button = (await lane.app.all('button', 'About'))[0] ?? await lane.app.one('tab', 'About');
    await lane.app.click(button);
  };
  const checkHistory = async () => {
    await lane.app.one('heading', 'Marker saved');
    await lane.app.one('heading', 'Recalled proof-dec539');
  };
  await lane.send(familiar, '[[remember]] proof-dec539', 'heading', 'Marker saved');
  await lane.send(familiar, '[[recall]] Recall the saved marker.', 'heading', 'Recalled proof-dec539');
  await checkHistory();
  await record('history-before');
  await about();
  const check = (await lane.app.all('button', 'Check for updates'))[0];
  if (check) await lane.app.click(check);
  const restart = await lane.app.one('button', 'Restart to update', { timeout: 90000 });
  assert.match(await record('offered'), /Version 0\.1\.5 is available/);
  shot('offered');
  await lane.app.click(restart);
  const newPid = await until('a new process for the updated executable', () => {
    const rows = execFileSync('ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' }).split('\n');
    return rows.map((row) => /^\s*(\d+)\s+(.+?)\s*$/.exec(row))
      .find((m) => m && Number(m[1]) !== originalPid && m[2] === appPath)?.[1];
  }, 180000, 500);
  observations.newPid = Number(newPid);
  observations.updatedSha256 = digest();
  assert.equal(observations.updatedSha256, expected('0.1.5'));
  assert.notEqual(observations.updatedSha256, observations.baselineSha256);
  execFileSync('codesign', ['--verify', '--strict', appPath.split('/Contents/')[0]]);
  lane.app = await attach({ pid: observations.newPid }, screen);
  await lane.app.activate();
  const engine = await until('retained chat or installed engine update', async () =>
    (await lane.app.all('button', 'Update the engine'))[0] ?? (await lane.app.count('textbox', 'Message ' + familiar) && 'chat'), 90000);
  if (engine !== 'chat') await lane.app.click(engine);
  await lane.app.one('textbox', 'Message ' + familiar, { timeout: 600000 });
  await checkHistory();
  await record('history-after');
  shot('retained');
  await about();
  const button = await until('an enabled update check', async () =>
    (await lane.app.all('button', /^Check (again|for updates)$/)).find((b) => b.enabled), 90000);
  await lane.app.click(button);
  await lane.app.one('button', 'Check again', { timeout: 90000 });
  assert.match(await record('current'), /You have the newest version, 0\.1\.5/);
  writeFileSync(join(out, 'updater.json'), JSON.stringify(observations, null, 2));
}
