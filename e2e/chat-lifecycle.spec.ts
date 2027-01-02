import { expect, type Page, test } from '@playwright/test';

import { contrastFailures, stylesSettled } from './contrast';
import { restPointerAfterLoad } from './fixtures/runtime';

/** Turns the archived view on or off in Settings, then closes Settings. */
async function showArchived(page: Page, on: boolean) {
  await page.getByRole('button', { name: 'Open settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Chats' }).click();
  await settings.getByRole('checkbox', { name: 'Show archived chats' }).setChecked(on);
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const session = {
      id: 'lifecycle-owned',
      title: 'Lifecycle conversation',
      harness: 'coven-code',
      familiarId: 'lifecycle-familiar',
      status: 'completed',
      updatedAt: '2026-09-14',
      projectRoot: '/fixture',
    };
    const callbacks = new Map<number, (data: unknown) => void>();
    let callbackId = 0;
    Object.defineProperty(window, '__TAURI_EVENT_PLUGIN_INTERNALS__', {
      value: { unregisterListener() {} },
    });
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {
        transformCallback(callback: (data: unknown) => void) {
          callbacks.set(++callbackId, callback);
          return callbackId;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
        },
        async invoke(command: string, args: { id?: string; lifecycle?: string } = {}) {
          const state = localStorage.getItem('fixture-lifecycle') ?? 'active';
          switch (command) {
            case 'plugin:event|listen':
              return 1;
            case 'plugin:event|unlisten':
            case 'companion_active_run':
            case 'plugin:window|set_title':
              return null;
            case 'setup_check':
              return {
                platform: { ok: true, os: 'macos' },
                coven: { ok: true, version: 'fixture' },
                engine: { ok: true },
                signIn: {
                  ok: true,
                  engine: 'signed-in',
                  claude: 'missing',
                  chatgpt: 'missing',
                  claudeInstaller: 'curl -fsSL https://claude.ai/install.sh | bash',
                },
                familiar: { ok: true, count: 1 },
              };
            case 'coven_runtime_status':
              return { available: true, version: 'fixture' };
            case 'coven_runtime_familiars':
              return [
                {
                  id: 'lifecycle-familiar',
                  name: 'Lifecycle familiar',
                  displayName: 'Lifecycle familiar',
                },
              ];
            case 'coven_runtime_sessions':
              return state === 'deleted' ? [] : [{ ...session, archived: state === 'archived' }];
            case 'coven_runtime_read':
              if (state === 'deleted') throw new Error('Deleted from Chat');
              if (state === 'archived' && sessionStorage.getItem('fixture-read-failure'))
                throw new Error('Archived history unavailable');
              return {
                session: { ...session, archived: state === 'archived' },
                events: [
                  {
                    type: 'assistant',
                    message: { content: [{ type: 'text', text: 'Retained local history.' }] },
                  },
                ],
              };
            case 'coven_runtime_chat_lifecycle':
              if (!args.lifecycle) throw new Error('Missing lifecycle');
              if (args.id !== session.id) throw new Error('Lifecycle targeted the wrong head');
              await (
                window as Window & { beforeLifecycle?: () => Promise<void> }
              ).beforeLifecycle?.();
              localStorage.setItem('fixture-lifecycle', args.lifecycle);
              return null;
            default:
              throw new Error(`Unexpected command: ${command}`);
          }
        },
      },
    });
  });
  restPointerAfterLoad(page);
  await page.goto('/');
});

test('restoring after a failed read brings back the saved transcript', async ({ page }) => {
  await expect(page.getByText('Retained local history.')).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('fixture-read-failure', 'true'));
  await page.getByRole('button', { name: 'Archive chat' }).click();
  await expect(page.getByText('Retained local history.')).toHaveCount(0);
  await showArchived(page, true);
  const reload = page.getByRole('button', { name: 'Reload chat' });
  await expect(reload).toBeVisible();
  await page.getByRole('button', { name: 'Restore chat' }).click();
  await expect(page.getByText('Retained local history.')).toBeVisible();
  await expect(reload).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /^Message Lifecycle familiar/ })).toBeEnabled();
});

