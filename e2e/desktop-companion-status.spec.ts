import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('Devices recovers the companion status without changing the listener', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Devices' }).click();
  await expect(settings.getByText(/same local network or.*Tailscale/)).toBeVisible();
  await page.evaluate(() => {
    type Host = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke;
    let ready = false;
    host.invoke = async (command, args) => {
      if (command === 'companion_status') {
        if (!ready) throw new Error('Status read interrupted.');
        return { enabled: false, network: 'lan', tailscaleAvailable: true };
      }
      return invoke(command, args);
    };
    window.addEventListener(
      'click',
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('button')?.textContent === 'Check again'
        )
          ready = true;
      },
      { capture: true },
    );
  });
  const open = settings.getByRole('button', { name: 'iPhone companion' });
  await open.click();
  const panel = page.getByRole('dialog', { name: 'iPhone companion' });
  await expect(panel.getByRole('alert')).toContainText('Status read interrupted.');
  await expect(panel.getByRole('button', { name: 'Turn on companion' })).toHaveCount(0);
  await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('check-failed.png') });
  await panel.getByRole('button', { name: 'Check again' }).click();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(panel.getByText('Companion is off')).toBeVisible();
  await expect(panel.getByRole('radio', { name: 'Local network' })).toBeChecked();
  await expect(panel.getByRole('radio', { name: 'Tailscale' })).not.toBeChecked();
  await page.setViewportSize({ width: 1080, height: 740 });
  await page.screenshot({
    animations: 'disabled',
    path: testInfo.outputPath('check-recovered.png'),
  });
  await panel.getByRole('button', { name: 'Close companion' }).click();
  await expect(panel).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.press('Enter');
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(open).toBeFocused();
});

test('Check again keeps the keyboard in the companion dialog', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.evaluate(() => {
    type Host = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke;
    let reads = 0;
    host.invoke = async (command, args) => {
      if (command !== 'companion_status') return invoke(command, args);
      const read = ++reads;
      if (read > 1)
        await new Promise<void>((resolve) =>
          window.addEventListener('finish-check', () => resolve(), { once: true }),
        );
      if (read < 3) throw new Error('Status read interrupted.');
      return { enabled: false, network: 'lan' };
    };
  });
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Devices' }).click();
  await settings.getByRole('button', { name: 'iPhone companion' }).click();
  const panel = page.getByRole('dialog', { name: 'iPhone companion' });
  const again = panel.getByRole('button', { name: 'Check again' });
  const finish = () => page.evaluate(() => window.dispatchEvent(new Event('finish-check')));
  await again.press('Enter');
  await expect(panel.getByText('Checking companion…')).toBeVisible();
  await expect(again).toBeFocused();
  await finish();
  await expect(panel.getByText('Companion unavailable')).toBeVisible();
  await expect(again).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel.getByText('Checking companion…')).toBeVisible();
  await finish();
  await expect(panel.getByText('Companion is off')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Close companion' })).toBeFocused();
});
