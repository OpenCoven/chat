import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

/**
 * The layered left rail on tablet and desktop windows: the familiar list folds
 * to a column of avatars that is always in view, reveals its names over the
 * next layer for a resting mouse or keyboard focus, and, pinned, takes its own
 * track and moves the panels over. Checked at real widths in real engines,
 * because the folding is clip-path and stacking that jsdom cannot lay out.
 */

const AVATAR_COLUMN = 60;
const REVEAL = 272;
const FAMILIARS = 5;

const VIEWPORTS = [
  { name: 'iPad portrait', width: 834, height: 1112, tier: 'medium' },
  { name: 'iPad landscape', width: 1024, height: 768, tier: 'medium' },
  { name: 'small laptop', width: 1180, height: 820, tier: 'wide' },
  { name: 'laptop', width: 1280, height: 800, tier: 'wide' },
  { name: 'desktop', width: 1440, height: 900, tier: 'wide' },
  { name: 'large desktop', width: 1920, height: 1080, tier: 'wide' },
] as const;

async function open(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await installRuntimeFixture(page, true, undefined, FAMILIARS);
  await page.goto('/');
  await expect(page.locator('button.coven-agent-row')).toHaveCount(FAMILIARS);
  // Let the first layout settle before measuring.
  await page.evaluate(() => document.fonts.ready);
}

/** Where each avatar is, and whether a click at its centre would reach its own row. */
function avatars(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.coven-agent-face')].map((face) => {
      const rect = face.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        x,
        y,
        top: rect.top,
        bottom: rect.bottom,
        reachable: Boolean(hit && face.closest('button')?.contains(hit)),
      };
    }),
  );
}

/** Whether a point lands on the familiar list, as opposed to a layer beside it. */
function listAt(page: Page, x: number, y: number) {
  return page.evaluate(
    ([px, py]) => Boolean(document.elementFromPoint(px, py)?.closest('.fr-sidebar')),
    [x, y] as const,
  );
}

function box(page: Page, selector: string) {
  return page.evaluate((target) => {
    const rect = document.querySelector(target)?.getBoundingClientRect();
    return rect ? { x: rect.x, right: rect.right, width: rect.width } : null;
  }, selector);
}

function overflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

