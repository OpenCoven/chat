import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, sends, watchConsole } from './journey';

// Journey 2: a day with two familiars. Each keeps its own chat and its own
// unsent draft; a reply that lands while you are elsewhere is marked until you
// look; a reload resumes both chats but keeps no draft.
// README: "Persistent familiar chats", "Drafts", "While a run is going", "The window".
test('several familiars: separate chats, separate drafts, and a reply waiting elsewhere', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page, { population: 2 });
  const reply = 'Streamed through the Coven boundary.';
  // The familiar list's rows are buttons named after the familiar, plus any marker.
  const local = page.locator('.coven-agent-row', { hasText: 'Local familiar' });
  const other = page.locator('.coven-agent-row', { hasText: 'Familiar 1' });
  const localComposer = page.getByRole('textbox', { name: 'Message Local familiar' });
  const otherComposer = page.getByRole('textbox', { name: 'Message Familiar 1' });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });
  const localRow = local;
  const otherRow = other;

  await test.step('Morning: a message to the first familiar starts its chat', async () => {
    await page.goto('/');
    await expect(localComposer).toBeEnabled();
    await localComposer.fill('Morning summary, please.');
    await send.click();
    await expect(stop).toBeVisible();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
    await expect(page.getByText('Morning summary, please.', { exact: true })).toBeVisible();
  });

  await test.step('A half-written draft stays with its familiar when you switch', async () => {
    await localComposer.fill('Remember to ask about the budget');
    await other.locator('.coven-agent-face').click();
    await expect(otherComposer).toHaveValue('');
    await expect(page.getByText('Morning summary, please.', { exact: true })).toHaveCount(0);
    // The row of a familiar with unsent text leads its preview with Draft:.
    await expect(localRow).toContainText('Draft:');
    await expect(localRow).toContainText('Remember to ask about the budget');
  });

  await test.step('A run sent to the second familiar belongs to it while you look away', async () => {
    await otherComposer.fill('Find the research notes.');
    await send.click();
    await expect(stop).toBeVisible();
    await local.locator('.coven-agent-face').click();
    await expect(localComposer).toHaveValue('Remember to ask about the budget');
    await expect(otherRow).toContainText('Responding…');
    // The thread you're viewing doesn't claim the other familiar's run.
    await expect(page.getByText('Find the research notes.', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Morning summary, please.', { exact: true })).toBeVisible();
  });

  await test.step('When it ends elsewhere, its row and the window title say a reply waits', async () => {
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(otherRow).toContainText('New reply');
    await expect(page.getByRole('button', { name: 'Familiar 1 (new reply)' })).toBeVisible();
    await expect(page).toHaveTitle('(1) Local familiar — Coven Chat');
    await other.locator('.coven-agent-face').click();
    await expect(page.getByText('Find the research notes.', { exact: true })).toBeVisible();
    await expect(otherRow).not.toContainText('New reply');
    await expect(page).toHaveTitle('Familiar 1 — Coven Chat');
  });

  await test.step('Back on the first familiar, its draft is still there to send', async () => {
    await local.locator('.coven-agent-face').click();
    await expect(localComposer).toHaveValue('Remember to ask about the budget');
    await send.click();
    await expect(stop).toBeVisible();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
    await expect(localComposer).toHaveValue('');
    await expect(localRow).not.toContainText('Draft:');
  });

  await test.step('A reload resumes each chat, and unsent drafts are gone', async () => {
    await other.locator('.coven-agent-face').click();
    await otherComposer.fill('Unsent evening thought');
    await page.reload();
    await expect(otherComposer).toBeEnabled();
    await expect(other).toHaveAttribute('aria-current', 'true');
    await expect(otherComposer).toHaveValue('');
    await expect(page.getByText('Find the research notes.', { exact: true })).toBeVisible();
    await local.locator('.coven-agent-face').click();
    await expect(localComposer).toHaveValue('');
    await expect(page.getByText('Morning summary, please.', { exact: true })).toBeVisible();
    await expect(page.getByText('Remember to ask about the budget', { exact: true })).toBeVisible();
    await expect(page.getByText('Find the research notes.', { exact: true })).toHaveCount(0);
    await expect(page.getByText(reply, { exact: true })).toHaveCount(2);
  });

  await test.step('Every send went to its own familiar’s one chat', async () => {
    const inputs = await sends(page);
    expect(inputs).toHaveLength(3);
    expect(inputs[0]).toMatchObject({ familiarId: 'fixture-familiar' });
    expect(inputs[0]).not.toHaveProperty('sessionId');
    expect(inputs[1]).toMatchObject({ familiarId: 'fixture-familiar-1' });
    expect(inputs[1]).not.toHaveProperty('sessionId');
    expect(inputs[2]).toMatchObject({
      familiarId: 'fixture-familiar',
      sessionId: 'head-fixture-familiar',
      prompt: 'Remember to ask about the budget',
    });
    // One familiar list row each, and no chooser for other conversations.
    await expect(page.locator('.coven-agent-row')).toHaveCount(2);
    await expect(page.getByRole('button', { name: /new chat|switch familiar/i })).toHaveCount(0);
  });

  await endJourney(page, problems, [
    'Morning summary, please.',
    'Remember to ask about the budget',
    'Find the research notes.',
    'Unsent evening thought',
    reply,
  ]);
});
