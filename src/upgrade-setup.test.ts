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
