import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture, restPointerClear } from './fixtures/runtime';

/**
 * The familiar sidebar (#1238), where only a real engine can answer: what the
 * folded column shows of a long list, and which side everything is on when the
 * window reads right to left. The folding itself is in layered-rail.spec.ts.
 */

const COLUMN = 60;
const REVEAL = 272;
const DRAWER = 340;

type Opening = {
  width?: number;
  height?: number;
  familiars?: number;
  names?: string[];
  rtl?: boolean;
};

async function open(
  page: Page,
  { width = 1440, height = 900, familiars = 5, names, rtl = false }: Opening = {},
) {
  await page.setViewportSize({ width, height });
  await installRuntimeFixture(page, { population: familiars, ...(names ? { names } : {}) });
  // Set once the page is parsed, as an element marked sooner is thrown away, but
  // before Chat draws: turned round later, the list would fold across the window.
  if (rtl) {
    await page.addInitScript(() => {
      document.addEventListener('readystatechange', () => {
        if (document.readyState === 'interactive') document.documentElement.dir = 'rtl';
      });
    });
  }
  await page.goto('/');
  await expect(page.locator('button.coven-agent-row')).toHaveCount(familiars);
  await page.evaluate(() => document.fonts.ready);
  if (rtl) await restPointerClear(page);
}

const sidebar = (page: Page) => page.locator('.fr-sidebar');
const scroller = (page: Page) => page.locator('.fr-conv-scroll');

/** Where each avatar in view is, and whether a click there would reach its row. */
const faces = (page: Page) =>
  page.evaluate(() => {
    const view = document.querySelector('.fr-conv-scroll')?.getBoundingClientRect();
    return [...document.querySelectorAll('.coven-agent-face')]
      .map((face) => {
        const rect = face.getBoundingClientRect();
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        return {
          x,
          y,
          inView: Boolean(view && rect.top >= view.top && rect.bottom <= view.bottom),
          reachable: Boolean(hit && face.closest('button')?.contains(hit)),
        };
      })
      .filter((face) => face.inView);
  });

const listAt = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => Boolean(document.elementFromPoint(px, py)?.closest('.fr-sidebar')), [
    x,
    y,
  ] as const);

test.describe('a list longer than the window', () => {
  test('fades at each end that has more to scroll to, folded or not', async ({ page }) => {
    await open(page, { familiars: 40 });
    const list = scroller(page);
    await expect(list).toHaveAttribute('data-more', 'below');
    await expect(list).not.toHaveCSS('mask-image', 'none');
    await list.evaluate((node) => node.scrollTo(0, 300));
    await expect(list).toHaveAttribute('data-more', 'both');
    await list.evaluate((node) => node.scrollTo(0, node.scrollHeight));
    await expect(list).toHaveAttribute('data-more', 'above');
    // A window tall enough for everyone has nothing to hint at.
    await page.setViewportSize({ width: 1440, height: 2600 });
    await expect(list).not.toHaveAttribute('data-more');
    await expect(list).toHaveCSS('mask-image', 'none');
  });

  test('hides its scrollbar only while it is folded', async ({ page }) => {
    await open(page, { familiars: 40 });
    const list = scroller(page);
    await expect(list).toHaveCSS('scrollbar-width', 'none');
    await page.mouse.move(COLUMN / 2, 300);
    await expect(list).toHaveCSS('scrollbar-width', 'thin');
    await page.mouse.move(900, 300);
    await expect(list).toHaveCSS('scrollbar-width', 'none');
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(list).toHaveCSS('scrollbar-width', 'thin');
  });

  test('says nothing when everyone fits, and keeps up with a search', async ({ page }) => {
    await open(page, { familiars: 40 });
    const list = scroller(page);
    await page.getByRole('searchbox').fill('Familiar 12');
    await expect(page.locator('button.coven-agent-row')).toHaveCount(1);
    await expect(list).not.toHaveAttribute('data-more');
    await page.getByRole('searchbox').fill('');
    await expect(list).toHaveAttribute('data-more', 'below');
  });
});

