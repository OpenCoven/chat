import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, hostCalls, sends, settingsClosed, watchConsole } from './journey';

const cancels = async (page: Page) =>
  (await hostCalls(page)).filter((call) => call === 'coven_runtime_cancel').length;

// Journey 3: steering runs from start to stop, every way the README offers,
// in one window. The fixture's reads take a moment, as a real CLI read does,
// so focus and draft restoring are checked across that gap.
// README: "While a run is going", "Keyboard shortcuts", "Attachments and formatted replies".
test('steering a run: allow a request, then stop runs from every control', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const problems = watchConsole(page);
  await page.addInitScript(() => {
    window.__fixtureReadDelayMs = 400;
  });
  await installRuntimeFixture(page, {
    population: 2,
    approvals: [
      {
        id: 'request-agenda',
        familiarId: 'fixture-familiar',
        summary: 'Create notes.md in the project folder and add the agenda.',
        reason: 'The agenda needs saving before the meeting.',
        requestedAt: Date.now(),
        expiresAt: Date.now() + 3_600_000,
      },
    ],
  });
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });
  const draftText = 'Draft the release notes from notes.md';

  await test.step('A permission request is shown first and can be allowed once', async () => {
    await page.goto('/');
    await expect(
      page.getByText('Create notes.md in the project folder and add the agenda.'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Allow once', exact: true }).click();
    await expect(stop).toBeVisible();
    await expect(page.getByRole('button', { name: 'Allow once', exact: true })).toHaveCount(0);
    expect(await hostCalls(page)).toContain('coven_runtime_allow');
    await stop.click();
    await expect(stop).toHaveCount(0);
    expect(await cancels(page)).toBe(1);
  });

  await test.step('Stop restores both the text and the attached file', async () => {
    await expect(composer).toBeEnabled();
    await composer.fill(draftText);
    await page.getByLabel('Select text attachments').setInputFiles({
      name: 'notes.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('Agenda: ship v1.'),
    });
    await send.click();
    // Sending clears the composer at once, so the next message can be written.
    await expect(composer).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Remove notes.md' })).toHaveCount(0);
    await expect(stop).toHaveText('esc · stop');
    await stop.click();
    await expect(page.getByRole('alert')).toContainText('cancelled');
    await expect(composer).toHaveValue(draftText);
    await expect(page.getByRole('button', { name: 'Remove notes.md' })).toBeVisible();
    expect(await cancels(page)).toBe(2);
  });

  await test.step('Escape in a dialog closes the dialog and leaves the run going', async () => {
    await send.click();
    await expect(stop).toBeVisible();
    await page.getByRole('button', { name: 'Open settings' }).click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await page.keyboard.press('Escape');
    await settingsClosed(page);
    await expect(stop).toBeVisible();
    expect(await cancels(page)).toBe(2);
  });

  await test.step('Escape from the page stops the run', async () => {
    await page.getByRole('log', { name: 'Messages' }).focus();
    await page.keyboard.press('Escape');
    await expect(stop).toHaveCount(0);
    expect(await cancels(page)).toBe(3);
    await expect(composer).toHaveValue(draftText);
    await expect(page.getByRole('button', { name: 'Remove notes.md' })).toBeVisible();
  });

  await test.step('Escape from the composer stops the run and focus comes back', async () => {
    await send.click();
    await expect(stop).toBeVisible();
    await composer.focus();
    await page.keyboard.press('Escape');
    await expect(stop).toHaveCount(0);
    expect(await cancels(page)).toBe(4);
    await expect(composer).toBeEnabled();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(draftText);
  });

  await test.step('Switching away mid-run and back keeps Stop working', async () => {
    await send.click();
    await expect(stop).toBeVisible();
    const local = page.locator('.coven-agent-row', { hasText: 'Local familiar' });
    await page
      .locator('.coven-agent-row', { hasText: 'Familiar 1' })
      .locator('.coven-agent-face')
      .click();
    await expect(page.getByRole('textbox', { name: 'Message Familiar 1' })).toHaveValue('');
    await expect(local).toContainText('Responding…');
    await local.locator('.coven-agent-face').click();
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(stop).toHaveCount(0);
    expect(await cancels(page)).toBe(5);
    await expect(composer).toHaveValue(draftText);
    await expect(local).not.toContainText('Responding…');
  });

  await test.step('Sent through to the end, the message and its file stay in the chat', async () => {
    await send.click();
    await expect(stop).toBeVisible();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
    await expect(composer).toHaveValue('');
    await expect(page.getByRole('alert')).toHaveCount(0);
    // The fixture keeps the turn each cancelled send began; this journey
    // doesn't depend on that, so it reads only the last, completed message.
    await expect(page.getByText(draftText, { exact: true }).last()).toBeVisible();
    await expect(page.getByRole('list', { name: 'Message attachments' }).last()).toContainText(
      'notes.md',
    );
    // Every send carried the same text and the file's actual bytes.
    const inputs = await sends(page);
    expect(inputs).toHaveLength(5);
    for (const input of inputs) {
      expect(input).toMatchObject({
        familiarId: 'fixture-familiar',
        prompt: draftText,
        attachments: [{ name: 'notes.md', bytes: Array.from(Buffer.from('Agenda: ship v1.')) }],
      });
    }
  });

  await endJourney(page, problems, [draftText, 'Agenda: ship v1.']);
});
