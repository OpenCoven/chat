import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, sends, settingsClosed, watchConsole } from './journey';

async function closeSettings(page: Page) {
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Close settings' })
    .click();
  await settingsClosed(page);
}

async function lastSend(page: Page, count: number) {
  await expect.poll(async () => (await sends(page)).length).toBe(count);
  return (await sends(page)).at(-1);
}

// Journey 7: change how messages run while a draft is open. The draft
// survives; an existing chat keeps the engine it started on and sends the
// model saved for that engine; a new chat starts on the new engine.
// README: "Settings" (Settings › Model, Settings › Access).
test('settings mid-project: change engine, model and project access around an open draft', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page, { population: 2 });
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  const otherComposer = page.getByRole('textbox', { name: 'Message Familiar 1' });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const model = settings.getByRole('combobox', { name: 'Model', exact: true });
  const details = page.getByRole('group', { name: 'Chat details' });
  const draft = 'Next, compare the two options';

  await test.step('The project starts on Coven Code with the engine default', async () => {
    await page.goto('/');
    await expect(composer).toBeEnabled();
    await expect(details).toContainText('Coven Code');
    await expect(details).toContainText('Engine default');
    await composer.fill('Kick off the project');
    await send.click();
    const first = await lastSend(page, 1);
    expect(first).not.toHaveProperty('model');
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
  });

  await test.step('With a draft open, new chats move to Codex and this chat gets a model', async () => {
    await composer.fill(draft);
    await page.getByRole('button', { name: 'Model settings' }).click();
    await expect(settings).toBeVisible();
    await settings
      .getByRole('group', { name: 'Runs on' })
      .getByRole('button', { name: 'Codex', exact: true })
      .click();
    // This chat already runs on Coven Code, so the model list is that engine's.
    await expect(settings).toContainText('This chat uses Coven Code');
    await model.selectOption('claude-sonnet-5-5');
    await closeSettings(page);
    await expect(composer).toHaveValue(draft);
    await expect(details).toContainText('claude-sonnet-5-5');
  });

  await test.step('A project grant added in Coven appears on refresh, and the draft stays', async () => {
    // Coven's next registry read includes a grant added outside this window.
    await page.evaluate(() => {
      const boundary = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = boundary.invoke;
      boundary.invoke = async (command, args) => {
        const result = await invoke(command, args);
        if (command !== 'coven_runtime_familiars') return result;
        return (result as Record<string, unknown>[]).map((familiar) =>
          familiar.id === 'fixture-familiar'
            ? {
                ...familiar,
                projectAccess: [
                  { name: 'research', path: '/fixture/projects/research', access: 'write' },
                ],
              }
            : familiar,
        );
      };
    });
    await page.getByRole('button', { name: 'Open settings', exact: true }).click();
    await settings.getByRole('button', { name: 'Access', exact: true }).click();
    await settings.getByRole('button', { name: 'Refresh project access' }).click();
    await expect(settings.getByText('research', { exact: true })).toBeVisible();
    await closeSettings(page);
    await expect(composer).toHaveValue(draft);
    // The new grant is what # now offers.
    await composer.press('End');
    await composer.pressSequentially(' in #res');
    await expect(page.getByRole('option')).toHaveCount(1);
    await composer.press('Tab');
  });

  const message = `${draft} in #{research} (path: "/fixture/projects/research") `;

  await test.step('The draft sends on its own chat, with the model saved for its engine', async () => {
    await expect(composer).toHaveValue(message);
    await send.click();
    const input = await lastSend(page, 2);
    expect(input).toMatchObject({
      familiarId: 'fixture-familiar',
      sessionId: 'head-fixture-familiar',
      model: 'claude-sonnet-5-5',
      prompt: message,
    });
    // The chat keeps the engine it started on.
    expect(input).not.toHaveProperty('harness');
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
  });

  await test.step('Another familiar’s first chat starts on Codex, with a Codex model', async () => {
    await page
      .locator('.coven-agent-row', { hasText: 'Familiar 1' })
      .locator('.coven-agent-face')
      .click();
    await expect(otherComposer).toBeEnabled();
    await expect(details).toContainText('Codex');
    await page.getByRole('button', { name: 'Model settings' }).click();
    await expect(settings).toContainText('This chat uses Codex');
    await model.selectOption('gpt-6.1-sol');
    await closeSettings(page);
    await otherComposer.fill('Start the research');
    await send.click();
    expect(await lastSend(page, 3)).toMatchObject({
      familiarId: 'fixture-familiar-1',
      harness: 'codex',
      model: 'gpt-6.1-sol',
    });
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
  });

  await test.step('After a reload each chat still runs on its own engine and model', async () => {
    await page.reload();
    await expect(otherComposer).toBeEnabled();
    await expect(details).toContainText('gpt-6.1-sol');
    await page
      .locator('.coven-agent-row', { hasText: 'Local familiar' })
      .locator('.coven-agent-face')
      .click();
    await expect(composer).toBeEnabled();
    await expect(details).toContainText('Coven Code');
    await expect(details).toContainText('claude-sonnet-5-5');
    await composer.fill('Carry on');
    await send.click();
    expect(await lastSend(page, 4)).toMatchObject({
      familiarId: 'fixture-familiar',
      sessionId: 'head-fixture-familiar',
      model: 'claude-sonnet-5-5',
    });
    await page.evaluate(() => window.__covenFixture.finish?.());
  });

  await endJourney(page, problems, [
    draft,
    'Kick off the project',
    'Start the research',
    'Carry on',
  ]);
});