test.describe('the chosen familiar in a long list', () => {
  /** How far the chosen row is outside the list's view; 0 when all of it shows. */
  const hiddenBy = (page: Page) =>
    page.evaluate(() => {
      const view = document.querySelector('.fr-conv-scroll')?.getBoundingClientRect();
      const row = document
        .querySelector('.coven-agent-row[aria-current="true"]')
        ?.getBoundingClientRect();
      if (!view || !row) throw new Error('No list or no chosen row.');
      return Math.max(0, view.top - row.top, row.bottom - view.bottom);
    });

  test('stays in view while the keyboard steps through, and after a relaunch', async ({ page }) => {
    await open(page, { familiars: 40 });
    for (let step = 1; step <= 20; step++) {
      await page.keyboard.press('ControlOrMeta+BracketRight');
      await expect(page.locator('.coven-agent-row[aria-current="true"]')).toHaveAttribute(
        'aria-label',
        `Familiar ${step}`,
      );
      expect(await hiddenBy(page)).toBe(0);
    }
    await page.reload();
    await expect(page.locator('.coven-agent-row[aria-current="true"]')).toHaveAttribute(
      'aria-label',
      'Familiar 20',
    );
    await expect.poll(() => hiddenBy(page)).toBe(0);
  });

  test('stays in view when the window gets shorter', async ({ page }) => {
    await open(page, { familiars: 40 });
    for (let step = 1; step <= 12; step++) await page.keyboard.press('ControlOrMeta+BracketRight');
    await expect(page.locator('.coven-agent-row[aria-current="true"]')).toHaveAttribute(
      'aria-label',
      'Familiar 12',
    );
    expect(await hiddenBy(page)).toBe(0);
    await page.setViewportSize({ width: 1440, height: 420 });
    await expect.poll(() => hiddenBy(page)).toBe(0);
    // A reader who scrolled it away is left where they are.
    await scroller(page).evaluate((list) => list.scrollTo(0, 1500));
    await page.setViewportSize({ width: 1440, height: 600 });
    await expect.poll(() => hiddenBy(page)).toBeGreaterThan(0);
    expect(await scroller(page).evaluate((list) => list.scrollTop)).toBeGreaterThan(1000);
  });

  test('is in view after a relaunch whose styles come late', async ({ page }) => {
    await open(page, { familiars: 40 });
    for (let step = 1; step <= 20; step++) await page.keyboard.press('ControlOrMeta+BracketRight');
    await expect(page.locator('.coven-agent-row[aria-current="true"]')).toHaveAttribute(
      'aria-label',
      'Familiar 20',
    );
    await page.route('**/*.css', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.continue();
    });
    await page.reload();
    await expect(page.locator('.fr-conv-scroll')).toHaveCSS('overflow-y', 'auto');
    await expect.poll(() => hiddenBy(page)).toBe(0);
  });

  test('is found again once a search ends', async ({ page }) => {
    await open(page, { familiars: 40 });
    await page.getByRole('searchbox').fill('Familiar 33');
    await page.getByRole('searchbox').press('Enter');
    await expect(page.locator('button.coven-agent-row')).toHaveCount(40);
    await expect.poll(() => hiddenBy(page)).toBe(0);
  });

  test('never pulls back a list the reader is scrolling', async ({ page }) => {
    await open(page, { familiars: 40 });
    await scroller(page).evaluate((node) => node.scrollTo(0, 700));
    // A draft re-renders the rows without changing the choice.
    await page.getByRole('textbox', { name: /^Message/ }).fill('Still here');
    await expect(page.locator('.coven-agent-draft')).toHaveCount(1);
    expect(await scroller(page).evaluate((node) => node.scrollTop)).toBe(700);
  });
});

for (const rtl of [false, true]) {
  test(`lines the pin and search glyphs up with the avatars, ${rtl ? 'right to left' : 'left to right'}`, async ({
    page,
  }) => {
    await open(page, { rtl });
    const centre = (await faces(page))[0]?.x ?? 0;
    for (const glyph of ['.coven-rail-pin-icon svg', '.coven-agent-search > svg']) {
      const box = await page.locator(glyph).first().boundingBox();
      if (!box) throw new Error(`No ${glyph}`);
      expect(Math.abs(box.x + box.width / 2 - centre), glyph).toBeLessThanOrEqual(1);
    }
  });
}

