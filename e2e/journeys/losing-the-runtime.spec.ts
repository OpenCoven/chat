import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, watchConsole } from './journey';

// Journey 8: Coven goes away while the window is open, and comes back. Every
// surface names the same obstacle and the control that fixes it; nothing
// contradicts its heading; the chat resumes once Coven answers again.
// README: "Errors and connection details", "When the list is empty".
test('losing the runtime: Coven disappears mid-session, the window says so, then recovers', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page);
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  const disconnected = page.getByRole('textbox', { name: 'Message', exact: true });
  const refresh = page.getByRole('button', { name: 'Refresh local data' });

  await test.step('A working chat', async () => {
    await page.goto('/');
    await expect(composer).toBeEnabled();
    await composer.fill('Note the deadline');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
    await expect(page.getByText('Note the deadline', { exact: true })).toBeVisible();
  });

  await test.step('Coven goes away; refreshing names what is missing everywhere', async () => {
    await page.evaluate(() => {
      window.__fixtureCovenAvailable = false;
    });
    await refresh.click();
    // Said once, by the setup card below; the raw text waits folded above it (#799).
    const raw = page.getByText(/Coven CLI is not installed/);
    await expect(raw).toHaveCount(1);
    await expect(raw).toBeHidden();
    await page.getByRole('button', { name: 'Coven setup required' }).click();
    await expect(raw).toBeVisible();
    await page.getByRole('button', { name: 'Coven setup required' }).click();
    await expect(raw).toBeHidden();
    await expect(page.getByRole('button', { name: 'Check again', exact: true })).toHaveCount(1);
    // The transcript, the composer and the list all blame the same obstacle.
    await expect(
      page.getByText('Connect to your local Coven CLI to see real conversations here.'),
    ).toBeVisible();
    await expect(disconnected).toBeDisabled();
    await expect(disconnected).toHaveAttribute(
      'placeholder',
      'Connect to your local Coven CLI to send a message.',
    );
    await expect(
      page.getByText('Connect to your local Coven CLI to see your familiars.'),
    ).toBeVisible();
    // The one command that installs it, never run for you.
    const step = page.getByRole('region', { name: 'Install the Coven CLI' });
    await expect(step.getByText('npm install -g @opencoven/cli')).toBeVisible();
    await expect(step.getByRole('button', { name: 'Copy command' })).toBeVisible();
    // The thread and the list ask for no familiar choice that can't be made; the
    // inspector is checked in its own test below.
    await expect(page.getByRole('main').getByText(/Select a familiar/)).toHaveCount(0);
    await expect(
      page.getByRole('complementary', { name: 'Familiars sidebar' }).getByText(/Select a familiar/),
    ).toHaveCount(0);
    await expect(page.locator('.fr-thread-empty-title')).toHaveText('Coven isn’t connected');
    await expect(page.getByText('Note the deadline', { exact: true })).toHaveCount(0);
  });

  await test.step('Check again while Coven is still missing changes nothing', async () => {
    await page.locator('.fr-thread').getByRole('button', { name: 'Check again' }).click();
    await expect(disconnected).toBeDisabled();
    await expect(
      page.getByText('Connect to your local Coven CLI to see real conversations here.'),
    ).toBeVisible();
  });

  await test.step('Once Coven is back, Check again resumes the chat where it was', async () => {
    await page.evaluate(() => {
      window.__fixtureCovenAvailable = true;
    });
    await page.locator('.fr-thread').getByRole('button', { name: 'Check again' }).click();
    await expect(composer).toBeEnabled();
    await expect(page.getByText('Note the deadline', { exact: true })).toBeVisible();
    await expect(page.locator('.fr-thread-empty')).toHaveCount(0);
    await expect(
      page.getByText('Connect to your local Coven CLI to see real conversations here.'),
    ).toHaveCount(0);
  });

  await test.step('And it sends again on the same chat', async () => {
    await composer.fill('Still here?');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
    await expect(page.locator('.fr-thread-empty')).toHaveCount(0);
    await page.evaluate(() => window.__covenFixture.finish?.());
    expect(await page.evaluate(() => window.__covenFixture.inputs?.at(-1))).toMatchObject({
      sessionId: 'head-fixture-familiar',
      prompt: 'Still here?',
    });
  });

  await endJourney(page, problems, ['Note the deadline', 'Still here?']);
});

// The inspector's Overview agrees that Coven is missing, rather than asking
// for a familiar choice (https://github.com/OpenCoven/chat/issues/790).
test('losing the runtime: the inspector agrees that Coven is missing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRuntimeFixture(page);
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  await page.evaluate(() => {
    window.__fixtureCovenAvailable = false;
  });
  await page.getByRole('button', { name: 'Refresh local data' }).click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeDisabled();
  const inspector = page.getByRole('complementary', { name: 'Familiar inspector' });
  await expect(inspector.getByText(/Select a familiar/)).toHaveCount(0, { timeout: 2_000 });
});
