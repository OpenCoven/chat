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
  const connect = viewer.getByRole('button', { name: 'Connect', exact: true });

  await test.step('The Screen tab opens the viewer, which needs an address first', async () => {
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
    await openScreenTab(page);
    await page.getByText('Add a connection', { exact: true }).click();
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
    await page.getByText('Add a connection', { exact: true }).click();
    await expect(viewer).toContainText('Not connected.');
    await expect(field).toHaveValue('');
  });

  // Display host failures inline. noVNC must not echo them in diagnostics.
  expect(
    logged.filter((line) =>
      /secret-screen-token|sandbox\.example\.test|The screen server answered 403/.test(line),
    ),
  ).toEqual([]);
  await endJourney(page, problems, ['secret-screen-token', 'sandbox.example.test']);
});

// noVNC reports the desktop name before it reports the connection; the status
// still names it (https://github.com/OpenCoven/chat/issues/791).
test('remote screen: the status names the desktop the server reports', async ({ page }) => {
  await installRuntimeFixture(page, { screen: { rfb: { desktopName: 'sandbox:1' } } });
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  await openScreenTab(page);
  await page.getByText('Add a connection', { exact: true }).click();
  const viewer = page.getByRole('region', { name: 'Screen viewer' });
  await viewer.getByLabel('Screen address').fill(address);
  await viewer.getByRole('button', { name: 'Connect', exact: true }).click();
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
  await page.getByText('Add a connection', { exact: true }).click();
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
    await viewer.getByRole('button', { name: 'Connect', exact: true }).click();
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

for (const width of [480, 1440]) {
  test(`remote screen: choose a Mac and cloud machine at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 860 });
    const problems = watchConsole(page);
    await installRuntimeFixture(page, {
      screenDirectory: true,
      screen: [
        { rfb: { desktopName: 'Studio Mac', ard: true } },
        {
          refuse:
            'The desktop display is inactive. Ask the operator to check the graphical service, then reconnect.',
        },
        { rfb: { desktopName: 'Design desktop' } },
      ],
    });
    const viewer = page.getByRole('region', { name: 'Screen viewer' });
    const button = (name: string) => viewer.getByRole('button', { name, exact: true });
    const snapshot = async (name: string) => {
      const overflow = await viewer.evaluate((element) =>
        [
          element,
          ...element.querySelectorAll('.coven-screen-group, .coven-screen-bar, dialog[open]'),
        ].some((panel) => panel.scrollWidth > panel.clientWidth + 1),
      );
      expect(overflow, `${name} controls should fit the panel`).toBe(false);
      if (process.env.COVEN_SCREEN_CAPTURE)
        await page.screenshot({
          animations: 'disabled',
          path: `.artifacts/screens/${testInfo.project.name}-${width}-${name}.png`,
        });
    };
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
    await openScreenTab(page);
    await expect(button('Sign in with WorkOS')).toBeEnabled();
    await expect(viewer.getByRole('button', { name: /Build server/ })).toBeDisabled();
    await snapshot('picker');
    await viewer.getByRole('searchbox').fill('studio');
    await expect(viewer.getByText('MacBook Air')).toHaveCount(0);
    await viewer.getByRole('button', { name: /Studio Mac/ }).click();
    await expect(viewer.getByLabel('Screen address')).toHaveCount(0);
    await viewer.getByLabel('User name').fill('example');
    await viewer.getByLabel('Password', { exact: true }).fill('example-password');
    await button('Connect').click();
    await expect(viewer).toContainText('Connected to Studio Mac · view only');
    const canvas = viewer.locator('canvas');
    await expect
      .poll(() =>
        canvas.evaluate(
          (c: HTMLCanvasElement) => c.getContext('2d')?.getImageData(5, 5, 1, 1).data[3],
        ),
      )
      .toBe(255);
    const fitted = () =>
      canvas.evaluate((element) => {
        const surface = element.closest('[data-testid="screen-surface"]');
        if (!surface) return false;
        const w = Math.min(surface.clientWidth, (surface.clientHeight * 4) / 3);
        return (
          w > 0 &&
          Math.abs(element.clientWidth - w) <= 2 &&
          Math.abs(element.clientHeight - (w * 3) / 4) <= 2
        );
      });
    await expect.poll(fitted).toBe(true);
    await snapshot('connected');
    await button('Expand').click();
    await expect(page.getByRole('dialog', { name: 'Expanded screen' })).toBeVisible();
    await expect.poll(fitted).toBe(true);
    await snapshot('expanded');
    await button('Actual size').click();
    await button('Fit').click();
    await button('Exit expanded view').click();
    await expect.poll(fitted).toBe(true);
    await button('Disconnect').click();
    await button('Back to screens').click();
    await button('Sign in with WorkOS').click();
    await expect(viewer.getByRole('button', { name: /Research/ })).toBeDisabled();
    await expect(viewer.getByRole('button', { name: /Build worker.*No display/ })).toBeDisabled();
    await snapshot('cloud');
    await viewer.getByRole('button', { name: /Design desktop/ }).click();
    await snapshot('selected');
    await button('Connect').click();
    await expect(viewer).toContainText('The desktop display is inactive.');
    await expect(viewer.getByText('Ready', { exact: true })).toHaveCount(0);
    await expect(viewer.getByLabel('Password')).toHaveCount(0);
    await snapshot('inactive');
    await button('Reconnect').click();
    await expect(viewer).toContainText('Connected to Design desktop · view only');
    await snapshot('viewing');
    const viewOnly = button('Return to view only');
    await canvas.click();
    await expect(canvas).toBeFocused();
    await page.keyboard.press('a');
    await expect(
      page.getByRole('textbox', { name: 'Message Local familiar', includeHidden: true }),
    ).toHaveValue('');
    expect(await screenRequests(page, 'screen_key')).toHaveLength(0);
    expect(await screenRequests(page, 'screen_click')).toHaveLength(0);
    await button('Expand').click();
    await button('Request control').click();
    await expect(canvas).toBeFocused();
    await expect(canvas).not.toHaveCSS('cursor', 'none');
    await canvas.click();
    await page.keyboard.press('a');
    await expect.poll(async () => (await screenRequests(page, 'screen_key')).length).toBe(2);
    const click = (await screenRequests(page, 'screen_click'))[0];
    expect([31, 32]).toContain(click?.args.x);
    expect([23, 24]).toContain(click?.args.y);
    await snapshot('control');
    // Hold a real key through each local exit. The relay must see a release
    // before the physical key comes up, including a toggle without a blur.
    const keys = async () => (await screenRequests(page, 'screen_key')).map((r) => r.args.down);
    const buttons = async () =>
      (await screenRequests(page, 'screen_click')).map((r) => r.args.buttons);
    await page.mouse.down();
    await page.keyboard.down('Shift');
    await page.keyboard.press('Escape');
    await expect(viewOnly).toBeFocused();
    await expect.poll(keys).toEqual([1, 0, 1, 0]);
    await expect.poll(buttons).toEqual([1, 0, 1, 0]);
    await expect(page.locator('#noVNC_mouse_capture_elem')).toBeHidden();
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await canvas.focus();
    await page.keyboard.down('b');
    await button('Fit').focus();
    await expect.poll(keys).toEqual([1, 0, 1, 0, 1, 0]);
    await page.keyboard.up('b');
    await canvas.hover();
    await page.mouse.down();
    await page.keyboard.down('c');
    await viewOnly.evaluate((el: HTMLButtonElement) => el.click());
    await expect(button('Request control')).toBeVisible();
    await expect.poll(keys).toEqual([1, 0, 1, 0, 1, 0, 1, 0]);
    await expect.poll(buttons).toEqual([1, 0, 1, 0, 1, 0]);
    await expect(page.locator('#noVNC_mouse_capture_elem')).toBeHidden();
    await page.mouse.up();
    await page.keyboard.up('c');
    await button('Request control').click();
    await button('Send Escape').click();
    await expect.poll(keys).toEqual([1, 0, 1, 0, 1, 0, 1, 0, 1, 0]);
    await button('Actual size').click();
    await expect(canvas).toHaveCSS('width', '64px');
    await button('Exit expanded view').click();
    await expect(button('Expand')).toBeFocused();
    await button('Fit').click();
    await canvas.hover();
    await page.mouse.down();
    await expect(page.locator('#noVNC_mouse_capture_elem')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#noVNC_mouse_capture_elem')).toBeHidden();
    await page.mouse.up();
    // A missed mouseup outside the window can leave the next move reporting no buttons.
    await canvas.hover();
    await page.mouse.down();
    await canvas.dispatchEvent('mousemove', { buttons: 0 });
    await expect(page.locator('#noVNC_mouse_capture_elem')).toBeHidden();
    await expect.poll(buttons).toEqual([1, 0, 1, 0, 1, 0, 1, 0, 1, 0]);
    await page.mouse.up();
    await button('Disconnect').click();
    await snapshot('disconnected');
    await button('Reconnect').click();
    await expect(viewer).toContainText('Connected to Design desktop · view only');
    await expect(button('Request control')).toBeVisible();
    await expect(button('Fit')).toHaveAttribute('aria-pressed', 'true');
    await button('Disconnect').click();
    await button('Back to screens').click();
    await viewer.getByRole('button', { name: /Reference desktop/ }).click();
    await button('Connect').click();
    await expect(viewer).toContainText('Control unavailable');
    await expect(button('Request control')).toHaveCount(0);
    await snapshot('restricted');
    await button('Sign out').click();
    await expect(canvas).toHaveCount(0);
    await expect(button('Sign in with WorkOS')).toBeEnabled();
    const requests = await screenRequests(page, 'coven_screen_connect');
    expect(requests.map((r) => r.args.url)).toEqual([
      'peer:studio',
      'cloud:design',
      'cloud:design',
      'cloud:control:design',
      'cloud:design',
      'cloud:control:design',
      'cloud:design',
      'cloud:reference',
    ]);
    await endJourney(page, problems, ['example-password']);
  });
}

test('remote screen: a rejected Mac sign-in is cleared before a view-only retry', async ({
  page,
}) => {
  const problems = watchConsole(page);
  const mac = { desktopName: 'Studio Mac', ard: true };
  await installRuntimeFixture(page, {
    screenDirectory: true,
    screen: [{ rfb: { ...mac, refuseSignIn: true } }, { rfb: mac }],
  });
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  await openScreenTab(page);
  const viewer = page.getByRole('region', { name: 'Screen viewer' });
  await viewer.getByRole('button', { name: /Studio Mac/ }).click();
  await viewer.getByLabel('User name').fill('example');
  const password = viewer.getByLabel('Password', { exact: true });
  await password.fill('é'.repeat(32));
  const connect = viewer.getByRole('button', { name: 'Connect', exact: true });
  await expect(connect).toBeDisabled();
  await expect(viewer).toContainText('63 bytes');
  await password.fill('fixture-first');
  await connect.click();
  await expect(viewer).toContainText('Allow access for');
  await expect(viewer).not.toContainText('Untrusted server diagnostic');
  await expect(password).toHaveValue('');
  const retry = viewer.getByRole('button', { name: 'Reconnect' });
  await expect(retry).toBeDisabled();
  await password.fill('fixture-second');
  await retry.click();
  await expect(viewer).toContainText('Connected to Studio Mac · view only');
  await viewer.getByRole('button', { name: 'Disconnect' }).click();
  await endJourney(page, problems, [
    'fixture-first',
    'fixture-second',
    'Untrusted server diagnostic',
  ]);
});