test('an avatar sits in the middle of its ring', async ({ page }) => {
  await open(page);
  const off = await page.evaluate(() =>
    [...document.querySelectorAll('.coven-agent-face')].map((face) => {
      const ring = face.getBoundingClientRect();
      const avatar = face.querySelector('.fr-avatar')?.getBoundingClientRect();
      if (!avatar) return [Number.NaN, Number.NaN];
      return [
        avatar.x + avatar.width / 2 - (ring.x + ring.width / 2),
        avatar.y + avatar.height / 2 - (ring.y + ring.height / 2),
      ];
    }),
  );
  expect(off).toEqual(off.map(() => [0, 0]));
});

test('the search glyph is part of the field: pressing it starts a search', async ({ page }) => {
  await open(page);
  const glyph = await page.locator('.coven-agent-search > svg').boundingBox();
  if (!glyph) throw new Error('no search glyph');
  await page.mouse.click(glyph.x + glyph.width / 2, glyph.y + glyph.height / 2);
  await expect(page.getByRole('searchbox', { name: 'Search familiars' })).toBeFocused();
});

test('a long name keeps its beginning, whichever way it reads', async ({ page }) => {
  const names = [
    'أمينة المكتبة الكبرى التي تحفظ كل الرسائل القديمة في الخزانة',
    'Archivist of the Long Winter and Keeper of Unsent Letters',
  ];
  await open(page, { familiars: 2, names });
  const kept = await page.evaluate(() =>
    [...document.querySelectorAll('.fr-conv-title')].map((title) => {
      const first = document.createRange();
      first.setStart(title.firstChild as Node, 0);
      first.setEnd(title.firstChild as Node, 1);
      const letter = first.getBoundingClientRect();
      const box = title.getBoundingClientRect();
      const rtl = getComputedStyle(title).direction === 'rtl';
      return {
        cut: title.scrollWidth > title.clientWidth,
        // The first letter starts at the edge its own script reads from.
        begins: Math.abs(rtl ? box.right - letter.right : letter.left - box.left) < 3,
        rtl,
      };
    }),
  );
  expect(kept).toEqual([
    { cut: true, begins: true, rtl: true },
    { cut: true, begins: true, rtl: false },
  ]);
});

test('the lit search glyph is for the folded list, where the words are out of sight', async ({
  page,
}) => {
  await open(page);
  const glyph = page.locator('.coven-agent-search > svg');
  const plain = await glyph.evaluate((svg) => getComputedStyle(svg).boxShadow);
  await page.getByRole('searchbox').fill('Familiar 1');
  await expect(glyph).toHaveCSS('box-shadow', plain);
  await page.getByRole('textbox', { name: /^Message / }).focus();
  await expect(glyph).not.toHaveCSS('box-shadow', plain);
});

test('Escape puts away a list the keyboard opened, and spares the reply', async ({ page }) => {
  await open(page);
  const message = page.getByRole('textbox', { name: /^Message / });
  await message.fill('Look into this');
  await page.keyboard.press('Enter');
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });
  await expect(stop).toBeVisible();
  await page.keyboard.press('ControlOrMeta+K');
  await page.keyboard.press('ArrowDown');
  const names = page.locator('.coven-agent-copy').first();
  await expect(names).toHaveCSS('opacity', '1');
  await page.keyboard.press('Escape');
  await expect(message).toBeFocused();
  await expect(names).toHaveCSS('opacity', '0');
  await expect(stop).toBeVisible();
});

test('high contrast still shows who is chosen, and a filter left on', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Only Chromium draws forced colours.');
  await page.emulateMedia({ forcedColors: 'active' });
  await open(page);
  const face = (current: string) =>
    page.locator(`.coven-agent-row${current} .coven-agent-face`).first();
  await expect(face('[aria-current="true"]')).toHaveCSS('outline-style', 'solid');
  await expect(face(':not([aria-current])')).toHaveCSS('outline-style', 'none');
  const glyph = page.locator('.coven-agent-search > svg');
  await expect(glyph).toHaveCSS('outline-style', 'none');
  await page.getByRole('searchbox').fill('1');
  await page.getByRole('textbox', { name: /^Message / }).focus();
  await expect(glyph).toHaveCSS('outline-style', 'solid');
});

