// Drive the installed app. Read the CLI ledger and OS process table independently
// of the window so an enabled composer alone cannot pass the recovery check.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { familiarRow, PLATFORM, until } from './driver.mjs';
import { Row, refreshLocalData, showFamiliars } from './rows.mjs';
import { chatDataDir, idOf } from './unavailable-row.mjs';

const command = (file, args) => execFileSync(file, args, { encoding: 'utf8', timeout: 30_000 });
const ledger = (cli, args) => JSON.parse(command(cli, [...args, '--json']));

function processTable() {
  if (PLATFORM === 'windows') {
    const script =
      '$ErrorActionPreference="Stop"; Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress';
    return JSON.parse(command('powershell.exe', ['-NoProfile', '-Command', script])).map((p) => ({
      pid: p.ProcessId,
      parent: p.ParentProcessId,
      name: p.Name.toLowerCase().replace(/\.exe$/, ''),
    }));
  }
  return command('ps', ['-axo', 'pid=,ppid=,comm='])
    .trim()
    .split('\n')
    .map((line) => {
      const [, pid, parent, name] = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      return { pid: Number(pid), parent: Number(parent), name: basename(name.trim()) };
    });
}

function descendants(table, root) {
  const children = table.filter((p) => p.parent === root && p.pid !== root);
  return children.flatMap((p) => [p, ...descendants(table, p.pid)]);
}

function conversation(cli, familiarId) {
  const heads = JSON.parse(readFileSync(join(chatDataDir(), 'chat-canonical-v1.json'), 'utf8'));
  const id = heads[familiarId];
  if (!id) throw new Error('Chat recorded no session for the selected familiar');
  const session = ledger(cli, ['sessions', 'show', id]);
  if (session.id !== id || session.familiar_id !== familiarId || session.harness !== 'coven-code')
    throw new Error(`Unexpected session identity for ${familiarId}: ${id}`);
  return { id, group: session.conversation_id || id };
}

async function select(lane, name) {
  await showFamiliars(lane);
  await lane.app.click(await lane.app.one('button', familiarRow(name), { timeout: 30_000 }));
  await lane.composer(name);
  await lane.idle();
}

async function stop(lane, row, name, familiarId, saved) {
  const before = lane.tokens('slow');
  await lane.app.click(await lane.composer(name));
  await lane.app.type('[[slow]] Wait for Stop.');
  await lane.app.click(await lane.app.one('button', 'Send'));
  const button = await lane.app.one('button', 'Stop run', { timeout: 60_000 });
  await until('the slow provider request', () => lane.tokens('slow') > before, 60_000);
  const table = processTable();
  const appTree = descendants(table, lane.app.pid);
  const roots = appTree.filter(
    (p) =>
      p.name === 'coven' && descendants(table, p.pid).some((child) => child.name === 'coven-code'),
  );
  if (roots.length !== 1)
    throw new Error(`Expected one live Coven run with an engine: ${JSON.stringify(appTree)}`);
  const tracked = [roots[0], ...descendants(table, roots[0].pid)];
  row.note('live run processes', tracked);
  const interrupted = conversation(lane.cli, familiarId);
  const engineHome =
    process.env.COVEN_CODE_HOME ||
    join(process.env.COVEN_HOME || join(homedir(), '.coven'), 'code');
  const file = join(engineHome, 'sessions', `${interrupted.group}.json`);
  row.expect('engine history exists before Stop', existsSync(file), saved);
  row.note('stopped conversation', interrupted);
  await lane.app.click(button);
  await lane.idle();
  let survivors;
  try {
    await until(
      'the stopped CLI, engine and descendants to exit',
      () => {
        const current = new Set(processTable().map((p) => p.pid));
        survivors = tracked.filter((p) => current.has(p.pid));
        return !survivors.length;
      },
      15_000,
      500,
    );
  } finally {
    row.expect(
      'run processes still alive',
      survivors?.map((p) => p.pid),
      [],
    );
  }
  row.expect('slow provider calls', lane.tokens('slow') - before, 1);
  return interrupted;
}

export async function stopRecoveryRow(lane, { first, relaunch, log }) {
  const name = first ? 'Finch' : 'Robin';
  const row = new Row(
    first ? '738-first' : '738-saved',
    first
      ? 'Stop a first reply, send, relaunch and recall'
      : 'Stop a later reply and recall the saved conversation',
  );
  const marker = `proof-${randomBytes(12).toString('hex')}`;
  const start = log().length;
  const result = await lane.attempt(row, async () => {
    command(lane.cli, ['familiars', 'create', '--json', '--', name]);
    const familiarId = idOf(ledger(lane.cli, ['familiars']), name);
    if (!familiarId) throw new Error(`Coven lists no familiar named ${name}`);
    await showFamiliars(lane);
    await refreshLocalData(lane.app);
    await select(lane, name);
    const remember = () => lane.send(name, `[[remember]] ${marker}`, 'heading', 'Marker saved');
    const recall = () =>
      lane.send(name, '[[recall]] Recall the saved marker.', 'heading', `Recalled ${marker}`);
    let seeded;
    if (!first) {
      await remember();
      seeded = conversation(lane.cli, familiarId);
      row.note('seed turn', seeded);
    }
    const stopped = await stop(lane, row, name, familiarId, !first);
    // Chat restores the stopped prompt as an editable draft. Replace it as a user would.
    row.note('draft restored after Stop', await lane.composerValue(name));
    await lane.clearComposer(name);
    await until('the restored draft to clear', async () => (await lane.composerValue(name)) === '');
    if (seeded) row.expect('stop uses the seeded conversation', stopped.group, seeded.group);
    if (first) {
      await remember();
      seeded = conversation(lane.cli, familiarId);
      row.expect('next send uses the stopped conversation', seeded.group, stopped.group);
      await relaunch();
      await select(lane, name);
      row.expect('restored head', conversation(lane.cli, familiarId), seeded);
    }
    await recall();
    const final = conversation(lane.cli, familiarId);
    row.note('follow-up turn', final);
    row.expect('follow-up conversation', final.group, stopped.group);
    row.check(
      'follow-up has its own ledger entry',
      final.id !== stopped.id && final.id !== seeded.id,
    );
    row.expect(
      'provider request sequence',
      log()
        .slice(start)
        .map((e) => e.token),
      first ? ['slow', 'remember', 'recall'] : ['remember', 'slow', 'recall'],
    );
  });
  result.note('provider calls observed', log().slice(start));
  return result;
}
