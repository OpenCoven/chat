import { expect, it, vi } from 'vitest';

vi.mock('../scripts/native-acceptance/driver.mjs', async (original) => ({
  ...(await original<object>()),
  PLATFORM: 'windows',
  sleep: async () => {},
}));
const modelPath = '../scripts/native-acceptance/model-row.mjs';
const { modelRow, PRESET, PRESET_MODEL } = await import(modelPath);

function laneFor({ miss = false, stuck = false, sendFails = false, resetFails = false } = {}) {
  const actions: string[] = [];
  const models: string[] = [];
  let value = 'Engine default';
  let open = false;
  let clear = false;
  let pending = '';
  const app = {
    all: async (_role: string, name: string) => (name ? [{ name }] : []),
    one: async (_role: string, name: string) => ({ name }),
    gone: async () => {},
    chooseFamiliar: async () => {},
    snapshot: async () => ({ role: 'combobox', name: 'Model', value, children: [] }),
    click: async (node: { role?: string }) => {
      if (node.role === 'combobox') {
        open = true;
        clear = false;
        actions.push('open');
      }
    },
    move: async () => {
      clear = true;
      actions.push('park');
    },
    type: async (name: string) => {
      if (name === 'Engine default' && resetFails) throw new Error('reset unavailable');
      pending = miss && name === PRESET ? 'Custom model' : name;
      actions.push('type');
    },
    key: async (key: string) => {
      if (key === 'return') {
        value = pending;
        open = false;
      } else if (key === 'down' || key === 'up') {
        actions.push(clear ? 'clear arrow' : 'covered arrow');
        pending = clear && !stuck ? PRESET : 'Custom model';
      }
    },
  };
  const lane = {
    app,
    reset: async () => {
      open = false;
    },
    shot: (name: string) => actions.push(open ? 'open screenshot' : name),
    clearComposer: async () => {},
    send: async () => {
      actions.push('send');
      if (sendFails) throw new Error('send failed');
      models.push(PRESET_MODEL);
    },
    attempt: async (row: { error?: string }, work: () => Promise<void>) => {
      try {
        await work();
      } catch (error) {
        row.error = String(error);
      }
      return row;
    },
  };
  return { run: () => modelRow(lane, 'Astra', () => models), actions, value: () => value };
}

it('records the Windows typed result and clears the pointer on each open', async () => {
  const lane = laneFor({ miss: true });
  const result = await lane.run();
  expect(lane.actions).toContain('open screenshot');
  expect(lane.actions).toContain('clear arrow');
  expect(lane.actions).not.toContain('covered arrow');
  expect(result.observations).toContainEqual(expect.objectContaining({ value: 'Custom model' }));
  expect(lane.value()).toBe('Engine default');
});

it('keeps a wrong model failure and never sends with that selection', async () => {
  const lane = laneFor({ miss: true, stuck: true });
  const result = await lane.run();
  expect(result.status).toBe('failed');
  expect(lane.actions).not.toContain('send');
  expect(lane.value()).toBe('Engine default');
});

it('restores the engine default even after a send exception', async () => {
  const lane = laneFor({ sendFails: true });
  expect((await lane.run()).error).toContain('send failed');
  expect(lane.value()).toBe('Engine default');
});

it('retains the original failure when cleanup also fails', async () => {
  const lane = laneFor({ sendFails: true, resetFails: true });
  const result = await lane.run();
  expect(result.error).toContain('send failed');
  expect(JSON.stringify(result.observations)).toContain('reset unavailable');
});

it('checks the provider model on the normal route and restores the default', async () => {
  const lane = laneFor();
  expect((await lane.run()).status).toBe('observed');
  expect(lane.actions).toContain('send');
  expect(lane.value()).toBe('Engine default');
});

/** An ordered list whose highlight stays on the row under the opening click. */
function stickyLane({ sendFails = false, settingsFails = false } = {}) {
  const options = [
    'Engine default',
    'Claude Opus 5.5',
    PRESET,
    'Orchestrator (Neon)',
    'Orchestrator (Carbon)',
    'Custom model',
  ];
  const shots: string[] = [];
  let value = options[0];
  let at = 0;
  let alert = false;
  let opened = 0;
  const app = {
    all: async (_role: string, name: string) => (name ? [{ name }] : []),
    one: async (_role: string, name: string) => {
      if (name === 'Open settings' && ++opened > 1 && settingsFails) throw new Error('no Settings');
      return { name };
    },
    gone: async () => {},
    chooseFamiliar: async () => {},
    snapshot: async () => ({
      role: 'window',
      name: '',
      children: [
        { role: 'combobox', name: 'Model', value, children: [] },
        ...(alert ? [{ role: 'alert', name: 'The run failed', children: [] }] : []),
      ],
    }),
    click: async (node: { role?: string }) => {
      if (node.role === 'combobox') at = options.indexOf('Orchestrator (Carbon)');
    },
    move: async () => {},
    type: async (name: string) => {
      if (name !== PRESET || sendFails || settingsFails) at = options.indexOf(name);
    },
    key: async (key: string) => {
      if (key === 'home') at = 0;
      if (key === 'down') at = Math.min(at + 1, options.length - 1);
      if (key === 'up') at = Math.max(at - 1, 0);
      if (key === 'return') value = options[at];
    },
  };
  const models: string[] = [];
  const lane = {
    app,
    reset: async () => {
      alert = false;
    },
    shot: (name: string) => shots.push(name),
    clearComposer: async () => {},
    send: async () => {
      if (sendFails) {
        alert = true;
        throw new Error('send failed');
      }
      models.push(PRESET_MODEL);
    },
    attempt: async (row: { error?: string }, work: () => Promise<void>) => {
      await work().catch((error) => {
        row.error = String(error);
      });
      return row;
    },
  };
  return { run: () => modelRow(lane, 'Astra', () => models), shots };
}

it('walks to the preset when the highlight stays under the opening click', async () => {
  expect((await stickyLane().run()).status).toBe('observed');
});

it('keeps the picture and tree of a failed send from before the restore', async () => {
  const lane = stickyLane({ sendFails: true });
  const result = await lane.run();
  expect(lane.shots.indexOf('model-failure-before-restore')).toBeLessThan(
    lane.shots.indexOf('model-reset-open'),
  );
  expect(JSON.stringify(result.observations)).toContain('The run failed');
});

it('keeps a picture when the restore itself fails', async () => {
  const lane = stickyLane({ settingsFails: true });
  expect((await lane.run()).status).toBe('failed');
  expect(lane.shots).toContain('model-restore-failure');
});