test('a ready update keeps its dot on whichever settings button shows, in high contrast too', async ({
  page,
  browserName,
}) => {
  await installRuntimeFixture(page, { population: 5 });
  await page.addInitScript(() => {
    type Invoke = (command: string, args?: unknown) => Promise<unknown>;
    const host = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
      .__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    host.invoke = async (command, args) =>
      command === 'updater_check'
        ? { available: true, version: '9.9.9', currentVersion: '0.1.0' }
        : invoke(command, args);
  });
  await page.goto('/');
  const inChat = page.getByRole('button', { name: 'Open settings, update available' });
  await expect(inChat).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect(inChat).toBeHidden();
  const inList = page.getByRole('button', { name: 'Settings, update available', exact: true });
  await expect(inList).toBeVisible();
  if (browserName !== 'chromium') return; // Only Chromium draws forced colours.
  await page.emulateMedia({ forcedColors: 'active' });
  const seen = await inList.evaluate((button) => {
    const probe = document.createElement('i');
    probe.style.cssText = 'forced-color-adjust:none;background:Highlight';
    document.body.append(probe);
    const wanted = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return [getComputedStyle(button, '::after').backgroundColor, wanted];
  });
  expect(seen[0]).toBe(seen[1]);
});

test('high contrast keeps a dot for a run that failed out of sight', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Only Chromium draws forced colours.');
  await page.emulateMedia({ forcedColors: 'active' });
  await open(page);
  await page.getByRole('textbox', { name: /^Message / }).fill('Look into this');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /\(responding\)$/ })).toBeVisible();
  // Stepping from the keyboard leaves the run behind without touching the folded list.
  await page.keyboard.press('ControlOrMeta+BracketRight');
  await page.evaluate(() => window.__covenFixture.fail?.('The harness exited with code 1.'));
  const mark = page.locator('.coven-agent-mark');
  await expect(mark).toHaveCount(1);
  // System colours: the dot takes the highlight, ringed by the window's own ground.
  const colours = await mark.evaluate((dot) => {
    const probe = document.createElement('i');
    probe.style.cssText = 'forced-color-adjust:none;background:Highlight;border-color:Canvas';
    document.body.append(probe);
    const wanted = getComputedStyle(probe);
    const drawn = getComputedStyle(dot);
    const seen = [
      drawn.backgroundColor,
      wanted.backgroundColor,
      drawn.borderTopColor,
      wanted.borderTopColor,
    ];
    probe.remove();
    return seen;
  });
  expect(colours[0]).toBe(colours[1]);
  expect(colours[2]).toBe(colours[3]);
});

test('narrowing the window hands focus from the list to its tab', async ({ page }) => {
  await open(page);
  await page.locator('button.coven-agent-row').nth(2).focus();
  await page.setViewportSize({ width: 480, height: 520 });
  await expect(page.getByRole('button', { name: 'Show familiars', exact: true })).toBeFocused();
});

test('widening the window leaves the cursor in the search, and the list out', async ({ page }) => {
  await open(page, { width: 600, height: 620 });
  await page.getByRole('textbox', { name: /^Message / }).focus();
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('familiar');
  await page.setViewportSize({ width: 1180, height: 780 });
  await expect(page.getByRole('button', { name: 'Pin familiars' })).toBeVisible();
  await page.keyboard.type(' 3');
  await expect(page.getByRole('searchbox', { name: 'Search familiars' })).toHaveValue('familiar 3');
  await expect(page.locator('button.coven-agent-row')).toHaveCount(1);
  await expect.poll(() => listAt(page, 200, 130)).toBe(true);
  await expect(page.getByRole('textbox', { name: /^Message / })).toHaveValue('');
});

