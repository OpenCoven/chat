import { expect, it, vi } from 'vitest';

const setupPath = '../scripts/native-acceptance/upgrade-setup.mjs';

it('waits through a transient engine offer after Update Coven without clicking it', async () => {
  const { waitForUpgradeSetup } = await import(setupPath);
  const pressed: string[] = [];
  let ready = false;
  const app = {
    async all(_role: string, name: string | RegExp) {
      if (name === 'Update Coven') return ['update'];
      if (name === 'Update the engine') return ['transient'];
      if (name instanceof RegExp && name.test('Birch')) {
        if (ready) return ['rail'];
        ready = true;
      }
      return [];
    },
  };
  const press = vi.fn(async (_role: string, name: string) => {
    if (name === 'Update the engine') throw Error('engine button disappeared');
  });
  await waitForUpgradeSetup(app, ['Birch', 'Ash'], press, pressed, 3000);
  expect(pressed).toEqual(['Update Coven']);
  expect(press).toHaveBeenCalledTimes(1);
});

it('times out if setup waits for someone to update the engine', async () => {
  const { waitForUpgradeSetup } = await import(setupPath);
  const app = {
    async all(_role: string, name: string) {
      return name === 'Update the engine' ? ['stalled'] : [];
    },
  };
  const press = vi.fn();
  await expect(waitForUpgradeSetup(app, ['Birch', 'Ash'], press, [], 1)).rejects.toThrow(
    'Timed out waiting for familiar rail or setup completion',
  );
  expect(press).not.toHaveBeenCalled();
});

it('waits through a focus gap until a different window is the chooser', async () => {
  const { waitForFileChooser } = await import(setupPath);
  const xdo = vi
    .fn()
    .mockImplementationOnce(() => {
      throw Object.assign(new Error('no active window'), { status: 1 });
    })
    .mockReturnValueOnce('41')
    .mockReturnValueOnce('42')
    .mockReturnValueOnce('Open File');
  await expect(waitForFileChooser(xdo, '41')).resolves.toBe('42');
  expect(xdo.mock.calls).toEqual([
    ['getactivewindow'],
    ['getactivewindow'],
    ['getactivewindow'],
    ['getwindowname', '42'],
  ]);
});

it('still fails when the chooser never takes focus', async () => {
  const { waitForFileChooser } = await import(setupPath);
  vi.useFakeTimers();
  try {
    const waiting = waitForFileChooser(() => {
      throw Object.assign(new Error('focus gap'), { status: 1 });
    }, '41');
    const failure = expect(waiting).rejects.toThrow(
      'Timed out waiting for active GTK file chooser',
    );
    await vi.advanceTimersByTimeAsync(20_250);
    await failure;
  } finally {
    vi.useRealTimers();
  }
});

it('propagates tool and window title errors immediately', async () => {
  const { waitForFileChooser } = await import(setupPath);
  const missing = Object.assign(new Error('missing xdotool'), { code: 'ENOENT' });
  await expect(
    waitForFileChooser(() => {
      throw missing;
    }, '41'),
  ).rejects.toBe(missing);
  const title = Object.assign(new Error('title unavailable'), { status: 1 });
  await expect(
    waitForFileChooser((cmd: string) => {
      if (cmd === 'getactivewindow') return '42';
      throw title;
    }, '41'),
  ).rejects.toBe(title);
});
