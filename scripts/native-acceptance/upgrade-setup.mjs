import { familiarRow, until } from './driver.mjs';

export async function waitForUpgradeSetup(app, names, press, setupSteps, timeout) {
  // Update Coven starts the engine update itself. Older builds briefly
  // showed an engine button in between. Only a familiar row proves readiness.
  const pressed = new Set();
  await until(
    'familiar rail or setup completion',
    async () => {
      for (const label of ['Update Coven', 'Continue to Chat']) {
        if (pressed.has(label) || !(await app.all('button', label)).length) continue;
        pressed.add(label);
        setupSteps.push(label);
        console.log('Setup offered ' + label);
        await press('button', label);
        return false;
      }
      return (
        (await app.all('button', familiarRow(names[0]))).length ||
        (await app.all('button', familiarRow(names[1]))).length
      );
    },
    timeout,
  );
}