test('a pinned list shows it by the turn of its pin, not by colour alone', async ({ page }) => {
  await open(page);
  const pin = page.locator('.coven-rail-pin-state > svg');
  await expect(pin).toHaveCSS('rotate', 'none');
  await expect(pin).toHaveCSS('transition-property', 'rotate');
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect(pin).toHaveCSS('rotate', '-45deg');
});

test('reduced motion holds the avatars still under the pointer', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const face = page.locator('.coven-agent-face').nth(1);
  const at = (await faces(page))[1];
  await page.mouse.move(at?.x ?? 0, at?.y ?? 0);
  await expect(sidebar(page)).toHaveAttribute('data-peek', 'true');
  await expect(face).toHaveCSS('transform', 'none');
  await page.mouse.down();
  await expect(face).toHaveCSS('transform', 'none');
  await page.mouse.up();
});

test('a drawer opens at the top, where news is, or as far down as the chosen familiar', async ({
  page,
}) => {
  await open(page, { width: 480, height: 520, familiars: 40 });
  const tab = page.getByRole('button', { name: 'Show familiars', exact: true });
  const close = page.getByRole('button', { name: 'Hide familiars' });
  const top = () => scroller(page).evaluate((list) => list.scrollTop);
  await tab.click();
  await scroller(page).evaluate((list) => list.scrollTo(0, 900));
  await close.click();
  await tab.click();
  await expect.poll(top).toBe(0);
  await page.locator('button.coven-agent-row').nth(20).click();
  await tab.click();
  const chosen = page.locator('.coven-agent-row[aria-current="true"]');
  await expect(chosen).toBeInViewport({ ratio: 1 });
  expect(await top()).toBeGreaterThan(0);
});

