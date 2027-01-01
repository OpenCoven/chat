import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('an old project read cannot replace the result of a reopened Access panel', async ({
  page,
}) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const access = dialog.getByRole('button', { name: 'Access', exact: true });
  const refresh = dialog.getByRole('button', { name: 'Refresh project access' });
  await access.click();
  await expect(refresh).toBeEnabled();
  const historyCalls = () =>
    page.evaluate(() =>
      window.__covenFixture.calls.filter(
        (call) => call === 'coven_runtime_sessions' || call === 'coven_runtime_read',
      ),
    );
  const before = await historyCalls();
  await page.evaluate(() => {
    type Host = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke;
    let reads = 0;
    host.invoke = async (command, args) => {
      const result = await invoke(command, args);
      if (command !== 'coven_runtime_familiars') return result;
      const first = ++reads === 1;
      if (first)
        await new Promise<void>((resolve) =>
          window.addEventListener('release-first-read', () => resolve(), { once: true }),
        );
      return (result as Record<string, unknown>[]).map((familiar) => ({
        ...familiar,
        projectAccess: [
          { name: first ? 'Old grant' : 'New grant', path: '/fixture/access', access: 'read' },
        ],
      }));
    };
  });
  await refresh.click();
  await expect(dialog.getByRole('button', { name: 'Refreshing project access…' })).toBeVisible();
  await dialog.getByRole('button', { name: 'General', exact: true }).click();
  await access.click();
  await refresh.click();
  await expect(dialog.getByText('New grant', { exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('release-first-read')));
  // Reopen after both reads so we verify the stored list, not a retained panel.
  await dialog.getByRole('button', { name: 'General', exact: true }).click();
  await access.click();
  await expect(dialog.getByText('New grant', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Old grant', { exact: true })).toHaveCount(0);
  expect(await historyCalls()).toEqual(before);
});