test('archives and restores across reload through the archived view', async ({ page }) => {
  await expect(page.getByText('Retained local history.')).toBeVisible();
  const archived = page.getByRole('checkbox', { name: 'Show archived chats' });
  // The control lives in Settings, which starts closed.
  await expect(archived).not.toBeVisible();
  await expect(page.getByRole('button', { name: /^(Active|Archived)$/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Archive chat' }).click();
  await expect(page.getByRole('button', { name: 'Lifecycle familiar', exact: true })).toHaveCount(
    0,
  );
  await page.reload();
  await expect(
    page
      .getByRole('complementary', { name: 'Familiar inspector' })
      .getByRole('button', { name: 'Refresh local data' }),
  ).toBeEnabled();
  await expect(archived).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Lifecycle familiar', exact: true })).toHaveCount(
    0,
  );
  expect(await page.evaluate(() => localStorage.getItem('fixture-lifecycle'))).toBe('archived');

  // The archived view is the only route back to an archived chat.
  await showArchived(page, true);
  await page
    .getByRole('button', { name: 'Lifecycle familiar', exact: true })
    .locator('.coven-agent-face')
    .click();
  await expect(page.getByRole('textbox', { name: /^Message Lifecycle familiar/ })).toBeDisabled();
  await expect(page.getByText('Retained local history.')).toBeVisible();
  await page.getByRole('button', { name: 'Restore chat' }).click();
  await showArchived(page, false);
  await page
    .getByRole('button', { name: 'Lifecycle familiar', exact: true })
    .locator('.coven-agent-face')
    .click();
  await page.reload();
  await expect(page.getByRole('textbox', { name: /^Message Lifecycle familiar/ })).toBeEnabled();
  await expect(page.getByText('Retained local history.')).toBeVisible();
});

for (const restore of [false, true]) {
  const action = restore ? 'Restore chat' : 'Archive chat';
  test(`${action} keeps its keyboard target through a refused request`, async ({ page }) => {
    await expect(page.getByText('Retained local history.')).toBeVisible();
    if (restore) {
      await page.getByRole('button', { name: 'Archive chat' }).click();
      await showArchived(page, true);
      await page
        .getByRole('button', { name: 'Lifecycle familiar', exact: true })
        .locator('.coven-agent-face')
        .click();
    }

    let calls = 0;
    let refuse!: () => void;
    const first = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    await page.exposeFunction('beforeLifecycle', async () => {
      if (++calls === 1) {
        await first;
        throw Error('Library busy');
      }
    });
    const control = page.getByRole('button', { name: action, exact: true });
    await control.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => calls).toBe(1);
    await expect(control).toBeDisabled();
    await expect(control).toBeFocused();
    await page.keyboard.press('Enter');
    refuse();
    await expect(page.getByRole('alert').filter({ hasText: 'Library busy' })).toBeVisible();
    await expect(control).toBeEnabled();
    await expect(control).toBeFocused();
    expect(calls).toBe(1);
    await page.keyboard.press('Enter');
    await expect(control).toHaveCount(0);
    expect(calls).toBe(2);
    if (restore) {
      await expect(page.getByText('Retained local history.')).toBeVisible();
      await expect(
        page.getByRole('textbox', { name: /^Message Lifecycle familiar/ }),
      ).toBeEnabled();
    }
  });
}

test.describe('archive in the details drawer', () => {
  test.use({ viewport: { width: 480, height: 820 } });

  test('shows a refusal in the open drawer while the thread is inert', async ({ page }) => {
    await expect(page.getByText('Retained local history.')).toBeVisible();
    await page.getByRole('button', { name: 'Show inspector' }).click();
    await page.exposeFunction('beforeLifecycle', () => {
      throw Error('Library busy');
    });
    const drawer = page.getByRole('complementary', { name: 'Familiar inspector' });
    const archive = drawer.getByRole('button', { name: 'Archive chat' });
    await archive.press('Enter');
    await expect(archive).toBeEnabled();
    await expect(drawer.getByRole('alert')).toContainText('Library busy');
    await expect(archive).toBeFocused();
    await drawer.getByRole('button', { name: 'Close inspector' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText('Library busy');
    await expect(page.getByRole('alert')).toHaveCount(1);
  });
});

test('confirms app-local delete and never lists tombstones', async ({ page }) => {
  await expect(page.getByRole('textbox', { name: 'Message Lifecycle familiar' })).toBeEnabled();
  await expect(page.getByText('Retained local history.')).toBeVisible();
  const openDelete = async () => {
    await page.getByRole('button', { name: 'Delete chat' }).click();
  };
  await openDelete();
  const dialog = page.getByRole('dialog', { name: 'Delete chat from this app?' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/Coven keeps its own record of the session\./);
  await expect(dialog.getByRole('button', { name: 'Keep chat' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Delete from Chat' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete chat' })).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem('fixture-lifecycle'))).toBeNull();
  await openDelete();
  await dialog.getByRole('button', { name: 'Delete from Chat' }).click();
  await expect(page.getByText('Retained local history.')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('fixture-lifecycle'))).toBe('deleted');
  await page.reload();
  await expect(
    page
      .getByRole('complementary', { name: 'Familiar inspector' })
      .getByRole('button', { name: 'Refresh local data' }),
  ).toBeEnabled();
  await expect(page.getByText('Retained local history.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Lifecycle familiar', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete chat' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Archive chat' })).toHaveCount(0);
  const archived = page.getByRole('checkbox', { name: 'Show archived chats' });
  await expect(archived).not.toBeVisible();
  await showArchived(page, true);
  await expect(page.getByText('No archived familiars.')).toBeVisible();
});