test.describe('layered left rail', () => {
  for (const viewport of VIEWPORTS) {
    test(`keeps every avatar in view and reachable at ${viewport.width}px (${viewport.name})`, async ({
      page,
    }, testInfo) => {
      await open(page, viewport.width, viewport.height);
      const shell = page.locator('.coven-chat');
      await expect(shell).toHaveAttribute('data-tier', viewport.tier);
      await expect(shell).toHaveAttribute('data-sidebar', 'closed');
      expect(await overflow(page)).toBeLessThanOrEqual(0);

      // Folded: one column of avatars, each centred on it and never covered.
      await page.mouse.move(viewport.width - 40, viewport.height / 2);
      for (const face of await avatars(page)) {
        expect(Math.abs(face.x - AVATAR_COLUMN / 2)).toBeLessThanOrEqual(1);
        expect(face.top).toBeGreaterThanOrEqual(0);
        expect(face.bottom).toBeLessThanOrEqual(viewport.height);
        expect(face.reachable).toBe(true);
      }
      // Beside the column the next layer shows, not the list's names.
      const row = (await avatars(page))[1];
      if (!row) throw new Error('No second avatar.');
      expect(await listAt(page, AVATAR_COLUMN + 40, row.y)).toBe(false);
      const thread = await box(page, '.fr-thread');
      expect(thread?.x ?? 0).toBeGreaterThanOrEqual(AVATAR_COLUMN);
      await page.screenshot({ path: testInfo.outputPath('folded.png') });

      // A resting mouse reveals the list over the next layer, without moving it.
      await page.mouse.move(AVATAR_COLUMN / 2, row.y);
      await expect(page.locator('.fr-sidebar')).toHaveAttribute('data-peek', 'true');
      await expect(page.locator('.coven-agent-copy').nth(1)).toHaveCSS('opacity', '1');
      expect(await listAt(page, AVATAR_COLUMN + 40, row.y)).toBe(true);
      expect((await box(page, '.fr-thread'))?.x).toBe(thread?.x);
      await page.screenshot({ path: testInfo.outputPath('revealed.png') });
      await page.mouse.move(viewport.width - 40, viewport.height / 2);
      await expect(page.locator('.fr-sidebar')).not.toHaveAttribute('data-peek', 'true');

      // Pinned, the list takes its own track and the panels move over.
      await page
        .getByRole('button', { name: 'Pin familiars', exact: true })
        .locator('.coven-rail-pin-icon')
        .click();
      await page.mouse.move(viewport.width - 40, viewport.height / 2);
      await expect(shell).toHaveAttribute('data-sidebar', 'open');
      await expect.poll(async () => (await box(page, '.fr-sidebar'))?.width).toBe(REVEAL);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      const pushed = viewport.tier === 'wide' ? '.fr-inspector' : '.fr-thread';
      await expect
        .poll(async () => (await box(page, pushed))?.x ?? 0)
        .toBeGreaterThanOrEqual(REVEAL);
      for (const face of await avatars(page)) {
        expect(Math.abs(face.x - AVATAR_COLUMN / 2)).toBeLessThanOrEqual(1);
        expect(face.reachable).toBe(true);
      }
      expect(await listAt(page, AVATAR_COLUMN + 40, row.y)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('pinned.png') });
      await page
        .getByRole('button', { name: 'Unpin familiars', exact: true })
        .locator('.coven-rail-pin-icon')
        .click();
      await expect(shell).toHaveAttribute('data-sidebar', 'closed');
    });
  }

  test('reveals the folded list for keyboard focus, and Cmd/Ctrl+K lands in its search', async ({
    page,
  }) => {
    await open(page, 1440, 900);
    // Keyboard only: keep the pointer well clear of the avatar column, which
    // starts at the window's corner where a browser may place it.
    await page.mouse.move(1440 - 40, 450);
    const field = page.getByRole('textbox', { name: 'Message Local familiar' });
    await field.focus();
    await field.press('ControlOrMeta+k');
    const search = page.getByRole('searchbox');
    await expect(search).toBeFocused();
    await expect(search).toHaveCSS('opacity', '1');
    const row = (await avatars(page))[0];
    if (!row) throw new Error('No avatar.');
    expect(await listAt(page, AVATAR_COLUMN + 40, row.y)).toBe(true);
    // Leaving the list folds it again; the pin was never touched.
    await page.keyboard.press('Escape');
    await field.focus();
    await expect(page.locator('.coven-chat')).toHaveAttribute('data-sidebar', 'closed');
    await expect.poll(() => listAt(page, AVATAR_COLUMN + 40, row.y)).toBe(false);
  });

  test('puts the details panel between the avatars and the chat card on desktop', async ({
    page,
  }) => {
    await open(page, 1440, 900);
    const shell = page.locator('.coven-chat');
    await expect(shell).toHaveAttribute('data-inspector', 'open');
    const panel = await box(page, '.fr-inspector');
    const card = await box(page, '.fr-thread');
    if (!panel || !card) throw new Error('Missing the panel or the card.');
    expect(panel.x).toBeGreaterThanOrEqual(AVATAR_COLUMN);
    // The card tucks over the panel by its 12px radius.
    expect(Math.round(panel.right - card.x)).toBe(12);
    // The resize handle stays clear of the card, all of it hittable.
    const handle = page.getByRole('separator', { name: 'Resize inspector' });
    const grip = await handle.boundingBox();
    if (!grip) throw new Error('No resize handle.');
    expect(grip.x + grip.width).toBeLessThanOrEqual(card.x + 0.5);
    await page.getByRole('button', { name: 'Close inspector', exact: true }).click();
    await expect(shell).toHaveAttribute('data-inspector', 'closed');
    await expect.poll(async () => (await box(page, '.fr-thread'))?.x ?? 0).toBeLessThan(80);
    await page.getByRole('button', { name: 'Show inspector', exact: true }).click();
    await expect(shell).toHaveAttribute('data-inspector', 'open');
  });

  test('opens the tablet details drawer beside the avatars, which stay usable', async ({
    page,
  }) => {
    await open(page, 1024, 768);
    const shell = page.locator('.coven-chat');
    await page.getByRole('button', { name: 'Show inspector', exact: true }).click();
    await expect(shell).toHaveAttribute('data-inspector', 'open');
    await expect
      .poll(async () => (await box(page, '.fr-inspector'))?.x ?? 0)
      .toBeGreaterThanOrEqual(AVATAR_COLUMN);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    for (const face of await avatars(page)) expect(face.reachable).toBe(true);
  });

  test('stills the motion for reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, 1280, 800);
    const durations = await page.evaluate(() =>
      ['.fr-sidebar', '.coven-agent-copy', '.fr-thread', '.fr-inspector-inner'].map((selector) => {
        const element = document.querySelector(selector);
        return element ? getComputedStyle(element).transitionDuration : 'missing';
      }),
    );
    for (const duration of durations)
      expect(duration.split(', ').every((d) => d === '0s')).toBe(true);
  });
});

test.describe('layered left rail on a touch screen', () => {
  test.use({ hasTouch: true });

  test('a tap chooses a familiar and never leaves the names open over the chat', async ({
    page,
  }) => {
    await open(page, 1024, 768);
    const faces = await avatars(page);
    const second = faces[1];
    if (!second) throw new Error('No second avatar.');
    await page.touchscreen.tap(second.x, second.y);
    await expect(page.getByRole('textbox', { name: 'Message Familiar 1' })).toBeFocused();
    await expect(page.locator('.fr-sidebar')).not.toHaveAttribute('data-peek', 'true');
    await expect(page.locator('.coven-chat')).toHaveAttribute('data-sidebar', 'closed');
    expect(await listAt(page, AVATAR_COLUMN + 40, second.y)).toBe(false);
  });
});
