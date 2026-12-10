import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, hostCalls, watchConsole } from './journey';

const INSTALL = 'coven engine install --version 0.9.4 --sha256 ';

const coven = (page: Page) => page.getByRole('region', { name: 'Coven', exact: true });
const engine = (page: Page) => page.getByRole('region', { name: 'Coven engine' });
const continueToChat = (page: Page) => page.getByRole('button', { name: 'Continue to Chat' });
const installs = async (page: Page) =>
  (await hostCalls(page)).filter((call) => call === 'setup_run').length;

// Journey: Coven is on this computer but its engine isn't, as after installing
// Coven by hand. Setup must say the engine is what's missing, offer to install
// only that, and open the chat once it's there. The missing-Coven case is
// first-run.spec.ts. README: "First-run setup".
test('missing engine: Coven is installed, the engine is not', async ({ page }) => {
  const problems = watchConsole(page);
  await installRuntimeFixture(page, {
    available: false,
    setupComplete: false,
    covenInstalled: true,
  });

  await test.step('Setup says Coven is installed and only the engine is missing', async () => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Set up Coven Chat' })).toBeVisible();
    await expect(coven(page)).toContainText('Installed: fixture.');
    await expect(coven(page).getByRole('button', { name: 'Install Coven' })).toHaveCount(0);
    await expect(engine(page)).toContainText('The engine is what answers your messages.');
    await expect(engine(page).getByRole('button', { name: 'Install the engine' })).toBeEnabled();
    // Not the missing-Coven wording, and not the older-engine one.
    await expect(engine(page)).not.toContainText('Install Coven first.');
    await expect(engine(page).getByRole('button', { name: 'Update the engine' })).toHaveCount(0);
    // The engine is required, so there is nothing to continue to yet.
    await expect(continueToChat(page)).toHaveCount(0);
  });

  await test.step('The terminal command installs the version Chat needs', async () => {
    await engine(page).getByText('Install it in a terminal instead').click();
    await expect(engine(page)).toContainText(INSTALL);
    expect(await installs(page)).toBe(0);
  });

  await test.step('Install the engine installs only the engine, and the chat can open', async () => {
    await engine(page).getByRole('button', { name: 'Install the engine' }).click();
    await expect(engine(page)).toContainText('Installed.');
    expect(await installs(page)).toBe(1);
    await expect(coven(page)).toContainText('Installed: fixture.');
    // Only sign-in and a familiar are missing, which never block a working setup.
    await expect(continueToChat(page)).toBeVisible();
    await continueToChat(page).click();
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  });

  await endJourney(page, problems, []);
});

// Journey: an engine is installed but older than Chat needs, as on a computer
// that had Coven before Chat. No chat runs on it; setup names the version and
// offers to update it. README: "First-run setup" → "Update the engine".
test('older engine: setup names it and Update the engine replaces it', async ({ page }) => {
  const problems = watchConsole(page);
  await installRuntimeFixture(page, {
    available: false,
    setupComplete: false,
    covenInstalled: true,
    olderEngine: { version: '0.9.2' },
  });

  await test.step('Setup names the engine it found and the version Chat needs', async () => {
    await page.goto('/');
    await expect(engine(page)).toContainText(
      'This computer has engine 0.9.2. Chat needs 0.9.4 or newer.',
    );
    await expect(engine(page)).toContainText('Familiars cannot run until the engine is updated.');
    await expect(engine(page).getByRole('button', { name: 'Update the engine' })).toBeEnabled();
    await expect(engine(page).getByRole('button', { name: 'Install the engine' })).toHaveCount(0);
    await expect(continueToChat(page)).toHaveCount(0);
    await engine(page).getByText('Update it in a terminal instead').click();
    await expect(engine(page)).toContainText(INSTALL);
  });

  await test.step('Update the engine runs the same install, and the chat can open', async () => {
    await engine(page).getByRole('button', { name: 'Update the engine' }).click();
    await expect(engine(page)).toContainText('Installed.');
    expect(await installs(page)).toBe(1);
    await continueToChat(page).click();
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  });

  await endJourney(page, problems, []);
});

// Journey: COVEN_ENGINE_BIN points Coven at an older engine. Anything Chat
// installed would go unused, so setup installs nothing and says what to change.
// README: "First-run setup", the COVEN_ENGINE_BIN paragraph.
test('older engine chosen by COVEN_ENGINE_BIN: setup installs nothing and says why', async ({
  page,
}) => {
  // Tall enough to show the whole setup screen, which can't scroll yet (#826,
  // pinned below), so the rest of the journey stays covered.
  await page.setViewportSize({ width: 1280, height: 1000 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page, {
    available: false,
    setupComplete: false,
    covenInstalled: true,
    olderEngine: { version: '0.9.2', override: true },
  });

  await test.step('Setup names the variable and offers no install', async () => {
    await page.goto('/');
    await expect(engine(page)).toContainText(
      'The COVEN_ENGINE_BIN variable points to engine 0.9.2. Chat needs 0.9.4 or newer.',
    );
    await expect(engine(page)).toContainText(
      'Update the engine that variable points to, or remove the variable so Coven uses its own engine. Then reopen Coven Chat.',
    );
    await expect(engine(page).getByRole('button', { name: 'Update the engine' })).toHaveCount(0);
    await expect(engine(page).getByRole('button', { name: 'Install the engine' })).toHaveCount(0);
    await expect(continueToChat(page)).toHaveCount(0);
  });

  await test.step('Check again changes nothing until the engine changes', async () => {
    const checks = async () =>
      (await hostCalls(page)).filter((call) => call === 'setup_check').length;
    const before = await checks();
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect.poll(checks).toBeGreaterThan(before);
    await expect(engine(page)).toContainText(
      'The COVEN_ENGINE_BIN variable points to engine 0.9.2.',
    );
    await expect(continueToChat(page)).toHaveCount(0);
    expect(await installs(page)).toBe(0);
  });

  await endJourney(page, problems, []);
});

// #826: Set up Coven Chat can't scroll, so on a setup screen taller than the
// window, Check again is out of reach. At the app's minimum window, 480 × 520,
// this one is. Remove test.fail() when #826 is fixed.
test('a setup screen taller than the window scrolls to Check again (#826)', async ({ page }) => {
  test.fail();
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page, {
    available: false,
    setupComplete: false,
    covenInstalled: true,
    olderEngine: { version: '0.9.2', override: true },
  });
  await page.goto('/');
  const check = page.getByRole('button', { name: 'Check again' });
  await expect(check).toHaveCount(1);
  await page.mouse.move(240, 260);
  await page.mouse.wheel(0, 3000);
  await expect(check).toBeInViewport({ timeout: 2_000 });
});
