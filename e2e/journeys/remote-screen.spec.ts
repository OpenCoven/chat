import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, watchConsole } from './journey';

const address = 'wss://sandbox.example.test/websockify?token=secret-screen-token';
const refused =
  'The screen server answered 403 instead of opening a WebSocket. Check the address and any token it needs.';

async function screenRequests(page: Page, command: string) {
  return (await page.evaluate(() => window.__covenFixture.requests ?? [])).filter(
    (request) => request.command === command,
  );
}

// Journey 12: look at a remote desktop through the host's relay. The first
// try is refused and the window says why without repeating the address; the
// second connects and names the desktop; disconnecting and closing the pane
// both drop the connection. The fixture's screen server speaks the RFB 3.8
// handshake with no authentication, so noVNC runs unmodified; it sends no
// framebuffer, so pixels on screen are out of scope here.
// README: "Remote screen (VNC)".
/** The details panel's Screen tab, with the panel shown first if it is folded away. */
async function openScreenTab(page: import('@playwright/test').Page) {
  const show = page.getByRole('button', { name: 'Show inspector', exact: true });
  if (await show.isVisible()) await show.click();
  const tab = page
    .getByRole('complementary', { name: 'Familiar inspector' })
    .getByRole('button', { name: 'Screen', exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-pressed', 'true');
}

test('remote screen: a refused connect, a connected desktop, and closing drops it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const problems = watchConsole(page);
  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));
  await installRuntimeFixture(page, {
    screen: [{ refuse: refused }, { rfb: { desktopName: 'sandbox:1' } }],
  });
  const viewer = page.getByRole('region', { name: 'Screen viewer' });
  const field = viewer.getByLabel('Screen address');
  const connect = viewer.getByRole('button', { name: 'Connect' });

  await test.step('The Screen tab opens the viewer, which needs an address first', async () => {
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
    await openScreenTab(page);
    await expect(viewer).toBeVisible();
    await expect(viewer).toContainText('Not connected.');
    await expect(connect).toBeDisabled();
  });

  await test.step('A refused connect names the host’s reason, never the address', async () => {
    await field.fill(address);
    await connect.click();
    await expect(viewer).toContainText(refused);
    const shown = await page.evaluate(() => document.body.innerText);
    expect(shown).not.toContain('secret-screen-token');
    expect(shown).not.toContain('sandbox.example.test');
    expect(await screenRequests(page, 'coven_screen_connect')).toEqual([
      { command: 'coven_screen_connect', args: { url: address } },
    ]);
  });

  await test.step('The second try connects, view only', async () => {
    await connect.click();
    await expect(viewer).toContainText('Connected to sandbox:1 · view only');
    await expect(viewer.getByRole('checkbox', { name: 'View only' })).toBeChecked();
    await expect(field).toBeDisabled();
    await viewer.getByRole('checkbox', { name: 'View only' }).uncheck();
    await expect(viewer).toContainText('Connected to');
    await expect(viewer).not.toContainText('view only');
  });

  await test.step('Disconnect drops the connection at the host', async () => {
    await viewer.getByRole('button', { name: 'Disconnect' }).click();
    await expect(viewer).toContainText('Disconnected.');
    expect(await screenRequests(page, 'coven_screen_disconnect')).toHaveLength(1);
  });

  await test.step('Close screen while connected drops that connection too, back on Overview', async () => {
    await connect.click();
    await expect(viewer).toContainText('Connected to');
    await page.getByRole('button', { name: 'Close screen', exact: true }).click();
    await expect(viewer).toHaveCount(0);
    await expect(
      page
        .getByRole('complementary', { name: 'Familiar inspector' })
        .getByRole('button', { name: 'Overview', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => (await screenRequests(page, 'coven_screen_disconnect')).length)
      .toBe(2);
  });

  await test.step('Reopened, the pane remembers neither the address nor the connection', async () => {
    await openScreenTab(page);
    await expect(viewer).toContainText('Not connected.');
    await expect(field).toHaveValue('');
  });

  // The host's error text, unlike the address, may be logged.
  expect(logged.filter((line) => /secret-screen-token|sandbox\.example\.test/.test(line))).toEqual(
    [],
  );
  await endJourney(
    page,
    problems,
    ['secret-screen-token', 'sandbox.example.test'],
    // The vendored noVNC logs the refused connect itself, with the host's reason.
    [
      /^console: Failed when connecting: Connection closed \(code: 1006, reason: The screen server answered 403/,
    ],
  );
});

// noVNC reports the desktop name before it reports the connection; the status
// still names it (https://github.com/OpenCoven/chat/issues/791).
test('remote screen: the status names the desktop the server reports', async ({ page }) => {
  await installRuntimeFixture(page, { screen: { rfb: { desktopName: 'sandbox:1' } } });
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  await openScreenTab(page);
  const viewer = page.getByRole('region', { name: 'Screen viewer' });
  await viewer.getByLabel('Screen address').fill(address);
  await viewer.getByRole('button', { name: 'Connect' }).click();
  await expect(viewer).toContainText(/Connected to /);
  await expect(viewer).toContainText('Connected to sandbox:1 · view only', { timeout: 2_000 });
});

// A Mac on the tailnet: a vnc:// address asks for the Mac account's user name
// as well as its password, and noVNC answers Apple Remote Desktop sign-in with
// them, without a prompt. The fixture plays the Mac as the host's gate leaves
// it, offering only security type 30 (https://github.com/OpenCoven/chat/issues/818).
test('remote screen: a Mac on the tailnet signs in with its user name and password', async ({
  page,
}) => {
  const problems = watchConsole(page);
  const mac = 'vnc://studio-mac.example-tailnet.ts.net';
  await installRuntimeFixture(page, { screen: { rfb: { desktopName: 'Studio Mac', ard: true } } });
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  await openScreenTab(page);
  const viewer = page.getByRole('region', { name: 'Screen viewer' });

  await test.step('Only a vnc:// address asks for a user name', async () => {
    await viewer.getByLabel('Screen address').fill(address);
    await expect(viewer.getByLabel('User name')).toHaveCount(0);
    await viewer.getByLabel('Screen address').fill(mac);
    await expect(viewer.getByLabel('User name')).toBeVisible();
  });

  await test.step('Editing the address clears both credentials', async () => {
    await viewer.getByLabel('User name').fill('previous');
    await viewer.getByLabel('Password', { exact: true }).fill('previous-password');
    await viewer.getByLabel('Screen address').fill(address);
    await expect(viewer.getByLabel('Password', { exact: true })).toHaveValue('');
    await viewer.getByLabel('Screen address').fill(mac);
    await expect(viewer.getByLabel('User name')).toHaveValue('');
  });

  await test.step('The sign-in is answered from the fields, and the Mac is shown', async () => {
    await viewer.getByLabel('User name').fill('val');
    await viewer.getByLabel('Password', { exact: true }).fill('secret-mac-password');
    await viewer.getByRole('button', { name: 'Connect' }).click();
    await expect(viewer).toContainText('Connected to Studio Mac · view only');
    await expect(viewer.getByText('The Mac asks for a user name and password.')).toHaveCount(0);
    expect(await screenRequests(page, 'coven_screen_connect')).toEqual([
      { command: 'coven_screen_connect', args: { url: mac } },
    ]);
    expect(await screenRequests(page, 'screen_ard_answer')).toEqual([
      { command: 'screen_ard_answer', args: { bytes: 256 } },
    ]);
  });

  await endJourney(page, problems, ['secret-mac-password']);
});
