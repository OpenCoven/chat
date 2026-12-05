// Uses the installed app, native events, the OS accessibility tree and screenshots.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { center, MOD, PLATFORM, readClipboard, screenshot, until, walk } from './driver.mjs';
import { Row, showFamiliars } from './rows.mjs';

const people = [
  {
    id: 'portrait-coral',
    name: 'Rowan',
    role: 'Visual design and identity stewardship for shared familiar workspaces',
    description: 'Reviews the coral portrait.',
    color: 'coral',
  },
  {
    id: 'portrait-teal',
    name: 'Rowan',
    role: 'Research',
    description: 'Reviews the teal portrait.',
    color: 'teal',
  },
  {
    id: 'portrait-fern',
    name: 'Fern',
    role: 'Archivist',
    description: 'Keeps the records.',
    color: null,
  },
];
const imageTool = fileURLToPath(new URL('./portrait-image.py', import.meta.url));
const run = (command, args) =>
  execFileSync(command, args, { encoding: 'utf8', timeout: 60000 }).trim();

// This suite runs only on an ephemeral runner. Read back the effective OS preference.
export function reduceMotion() {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Use a fresh hosted runner for this suite.');
  if (PLATFORM === 'mac') {
    run('defaults', ['write', 'com.apple.universalaccess', 'reduceMotion', '-bool', 'true']);
    const actual = run('swift', [
      '-e',
      'import AppKit; print(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)',
    ]);
    assert.equal(actual, 'true', 'macOS reduced motion');
  } else {
    const result = run('powershell.exe', [
      '-NoProfile',
      '-Command',
      `
      Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class Motion {
      [DllImport("user32", EntryPoint="SystemParametersInfoW")] public static extern bool Set(uint a,uint b,IntPtr c,uint d);
      [DllImport("user32", EntryPoint="SystemParametersInfoW")] public static extern bool Get(uint a,uint b,out int c,uint d); }'
      if (!([Motion]::Set(0x1043,0,[IntPtr]::Zero,3))) {throw "Cannot disable animation"}
      $current=1
      if (!([Motion]::Get(0x1042,0,[ref]$current,0))) {throw "Cannot read animation setting"}
      Write-Output $current`,
    ]);
    assert.equal(result, '0', 'Windows client-area animation');
  }
  return true;
}

function seed(cli, rosterPeople = people) {
  for (const person of rosterPeople) {
    run(cli, [
      'familiars',
      'create',
      '--json',
      '--id',
      person.id,
      '--role',
      person.role,
      '--description',
      person.description,
      '--',
      person.name,
    ]);
  }
  const roster = JSON.parse(run(cli, ['familiars', '--json']));
  for (const person of rosterPeople) {
    const entry = roster.find((item) => item.id === person.id);
    assert.equal(entry.display_name, person.name);
    assert.equal(entry.role, person.role);
    assert.equal(entry.description, person.description);
    const dir = join(entry.workspace, 'avatars');
    const file = join(dir, `${entry.name}.png`);
    assert.ok(!existsSync(file), 'fixture avatar path must start empty');
    if (person.color) {
      mkdirSync(dir, { recursive: true });
      run(process.env.PORTRAIT_PYTHON, [imageTool, 'create', file, person.color]);
    }
  }
}

async function chooseChat(lane, row, person) {
  const { app } = lane;
  await showFamiliars(lane, row);
  const field = await app.one(undefined, 'Search familiars');
  await app.click(field);
  await app.key('a', [MOD]);
  await app.type(person.id);
  await app.click(await app.one('button', person.name));
  await lane.composer(person.name);
}

async function capture(lane, row, out, stage, person, node) {
  const file = join(out, `${stage}-${person.id}.png`);
  assert.ok(screenshot(file), 'native screenshot');
  const { x, y, w, h } = node.frame;
  const counts = JSON.parse(
    run(process.env.PORTRAIT_PYTHON, [
      imageTool,
      'sample',
      file,
      ...[x, y, w, h, lane.app.screen.w, lane.app.screen.h].map(String),
    ]),
  );
  row.note(`${stage} ${person.id}`, {
    file: `${stage}-${person.id}.png`,
    frame: node.frame,
    counts,
  });
  for (const [color, count] of Object.entries(counts)) {
    assert.ok(
      color === person.color ? count > 100 : count < 25,
      `${stage} ${person.id} ${color} pixels ${count}`,
    );
  }
}

const upgradePeople = people.slice(0, 2);
const archiveMarker = { coral: 'Coral archive receipt 4391', teal: 'Teal archive receipt 7826' };

async function verifyReply(lane, row, person, pass) {
  const marker = archiveMarker[person.color];
  await lane.app.one('heading', marker);
  for (const other of upgradePeople.filter((item) => item.id !== person.id)) {
    assert.equal(await lane.app.count('heading', archiveMarker[other.color]), 0);
  }
  row.note(`${pass} saved reply`, { id: person.id, marker });
}