test('one Escape from the list reaches the message box past an open details drawer', async ({
  page,
}) => {
  await open(page, { width: 1000, height: 780 });
  await page.getByRole('button', { name: 'Show inspector' }).click();
  const details = page.locator('.fr-inspector');
  await expect(details).not.toHaveAttribute('aria-hidden', 'true');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('searchbox', { name: 'Search familiars' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(details).toHaveAttribute('aria-hidden', 'true');
  await expect(page.getByRole('textbox', { name: /^Message / })).toBeFocused();
  await expect.poll(() => listAt(page, 200, 300)).toBe(false);
});

test('a drawer closed by clicking beside it hands focus to its tab', async ({ page }) => {
  await open(page, { width: 480, height: 520 });
  const tab = page.getByRole('button', { name: 'Show familiars', exact: true });
  await tab.click();
  await expect(page.getByRole('button', { name: 'Hide familiars' })).toBeFocused();
  await page.locator('.coven-scrim').click({ position: { x: 450, y: 300 } });
  await expect(tab).toBeFocused();
});

test.describe('right to left', () => {
  test('keeps the folded column on the right, every avatar centred and reachable', async ({
    page,
  }) => {
    await open(page, { rtl: true });
    const seen = await faces(page);
    expect(seen).toHaveLength(5);
    for (const face of seen) {
      expect(Math.abs(face.x - (1440 - COLUMN / 2))).toBeLessThanOrEqual(1);
      expect(face.reachable).toBe(true);
    }
    expect(await listAt(page, 1440 - COLUMN - 40, seen[1]?.y ?? 0)).toBe(false);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
  });

  test('reveals towards the chat, and pins on its own side', async ({ page }) => {
    await open(page, { rtl: true });
    const y = (await faces(page))[1]?.y ?? 0;
    await page.mouse.move(1440 - COLUMN / 2, y);
    await expect(sidebar(page)).toHaveAttribute('data-peek', 'true');
    await expect(page.locator('.coven-agent-copy').nth(1)).toHaveCSS('opacity', '1');
    await expect.poll(() => listAt(page, 1440 - COLUMN - 40, y)).toBe(true);
    await page.getByRole('button', { name: 'Pin familiars', exact: true }).click();
    await restPointerClear(page);
    await expect.poll(async () => (await sidebar(page).boundingBox())?.width).toBe(REVEAL);
    await expect.poll(async () => (await sidebar(page).boundingBox())?.x).toBe(1440 - REVEAL);
    for (const face of await faces(page)) expect(face.reachable).toBe(true);
  });

  test('slides the compact drawer in from the right', async ({ page }) => {
    await open(page, { width: 480, height: 520, rtl: true });
    await page.getByRole('button', { name: 'Show familiars', exact: true }).click();
    await expect
      .poll(async () => Math.round((await sidebar(page).boundingBox())?.x ?? -1))
      .toBe(480 - DRAWER);
  });

  test('opens the details on the other side from the familiars', async ({ page }) => {
    const details = page.locator('.fr-inspector');
    const show = page.getByRole('button', { name: 'Show inspector', exact: true }).first();
    await open(page, { width: 480, height: 520, rtl: true });
    await show.click();
    await expect.poll(async () => Math.round((await details.boundingBox())?.x ?? -1)).toBe(0);
    await page.keyboard.press('Escape');
    // Beside the avatars, as in a left-to-right window, and never over them.
    await page.setViewportSize({ width: 960, height: 700 });
    await show.click();
    await expect
      .poll(async () => {
        const box = await details.boundingBox();
        return box ? Math.round(box.x + box.width) : -1;
      })
      .toBe(960 - COLUMN - 8);
  });
});

test.describe('by touch', () => {
  test.use({ hasTouch: true });

  test('a tap chooses without opening the list, and the search and the pin open it', async ({
    page,
  }) => {
    await open(page, { width: 1180, height: 780, familiars: 40 });
    const chosen = page.locator('.coven-agent-row[aria-current="true"]');
    const tap = (x: number, y: number) => page.touchscreen.tap(x, y);
    const second = (await faces(page))[1];
    if (!second) throw new Error('No second avatar in view.');
    await tap(second.x, second.y);
    await expect(chosen).toHaveAttribute('aria-label', 'Familiar 1');
    // Long enough for a resting mouse to have revealed it.
    await page.waitForTimeout(400);
    await expect.poll(() => listAt(page, 200, second.y)).toBe(false);

    // The glyph opens the list; a name in it is chosen, and the list goes.
    const glyph = await page.locator('.coven-agent-search > svg').boundingBox();
    if (!glyph) throw new Error('No search glyph.');
    await tap(glyph.x + 7, glyph.y + 7);
    await expect(page.getByRole('searchbox', { name: 'Search familiars' })).toBeFocused();
    await expect.poll(() => listAt(page, 200, second.y)).toBe(true);
    await tap(150, second.y + 57);
    await expect(chosen).toHaveAttribute('aria-label', 'Familiar 2');
    await expect.poll(() => listAt(page, 200, second.y)).toBe(false);

    // Pinned, it stays out while familiars are chosen from it.
    await tap(COLUMN / 2, 30);
    await expect.poll(() => listAt(page, 200, second.y)).toBe(true);
    await tap(150, second.y);
    await expect(chosen).toHaveAttribute('aria-label', 'Familiar 1');
    await expect.poll(() => listAt(page, 200, second.y)).toBe(true);
  });
});

test('checking for familiars keeps the keyboard where it is, and then on the first one found', async ({
  page,
}) => {
  await open(page, { familiars: 0 });
  // Coven takes its time, and only the second check finds anybody.
  await page.evaluate(() => {
    type Invoke = (command: string, args?: unknown, options?: unknown) => Promise<unknown>;
    const host = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
      .__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    let asked = 0;
    host.invoke = async (command, args, options) => {
      const answer = await invoke(command, args, options);
      if (command !== 'coven_runtime_familiars') return answer;
      asked += 1;
      await new Promise((resolve) => setTimeout(resolve, 400));
      return asked > 1 ? [{ id: 'zed', name: 'Zed', displayName: 'Zed' }] : answer;
    };
  });
  // Its words change while Chat is out of touch with Coven; the button doesn't.
  const check = page.locator('.fr-sidebar-empty').getByRole('button');
  await check.focus();
  await page.keyboard.press('Enter');
  await expect(check).toHaveAttribute('aria-disabled', 'true');
  await expect(check).not.toHaveAttribute('aria-disabled');
  await expect(check).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sidebar(page).getByRole('button', { name: 'Zed' })).toBeFocused();
});