for (const colorScheme of ['dark', 'light'] as const) {
  test(`keeps the details-panel actions, delete dialog, context picker and mentions at WCAG AA contrast (${colorScheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await expect(page.getByRole('textbox', { name: 'Message Lifecycle familiar' })).toBeEnabled();
    const found: string[] = [];
    await expect(page.getByRole('button', { name: 'Archive chat' })).toBeVisible();
    // The scheme change above eases every themed colour; read them once settled (#810).
    await stylesSettled(page);
    // Delete chat wears the danger colour; Archive chat keeps the plain text colour.
    const colours = await page.getByRole('button', { name: 'Delete chat' }).evaluate((button) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--color-danger)';
      button.parentElement?.append(probe);
      const danger = getComputedStyle(probe).color;
      probe.remove();
      const archive = [...document.querySelectorAll('button')].find(
        (node) => node.textContent?.trim() === 'Archive chat',
      );
      return {
        delete: getComputedStyle(button).color,
        danger,
        archive: archive ? getComputedStyle(archive).color : '',
      };
    });
    expect(colours.delete).toBe(colours.danger);
    expect(colours.archive).not.toBe(colours.danger);
    for (const failure of await contrastFailures(page)) found.push(`actions: ${failure}`);
    await page.getByRole('button', { name: 'Delete chat' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete chat from this app?' });
    await expect(dialog).toBeVisible();
    for (const failure of await contrastFailures(page, { minimum: 3 }))
      found.push(`dialog: ${failure}`);
    await dialog.getByRole('button', { name: 'Keep chat' }).click();
    await page.getByRole('button', { name: 'Add context', exact: true }).click();
    await expect(page.getByRole('listbox', { name: 'Known context' })).toBeVisible();
    for (const failure of await contrastFailures(page)) found.push(`context picker: ${failure}`);
    await page.keyboard.press('Escape');
    const composer = page.getByRole('textbox', { name: 'Message Lifecycle familiar' });
    await composer.fill('@');
    await expect(page.getByRole('listbox', { name: 'Context suggestions' })).toBeVisible();
    for (const failure of await contrastFailures(page))
      found.push(`mention suggestions: ${failure}`);
    await composer.fill('');
    expect(found).toEqual([]);
  });
}
