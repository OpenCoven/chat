import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, settingsClosed, watchConsole } from './journey';

/** Opens Settings › General and returns the Group tool calls switch. */
async function groupToolCalls(page: Page) {
  await page.getByRole('button', { name: 'Open settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'General', exact: true }).click();
  return settings.getByRole('checkbox', { name: 'Group tool calls' });
}

async function closeSettings(page: Page) {
  await page.keyboard.press('Escape');
  await settingsClosed(page);
}

// Journey: close Chat with work half done and open it again. The fixture keeps
// the host's state across the reload, as the host keeps its files across a
// restart; the window starts from nothing but what it saved itself.
// README: "Drafts" (only the selected familiar and Settings choices are
// remembered across restarts; drafts are kept in memory only) and
// "Persistent familiar chats" (archive state survives app restarts).
test('restart: the familiar and settings come back, drafts and a cut-off run do not', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page, { population: 3 });
  const row = (name: string) => page.locator('.coven-agent-row', { hasText: name });
  const composer = (name: string) => page.getByRole('textbox', { name: `Message ${name}` });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });
  const kept = 'Keep this chat for later';
  const draft = 'Half-written thought about the release';
  const cutOff = 'Start the long migration';

  await test.step('Archive one familiar’s chat', async () => {
    await page.goto('/');
    await row('Familiar 2').locator('.coven-agent-face').click();
    await composer('Familiar 2').fill(kept);
    await send.click();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
    await page.getByRole('button', { name: 'Archive chat', exact: true }).click();
    await expect(row('Familiar 2')).toHaveCount(0);
  });

  await test.step('A draft survives switching familiars', async () => {
    await row('Familiar 1').locator('.coven-agent-face').click();
    await composer('Familiar 1').fill(draft);
    await row('Local familiar').locator('.coven-agent-face').click();
    await expect(composer('Local familiar')).toHaveValue('');
    await row('Familiar 1').locator('.coven-agent-face').click();
    await expect(composer('Familiar 1')).toHaveValue(draft);
  });

  // Group tool calls, as it was left before the restart.
  let grouped = false;
  await test.step('Change a setting', async () => {
    const group = await groupToolCalls(page);
    grouped = !(await group.isChecked());
    await group.setChecked(grouped);
    await closeSettings(page);
  });

  await test.step('Leave a run going in another familiar, with Familiar 1 selected', async () => {
    await row('Local familiar').locator('.coven-agent-face').click();
    await composer('Local familiar').fill(cutOff);
    await send.click();
    await expect(stop).toBeVisible();
    await row('Familiar 1').locator('.coven-agent-face').click();
    await expect(composer('Familiar 1')).toHaveValue(draft);
    await expect(row('Local familiar')).toContainText('Responding…');
  });

  await test.step('After a restart the same familiar is selected', async () => {
    await page.reload();
    await expect(composer('Familiar 1')).toBeEnabled();
  });

  await test.step('The draft is gone: drafts are kept in memory only', async () => {
    await expect(composer('Familiar 1')).toHaveValue('');
  });

  await test.step('The setting is as it was left', async () => {
    await expect(await groupToolCalls(page)).toBeChecked({ checked: grouped });
    await closeSettings(page);
  });

  await test.step('The archived chat is still archived', async () => {
    await expect(row('Familiar 2')).toHaveCount(0);
  });

  await test.step('The run that was going is not shown as still running', async () => {
    await expect(row('Local familiar')).not.toContainText('Responding…');
    await row('Local familiar').locator('.coven-agent-face').click();
    await expect(composer('Local familiar')).toBeEnabled();
    await expect(stop).toHaveCount(0);
    // What was sent is still in the chat, as the host saved it.
    await expect(page.getByText(cutOff, { exact: true })).toBeVisible();
  });

  await endJourney(page, problems, [kept, draft, cutOff]);
});
