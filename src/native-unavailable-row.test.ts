import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const path = '../scripts/native-acceptance/unavailable-row.mjs';
const { alertOutline, chatDataDir, idOf, textOfAlert, withUnreadableChat, withoutUnreadableChat } =
  await import(path);
const rows = '../scripts/native-acceptance/rows.mjs';
const { refreshLocalData } = await import(rows);

test('the row stages an unreadable chat only for a familiar with no record', () => {
  const heads = { astra: 'one', sage: null };
  expect(withUnreadableChat(heads, 'wren', 'missing')).toEqual({ ...heads, wren: 'missing' });
  expect(() => withUnreadableChat(heads, 'astra', 'missing')).toThrow('already has');
  expect(heads).toEqual({ astra: 'one', sage: null });
});

test('cleanup removes only the staged entry and keeps what Chat changed since', () => {
  const later = { astra: 'two', wren: 'missing' };
  expect(withoutUnreadableChat(later, 'wren', 'missing')).toEqual({ astra: 'two' });
  const moved = { astra: 'two', wren: 'real' };
  expect(withoutUnreadableChat(moved, 'wren', 'missing')).toBe(moved);
});

test('the record lives in the app-local data folder Chat uses', () => {
  expect(chatDataDir('mac', {}, '/Users/r')).toBe(
    join('/Users/r', 'Library', 'Application Support', 'ai.opencoven.chat'),
  );
  expect(chatDataDir('windows', { LOCALAPPDATA: 'C:\\L' }, 'C:\\U')).toBe(
    join('C:\\L', 'ai.opencoven.chat'),
  );
  expect(chatDataDir('linux', {}, '/home/r')).toBe(
    join('/home/r', '.local', 'share', 'ai.opencoven.chat'),
  );
});

test('a familiar is found by the name the window shows, not its id-like name', () => {
  const listed = [
    { id: 'astra', name: 'astra', display_name: 'Astra' },
    { id: 'wren-2', name: 'wren', display_name: 'Wren' },
  ];
  expect(idOf(listed, 'Wren')).toBe('wren-2');
  expect(idOf(listed, 'wren')).toBeUndefined();
  expect(idOf([{ id: 'old', name: 'Old' }], 'Old')).toBe('old');
});

test("an alert's text is read from AT-SPI's container text as well as named children", () => {
  const linux = {
    role: 'alert',
    name: '',
    raw: {},
    children: [
      {
        role: 'text',
        name: '',
        raw: {
          text: "Coven couldn't load this chat. Refresh local data in the details panel to try again.",
        },
        children: [],
      },
      { role: 'button', name: 'Copy error', raw: {}, children: [] },
    ],
  };
  expect(textOfAlert(linux)).toContain("Coven couldn't load this chat");
  const mac = {
    raw: {},
    children: [
      { role: 'text', name: '', value: "Coven couldn't load this chat.", raw: {}, children: [] },
    ],
  };
  expect(textOfAlert(mac)).toContain("Coven couldn't load this chat");
});

test('an alert the row cannot read is recorded node by node', () => {
  const alert = {
    role: 'alert',
    name: '',
    raw: { role: 'notification' },
    children: [{ role: 'button', name: 'Copy error', raw: { role: 'push button' }, children: [] }],
  };
  expect(alertOutline(alert)).toEqual(['notification', 'push button "Copy error"']);
});

/** A window that answers role/name lookups from a fixed list of controls. */
type Control = {
  role: string;
  name: string;
  within?: [string, string];
  raw?: { classes?: string[] };
};

