import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, hostCalls, sends, tab, watchConsole } from './journey';

// Journey 1: a new install, from the setup screen to a first reply that is
// still there after the window reloads.
// README: "First-run setup" and "Your first conversation".
test('first run: set up Coven, create a familiar, and keep its first reply', async ({ page }) => {
  const problems = watchConsole(page);
  await installRuntimeFixture(page, {
    available: false,
    setupComplete: false,
    population: 0,
    reply: 'Hello! I am Astra, ready to help.',
  });
  const request = 'Say hello and tell me your name.';
  const reply = 'Hello! I am Astra, ready to help.';

  await test.step('Set up Coven Chat lists every missing step', async () => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Set up Coven Chat' })).toBeVisible();
    await expect(
      page
        .getByRole('region', { name: 'Coven', exact: true })
        .getByRole('button', { name: 'Install Coven' }),
    ).toBeEnabled();
    await expect(
      page.getByRole('region', { name: 'Coven engine' }).getByText('Install Coven first.'),
    ).toBeVisible();
    await expect(
      page
        .getByRole('region', { name: 'Model sign-in' })
        .getByText('Sign in with Claude or ChatGPT once the engine is ready.'),
    ).toBeVisible();
    await expect(
      page
        .getByRole('region', { name: 'A familiar' })
        .getByText('Install Coven first, then create your first familiar here.'),
    ).toBeVisible();
    // Coven is required, so there is nothing to continue to yet.
    await expect(page.getByRole('button', { name: 'Continue to Chat' })).toHaveCount(0);
  });

  await test.step('Install Coven installs Coven and then its engine', async () => {
    await page.getByRole('button', { name: 'Install Coven' }).click();
    await expect(page.getByRole('region', { name: 'Coven', exact: true })).toContainText(
      'Installed: fixture.',
    );
    await expect(page.getByRole('region', { name: 'Coven engine' })).toContainText('Installed.');
    expect((await hostCalls(page)).filter((call) => call === 'setup_run')).toHaveLength(2);
    // Signing in is next, so the way to use a Claude subscription is spelled out now.
    await expect(
      page
        .getByRole('region', { name: 'Model sign-in' })
        .getByText('curl -fsSL https://claude.ai/install.sh | bash'),
    ).toBeVisible();
    // Only sign-in and a familiar are missing, which never block a working setup.
    await expect(page.getByRole('button', { name: 'Continue to Chat' })).toBeVisible();
  });

  await test.step('Sign in with ChatGPT', async () => {
    const signIn = page.getByRole('region', { name: 'Model sign-in' });
    await signIn.getByRole('button', { name: 'Sign in with ChatGPT' }).click();
    await expect(signIn).toContainText('Signed in with ChatGPT.');
  });

  await test.step('Name the first familiar; the chat opens once every step passes', async () => {
    const familiar = page.getByRole('region', { name: 'A familiar' });
    await expect(familiar.getByRole('button', { name: 'Create familiar' })).toBeDisabled();
    await familiar.getByRole('textbox', { name: 'Familiar name' }).fill('Astra');
    await familiar.getByRole('button', { name: 'Create familiar' }).click();
    await expect(page.getByRole('heading', { name: 'Set up Coven Chat' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Astra', exact: true })).toBeVisible();
  });

  const composer = page.getByRole('textbox', { name: 'Message Astra' });

  await test.step('Select the familiar and send a small request', async () => {
    await page
      .getByRole('button', { name: 'Astra', exact: true })
      .locator('.coven-agent-face')
      .click();
    await expect(composer).toBeEnabled();
    await expect(page.getByText('Chat with Astra')).toBeVisible();
    await composer.fill(request);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer).toHaveValue('');
    const [input] = await sends(page);
    expect(input).toMatchObject({ familiarId: 'astra', prompt: request });
    // A first message starts the familiar's chat; it names no earlier one.
    expect(input).not.toHaveProperty('sessionId');
  });

  await test.step('The reply streams in while Stop is offered, then the run ends', async () => {
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
    // The empty state never shows beside a run.
    await expect(page.locator('.fr-thread-empty')).toHaveCount(0);
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  });

  await test.step('After a reload the chat opens directly, with the conversation', async () => {
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Set up Coven Chat' })).toHaveCount(0);
    await expect(composer).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Astra', exact: true })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(page.getByText(request, { exact: true })).toBeVisible();
    await expect(page.getByText(reply, { exact: true })).toHaveCount(1);
  });

  await test.step('A second message continues the same chat', async () => {
    await composer.fill('What can you do?');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(async () => (await sends(page)).length).toBe(2);
    expect((await sends(page))[1]).toMatchObject({
      familiarId: 'astra',
      sessionId: 'head-astra',
    });
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
  });

  await endJourney(page, problems, [request, reply, 'What can you do?']);
});

test('a busy database keeps keyboard recovery available without repeating setup', async ({
  page,
}) => {
  const problems = watchConsole(page);
  await installRuntimeFixture(page, { busyDatabase: true });
  await page.goto('/');
  const again = page.getByRole('button', { name: 'Check again' });
  await expect(page.getByRole('alert')).toContainText('WARD_BUSY');
  await expect(page.getByRole('button', { name: /Install|Continue|Create/ })).toHaveCount(0);
  await tab(page);
  await expect(page.getByRole('button', { name: 'Check Coven version' })).toBeFocused();
  await tab(page);
  await expect(again).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByRole('button', { name: 'Checking…' })).toBeDisabled();
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.__covenFixture.finishBusyCheck?.());
  await expect(again).toBeEnabled();
  await expect(again).toBeFocused();
  await expect(page.getByRole('alert')).toContainText('Check again');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Local familiar', exact: true })).toBeVisible();
  expect((await hostCalls(page)).filter((name) => name.startsWith('setup_'))).toEqual([
    'setup_check',
    'setup_check',
    'setup_check',
  ]);
  expect(await sends(page)).toHaveLength(0);
  await endJourney(page, problems, []);
});
