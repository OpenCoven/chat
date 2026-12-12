import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, sends, settingsClosed, watchConsole } from './journey';

/** Turns the archived view on or off in Settings › Chats, then closes Settings. */
async function showArchived(page: Page, on: boolean) {
  await page.getByRole('button', { name: 'Open settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Chats', exact: true }).click();
  await settings.getByRole('checkbox', { name: 'Show archived chats' }).setChecked(on);
  await page.keyboard.press('Escape');
  await settingsClosed(page);
}

/** The archive, restore and delete requests the window sent since it loaded. */
async function lifecycleRequests(page: Page) {
  return (await page.evaluate(() => window.__covenFixture.requests ?? []))
    .filter((request) => request.command === 'coven_runtime_chat_lifecycle')
    .map((request) => request.args);
}

/** Archive chat and Delete chat sit at the bottom of the details panel's Overview. */
async function chatAction(page: Page, name: 'Archive chat' | 'Delete chat') {
  await page.getByRole('button', { name, exact: true }).click();
}

// Journey 6: tidy up after some work. Archive a chat, find it again, restore
// it, then delete another for good: it never comes back, and the familiar's
// next message starts a new chat.
// README: "Persistent familiar chats".
test('tidying up: archive, restore, and delete a chat across reloads', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page, { population: 2 });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });
  const local = page.locator('.coven-agent-row', { hasText: 'Local familiar' });
  const other = page.locator('.coven-agent-row', { hasText: 'Familiar 1' });
  const localComposer = page.getByRole('textbox', { name: /^Message Local familiar/ });
  const otherComposer = page.getByRole('textbox', { name: 'Message Familiar 1' });

  await test.step('Two familiars each have a chat', async () => {
    await page.goto('/');
    await expect(localComposer).toBeEnabled();
    await localComposer.fill('Keep this plan');
    await send.click();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
    await other.locator('.coven-agent-face').click();
    await otherComposer.fill('Scratch work to delete');
    await send.click();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
  });

  await test.step('Chat actions wait while a run is going', async () => {
    const actions = ['Archive chat', 'Delete chat'].map((name) =>
      page.getByRole('button', { name, exact: true }),
    );
    await otherComposer.fill('One more thing');
    await send.click();
    await expect(stop).toBeVisible();
    for (const action of actions) await expect(action).toBeDisabled();
    await stop.click();
    await expect(stop).toHaveCount(0);
    for (const action of actions) await expect(action).toBeEnabled();
  });

  await test.step('Archive keeps the history and takes the familiar off the list', async () => {
    await local.locator('.coven-agent-face').click();
    await expect(page.getByText('Keep this plan', { exact: true })).toBeVisible();
    await chatAction(page, 'Archive chat');
    await expect(local).toHaveCount(0);
    expect(await lifecycleRequests(page)).toEqual([
      { id: 'head-fixture-familiar', lifecycle: 'archived' },
    ]);
    await page.reload();
    await expect(other).toBeVisible();
    await expect(local).toHaveCount(0);
  });

  await test.step('The archived view is the way back, and Restore chat lets you send', async () => {
    await showArchived(page, true);
    await expect(other).toHaveCount(0);
    await local.locator('.coven-agent-face').click();
    await expect(page.getByText('Keep this plan', { exact: true })).toBeVisible();
    await expect(localComposer).toBeDisabled();
    await page.getByRole('button', { name: 'Restore chat' }).click();
    await expect(page.getByRole('button', { name: 'Restore chat' })).toHaveCount(0);
    expect(await lifecycleRequests(page)).toEqual([
      { id: 'head-fixture-familiar', lifecycle: 'active' },
    ]);
    await showArchived(page, false);
    await expect(local).toBeVisible();
    await page.reload();
    await local.locator('.coven-agent-face').click();
    await expect(localComposer).toBeEnabled();
    await expect(page.getByText('Keep this plan', { exact: true })).toBeVisible();
    await localComposer.fill('Back to the plan');
    await send.click();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
    expect((await sends(page)).at(-1)).toMatchObject({
      familiarId: 'fixture-familiar',
      sessionId: 'head-fixture-familiar',
    });
  });

  await test.step('Delete asks first; Keep chat changes nothing', async () => {
    await other.locator('.coven-agent-face').click();
    await expect(page.getByText('Scratch work to delete', { exact: true })).toBeVisible();
    await chatAction(page, 'Delete chat');
    const dialog = page.getByRole('dialog', { name: 'Delete chat from this app?' });
    await expect(dialog).toContainText(/Coven keeps its own record of the session\./);
    await expect(dialog.getByRole('button', { name: 'Keep chat' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Keep chat' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Delete chat', exact: true })).toBeFocused();
    await expect(page.getByText('Scratch work to delete', { exact: true })).toBeVisible();
  });

  await test.step('Delete from Chat removes it, for good', async () => {
    await chatAction(page, 'Delete chat');
    await page
      .getByRole('dialog', { name: 'Delete chat from this app?' })
      .getByRole('button', { name: 'Delete from Chat' })
      .click();
    await expect(page.getByText('Scratch work to delete', { exact: true })).toHaveCount(0);
    expect(await lifecycleRequests(page)).toEqual([
      { id: 'head-fixture-familiar-1', lifecycle: 'deleted' },
    ]);
    await page.reload();
    await other.locator('.coven-agent-face').click();
    await expect(otherComposer).toBeEnabled();
    await expect(page.getByText('Scratch work to delete', { exact: true })).toHaveCount(0);
    // No chat yet, so nothing to archive or delete.
    await expect(page.getByRole('button', { name: 'Delete chat', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Archive chat', exact: true })).toHaveCount(0);
    await showArchived(page, true);
    await expect(other).toHaveCount(0);
    await showArchived(page, false);
  });

  await test.step('The familiar’s next message starts a new chat', async () => {
    await other.locator('.coven-agent-face').click();
    await otherComposer.fill('A fresh start');
    await send.click();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
    const fresh = (await sends(page)).at(-1);
    expect(fresh).toMatchObject({ familiarId: 'fixture-familiar-1', prompt: 'A fresh start' });
    expect(fresh).not.toHaveProperty('sessionId');
    await expect(page.getByText('Scratch work to delete', { exact: true })).toHaveCount(0);
    await local.locator('.coven-agent-face').click();
    await expect(page.getByText('Back to the plan', { exact: true })).toBeVisible();
  });

  await endJourney(page, problems, [
    'Keep this plan',
    'Back to the plan',
    'Scratch work to delete',
    'One more thing',
    'A fresh start',
  ]);
});