function fakeApp(controls: Control[]) {
  const clicked: string[] = [];
  const lookups: unknown[] = [];
  const matching = (role: string, name: string, options?: { within?: [string, string] }) =>
    controls.filter(
      (control) =>
        control.role === role &&
        control.name === name &&
        (!options?.within ||
          (control.within?.[0] === options.within[0] && control.within?.[1] === options.within[1])),
    );
  const app = {
    all: async (role: string, name: string, options?: { within?: [string, string] }) =>
      matching(role, name, options),
    count: async (role: string, name: string, options?: { within?: [string, string] }) =>
      matching(role, name, options).length,
    one: async (role: string, name: string, options?: { within?: [string, string] }) => {
      lookups.push([role, name, options]);
      const found = matching(role, name, options);
      if (found.length !== 1) throw new Error(`one ${role} "${name}" (found ${found.length})`);
      return found[0];
    },
    click: async (node: { name: string; within?: [string, string] }) => {
      clicked.push(node.within ? `${node.name} in ${node.within[1]}` : node.name);
      if (node.name === 'Show inspector') {
        controls.splice(controls.indexOf(node as never), 1);
        for (const name of ['Refresh local data', 'Close inspector'])
          controls.push({ role: 'button', name, within: ['complementary', 'Familiar inspector'] });
      }
    },
  };
  return { app, clicked, lookups };
}

test("refreshing presses the details panel's Refresh local data, not the one in Settings", async () => {
  const { app, clicked, lookups } = fakeApp([
    { role: 'button', name: 'Refresh local data', within: ['dialog', 'Settings'] },
    { role: 'button', name: 'Refresh local data', within: ['complementary', 'Familiar inspector'] },
  ]);
  await refreshLocalData(app);
  expect(clicked).toEqual(['Refresh local data in Familiar inspector']);
  expect(lookups).toContainEqual([
    'button',
    'Refresh local data',
    expect.objectContaining({ within: ['complementary', 'Familiar inspector'] }),
  ]);
});

test('refreshing opens a closed details panel for the press and closes it again', async () => {
  const { app, clicked } = fakeApp([{ role: 'button', name: 'Show inspector' }]);
  await refreshLocalData(app);
  expect(clicked).toEqual([
    'Show inspector',
    'Refresh local data in Familiar inspector',
    'Close inspector in Familiar inspector',
  ]);
});

test('refreshing presses the header Show inspector, not a hidden tab macOS still exposes', async () => {
  // After a compact window widens, macOS WebKit can keep the hidden tab in the
  // accessibility tree (v0.1.7), so two buttons share the name.
  const tab = {
    role: 'button',
    name: 'Show inspector',
    raw: { classes: ['coven-rail-tab', 'coven-rail-tab--right'] },
  };
  const header = { role: 'button', name: 'Show inspector', raw: { classes: ['fr-icon-btn'] } };
  const { app, clicked } = fakeApp([tab, header]);
  const click = app.click;
  const pressed: unknown[] = [];
  app.click = async (node) => {
    pressed.push(node);
    await click(node);
  };
  await refreshLocalData(app);
  expect(pressed[0]).toBe(header);
  expect(clicked[0]).toBe('Show inspector');
});

test('refreshing moves the details panel to Overview when another tab shows', async () => {
  const controls = [
    { role: 'button', name: 'Overview', within: ['complementary', 'Familiar inspector'] },
  ] as Control[];
  const { app, clicked } = fakeApp(controls);
  const click = app.click;
  app.click = async (node) => {
    await click(node);
    if (node.name === 'Overview')
      controls.push({
        role: 'button',
        name: 'Refresh local data',
        within: ['complementary', 'Familiar inspector'],
      });
  };
  await refreshLocalData(app);
  expect(clicked).toEqual([
    'Overview in Familiar inspector',
    'Refresh local data in Familiar inspector',
  ]);
});

test('no native row presses the removed header refresh', () => {
  for (const script of ['run', 'portraits', 'stop-recovery', 'unavailable-row']) {
    const source = readFileSync(
      join(process.cwd(), 'scripts', 'native-acceptance', `${script}.mjs`),
      'utf8',
    );
    expect(source, script).not.toContain('Refresh Coven');
    expect(source, script).toContain('refreshLocalData(');
  }
});