async function journey(lane, row, out, person, pass, upgrade = false) {
  const { app } = lane;
  await chooseChat(lane, row, person);
  await lane.clearComposer(person.name);
  await app.click(await app.one('button', /^add context$/i));
  const lookup = await app.one(undefined, 'Search familiars and workspaces', { first: true });
  await app.click(lookup);
  if (person === people[0]) {
    await app.type(person.name);
    for (const sameName of people.slice(0, 2)) {
      await app.one(undefined, `${sameName.name} ${sameName.id}`, { first: true });
    }
    assert.ok(screenshot(join(out, `${pass}-same-name-picker.png`)));
    await app.key('a', [MOD]);
  }
  await app.type(person.id);
  const option = await app.one(undefined, `${person.name} ${person.id}`, { first: true });
  await app.move(center(option));
  await capture(lane, row, out, `${pass}-picker`, person, option);
  await app.key('down');
  await app.key('return');
  const expected = `@{${person.name}} (id: ${JSON.stringify(person.id)}) `;
  await until(
    'exact inserted identity',
    async () => (await lane.composerValue(person.name)) === expected,
    15000,
  );
  assert.equal(await app.focusedName(), `Message ${person.name}`);
  row.note(`${pass} keyboard selection`, { id: person.id, value: expected, focus: 'composer' });
  await lane.clearComposer(person.name);
  if (upgrade) await verifyReply(lane, row, person, pass);
  else if (pass === 'first') {
    const before = lane.requests();
    await lane.send(person.name, `[[links]] Identify ${person.id}`, 'link', 'Handoff check');
    assert.ok(lane.requests() > before, 'engine reached the fixture');
  }
  const triggers = await app.all('button', `Show ${person.name}'s familiar card`);
  assert.ok(triggers.length, 'a retained assistant reply must own the inspector action');
  await app.click(triggers.at(-1));
  const copy = await app.one('button', 'Copy identity');
  await app.click(copy);
  assert.equal(readClipboard(), person.id, 'inspector identity');
  const label = `${person.name} avatar${person.color ? '' : ' (initial)'}`;
  const image = await until(
    'inspector portrait',
    async () => {
      for (const panel of await app.all(undefined, 'Overview')) {
        const image = [...walk(panel)].find(
          (n) => n.name === label && n.frame?.w > 0 && n.frame?.h > 0,
        );
        if (image) return image;
      }
    },
    15000,
  );
  await app.move(center(image));
  const purpose = await until(
    'purpose panel with the expected role and description',
    async () => {
      for (const n of await app.all(undefined, 'Purpose')) {
        const text = [...walk(n)].map((x) => [x.name, x.value].join(' ')).join(' ');
        if (text.includes(person.role) && text.includes(person.description)) return n;
      }
    },
    15000,
  );
  row.note(`${pass} inspector`, {
    id: person.id,
    role: person.role,
    description: person.description,
    portrait: label,
    panel: purpose.frame,
  });
  await capture(lane, row, out, `${pass}-inspector`, person, image);
}

export async function portraitBaseline(lane, out) {
  const row = new Row('portrait-baseline', 'Save two distinct replies in published v0.1.5');
  return lane.attempt(row, async () => {
    seed(lane.cli, upgradePeople);
    await showFamiliars(lane, row);
    await lane.app.click(await lane.app.one('button', 'Refresh Coven'));
    for (const person of upgradePeople) {
      await chooseChat(lane, row, person);
      await lane.send(
        person.name,
        `[[${person.color}archive]] Save this receipt.`,
        'heading',
        archiveMarker[person.color],
      );
      await verifyReply(lane, row, person, 'before');
      await lane.app.click(
        (await lane.app.all('button', `Show ${person.name}'s familiar card`)).at(-1),
      );
      await lane.app.click(await lane.app.one('button', 'Copy identity'));
      assert.equal(readClipboard(), person.id);
      assert.ok(screenshot(join(out, `before-${person.id}.png`)));
    }
    assert.equal(lane.requests(), 2);
  });
}

export async function portraitRow(lane, out, relaunch, upgrade = false) {
  const row = new Row('761', 'Familiar identity in the installed picker and reply inspector');
  return lane.attempt(row, async () => {
    if (!upgrade) seed(lane.cli);
    await showFamiliars(lane, row);
    await lane.app.click(await lane.app.one('button', 'Refresh Coven'));
    for (const pass of ['first', 'relaunch']) {
      if (pass === 'relaunch') await relaunch();
      for (const person of upgrade ? upgradePeople : people)
        await journey(lane, row, out, person, pass, upgrade);
    }
    if (upgrade)
      assert.equal(
        lane.requests(),
        0,
        'The candidate must read the old replies without a new model request',
      );
  });
}
