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

  await test.step('Show screen opens the viewer, which needs an address first', async () => {
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
    await page.getByRole('button', { name: 'Show screen' }).click();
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
    // The status should name the desktop the server reported; it names the
    // familiar instead: https://github.com/OpenCoven/chat/issues/791, pinned below.
    await expect(viewer).toContainText(/Connected to .+ · view only/);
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

  await test.step('Closing the pane while connected drops that connection too', async () => {
    await connect.click();
    await expect(viewer).toContainText('Connected to');
    await page.getByRole('button', { name: 'Hide screen' }).click();
    await expect(viewer).toHaveCount(0);
    await expect
      .poll(async () => (await screenRequests(page, 'coven_screen_disconnect')).length)
      .toBe(2);
  });

  await test.step('Reopened, the pane remembers neither the address nor the connection', async () => {
    await page.getByRole('button', { name: 'Show screen' }).click();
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

// Known defect https://github.com/OpenCoven/chat/issues/791: noVNC reports the
// desktop name before it reports the connection, and the viewer drops it.
// Remove `test.fail()` when that issue is fixed; this test then guards it.
test('remote screen: the status names the desktop the server reports', async ({ page }) => {
  test.fail(true, 'https://github.com/OpenCoven/chat/issues/791');
  await installRuntimeFixture(page, { screen: { rfb: { desktopName: 'sandbox:1' } } });
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  await page.getByRole('button', { name: 'Show screen' }).click();
  const viewer = page.getByRole('region', { name: 'Screen viewer' });
  await viewer.getByLabel('Screen address').fill(address);
  await viewer.getByRole('button', { name: 'Connect' }).click();
  await expect(viewer).toContainText(/Connected to /);
  await expect(viewer).toContainText('Connected to sandbox:1 · view only', { timeout: 2_000 });
});
