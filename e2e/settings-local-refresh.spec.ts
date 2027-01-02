import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('About keeps the keyboard retry through local refresh failure and recovery', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const about = dialog.getByRole('button', { name: 'About', exact: true });
  await about.click();
  const refresh = dialog.getByRole('button', { name: 'Refresh local data' });
  const healthy = dialog.getByText(/Coven fixture/);
  await expect(healthy).toBeVisible();
  await page.evaluate(() => {
    type Host = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke;
    let reads = 0;
    host.invoke = async (command, args) => {
      if (command === 'coven_runtime_status') {
        const read = ++reads;
        window.__covenFixture.calls.push('manual-refresh');
        await new Promise<void>((resolve) => {
          window.addEventListener('finish-refresh', () => resolve(), { once: true });
        });
        if (read === 1) throw new Error('Status unavailable');
      }
      return invoke(command, args);
    };
  });
  const finish = () => page.evaluate(() => window.dispatchEvent(new Event('finish-refresh')));
  await refresh.press('Enter');
  await expect(refresh).toHaveAttribute('aria-busy', 'true');
  await expect(refresh).toBeFocused();
  await expect(refresh).toBeDisabled();
  await expect(healthy).toHaveCount(0);
  await expect(dialog.getByText('Not connected', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Enter');
  await finish();
  await expect(refresh).toBeEnabled();
  await expect(refresh).toBeFocused();
  await expect(dialog.getByText(/Coven could not be loaded/)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(refresh).toHaveAttribute('aria-busy', 'true');
  await about.focus();
  await finish();
  await expect(healthy).toBeVisible();
  await expect(about).toBeFocused();
  await expect(dialog.getByText(/Coven could not be loaded/)).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      window.__covenFixture.calls.filter((call) => call === 'manual-refresh'),
    ),
  ).toHaveLength(2);
});

test('Access identifies an older grant list until local data recovers', async ({ page }) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const about = dialog.getByRole('button', { name: 'About', exact: true });
  const access = dialog.getByRole('button', { name: 'Access', exact: true });
  const refresh = dialog.getByRole('button', { name: 'Refresh local data' });
  const projectRefresh = dialog.getByRole('button', { name: 'Refresh project access' });
  await page.evaluate(() => {
    type Host = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke;
    let first = true;
    host.invoke = async (command, args) => {
      if (command === 'coven_runtime_status' && first) {
        first = false;
        throw new Error('Workspace unavailable');
      }
      const result = await invoke(command, args);
      if (command !== 'coven_runtime_familiars') return result;
      return (result as Record<string, unknown>[]).map((familiar) => ({
        ...familiar,
        projectAccess: first ? [{ name: 'Old grant', path: '/fixture/old', access: 'write' }] : [],
      }));
    };
  });
  const grant = dialog.getByText('Old grant');
  const warning = dialog.getByText(/Local data may be out of date/);
  await access.click();
  await projectRefresh.click();
  await expect(grant).toBeVisible();
  await expect(warning).toHaveCount(0);
  await about.click();
  await refresh.click();
  await expect(dialog.getByText(/Coven could not be loaded/)).toBeVisible();
  await access.click();
  await expect(grant).toBeVisible();
  await expect(warning).toBeVisible();
  await expect(projectRefresh).toBeEnabled();
  await about.click();
  await refresh.click();
  await expect(dialog.getByText('Connected', { exact: true })).toBeVisible();
  await access.click();
  await expect(grant).toHaveCount(0);
  await expect(warning).toHaveCount(0);
  await expect(dialog.getByText('No projects yet')).toBeVisible();
});

test('a phone run after a failed refresh is not shown as a local data check', async ({ page }) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'About', exact: true }).click();
  await page.evaluate(() => {
    type Host = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke;
    host.invoke = async (command, args) => {
      if (command === 'coven_runtime_status') throw new Error('Status unavailable');
      return invoke(command, args);
    };
  });
  await dialog.getByRole('button', { name: 'Refresh local data' }).click();
  await expect(dialog.getByText(/Coven could not be loaded/)).toBeVisible();
  await page.evaluate(() =>
    window.__covenFixture.pushPhone?.({
      runId: 'phone',
      familiarId: 'fixture-familiar',
      status: 'running',
    }),
  );
  await expect(dialog.getByText(/Refresh is unavailable during replies/)).toBeVisible();
  await expect(dialog.getByText('Not connected', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Checking Coven…')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Access', exact: true }).click();
  await expect(dialog.getByText(/Local data may be out of date/)).toBeVisible();
});
