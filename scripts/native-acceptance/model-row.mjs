// Settings › Model › Every message: the Model dropdown offers the chat's engine
// presets, and the preset a person picks is the model the engine asks for.
// The model stand-in records each request's model, so the check reads what
// reached the provider, not only what the window shows.

import { outline, PLATFORM, sleep, until, walk } from './driver.mjs';
import { Row, showFamiliars } from './rows.mjs';

export const PRESET = 'Claude Sonnet 5.5';
/** The ID Anthropic's API must receive for that preset, exactly as written. */
export const PRESET_MODEL = 'claude-sonnet-5-5';
const POPUP_ROLES = new Set(['AXPopUpButton', 'combo box', 'ComboBox', 'combobox']);

/** The dropdown itself, not the Settings section that shares its name. */
export function modelDropdown(nodes) {
  return nodes.find(
    (node) =>
      node.name === 'Model' &&
      (node.role === 'combobox' ||
        POPUP_ROLES.has(node.raw?.role) ||
        POPUP_ROLES.has(node.roleDescription)),
  );
}

/**
 * The option a closed dropdown shows. macOS (AXValue) and Windows (the Value
 * pattern) report it as the value; AT-SPI keeps it in the combo box's text, or
 * marks the chosen option selected.
 */
export function shownChoice(node) {
  if (!node) return '';
  if (node.value !== undefined && node.value !== null && String(node.value) !== '')
    return String(node.value);
  if (node.raw?.text) return String(node.raw.text).trim();
  const picked = [...walk(node)].find((child) => child !== node && child.selected && child.name);
  return picked?.name ?? '';
}

/** The models the engine requested since `before` requests had been made. */
export function requestedSince(models, before) {
  return models.slice(before).filter(Boolean);
}

async function openSettingsAt(app, section) {
  await app.click(await app.one('button', 'Open settings'));
  await app.one('dialog', 'Settings');
  const buttons = await app.all('button', section, { within: ['dialog', 'Settings'] });
  await app.click(
    buttons[0] ?? (await app.one('tab', section, { within: ['dialog', 'Settings'] })),
  );
  await sleep(400);
}

async function closeSettings(app) {
  await app.click(await app.one('button', 'Close settings'));
  await app.gone('dialog', 'Settings', { timeout: 3_000 }).catch(async () => {
    await app.key('escape');
    await app.gone('dialog', 'Settings');
  });
}

async function dropdown(app) {
  return until(
    'the Model dropdown',
    async () => modelDropdown([...walk(await app.snapshot())]) ?? null,
    10_000,
    500,
  );
}

const shown = async (app) => shownChoice(await dropdown(app));

async function openDropdown(app, delay) {
  await app.click(await dropdown(app));
  // On Windows the menu can open upwards under the pointer. A hover there
  // would replace the keyboard highlight on each step of the fallback.
  if (PLATFORM === 'windows') await app.move([1, 1]);
  await sleep(delay);
}

/**
 * Picks `label` from the keyboard, as a person can on every platform: open the
 * dropdown, type the option's name, press Return. A list that takes no typing
 * (GTK's) is walked one option at a time instead, reading the choice back.
 */
async function choose(lane, row, label) {
  const { app } = lane;
  await openDropdown(app, 500);
  if (PLATFORM === 'windows') lane.shot(label === PRESET ? 'model-open' : 'model-reset-open');
  await app.type(label);
  await app.key('return');
  await sleep(500);
  const typed = await shown(app);
  row.note(`selection after typing "${label}"`, typed);
  if (typed.includes(label)) {
    row.note(`chose "${label}"`, 'typed its name into the open dropdown');
    return typed;
  }
  const passed = [];
  for (const direction of ['down', 'up']) {
    // A list that opens with nothing highlighted spends one press on the
    // current option, so only two presses that change nothing end the walk.
    let stuck = 0;
    for (let step = 0; step < 12 && stuck < 2; step += 1) {
      const before = await shown(app);
      await openDropdown(app, 400);
      // Windows can highlight the row under the click before the pointer
      // leaves, and keeps it. Count from the first option instead.
      if (PLATFORM === 'windows') {
        await app.key('home');
        for (let from = 0; from < step; from += 1) await app.key('down');
      }
      await app.key(direction);
      await app.key('return');
      await sleep(400);
      const now = await shown(app);
      passed.push(now);
      if (now.includes(label)) {
        row.note(`chose "${label}"`, `pressed ${direction} through ${JSON.stringify(passed)}`);
        return now;
      }
      stuck = now === before ? stuck + 1 : 0;
    }
  }
  row.note(`could not choose "${label}"`, passed);
  return shown(app);
}

/** What the window showed when a step failed, before anything is put back. */
async function evidence(lane, row, name) {
  lane.shot(name);
  const root = await lane.app.snapshot().catch(() => null);
  row.note(`${name} tree`, outline(root).slice(0, 160));
}

export async function modelRow(lane, familiar, models) {
  const row = new Row(
    'v012-model',
    'Settings › Model: a preset from the dropdown is the model the engine uses',
  );
  const { app } = lane;
  return lane.attempt(row, async () => {
    await showFamiliars(lane, row);
    await app.chooseFamiliar(familiar);
    await openSettingsAt(app, 'Model');
    row.note('Model dropdown before', await shown(app));
    let interrupted = true;
    try {
      const picked = await choose(lane, row, PRESET);
      const correct = row.check(`the dropdown shows "${PRESET}"`, picked.includes(PRESET), picked);
      lane.shot('model-preset');
      await closeSettings(app);
      if (correct) {
        const before = models().length;
        await lane.clearComposer(familiar);
        await lane.send(familiar, '[[table]] Show me the table.', 'button', 'Expand table');
        const requested = requestedSince(models(), before);
        row.check(
          `the engine asked the provider for ${PRESET_MODEL}`,
          requested.includes(PRESET_MODEL),
          requested,
        );
      }
      interrupted = false;
    } catch (error) {
      await evidence(lane, row, 'model-failure-before-restore');
      throw error;
    } finally {
      // An exception may leave a popup or the Settings dialog open. Restore
      // a known starting point before reopening Settings for the next row.
      try {
        if (interrupted) await lane.reset();
        await openSettingsAt(app, 'Model');
        const reset = await choose(lane, row, 'Engine default');
        row.check(
          'the dropdown is back on "Engine default"',
          reset.includes('Engine default'),
          reset,
        );
        await closeSettings(app);
      } catch (error) {
        row.check('restore Engine default', false, String(error));
        await evidence(lane, row, 'model-restore-failure');
        await lane.reset().catch((failure) => row.note('cleanup failed', String(failure)));
      }
    }
  });
}
