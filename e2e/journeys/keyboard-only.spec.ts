import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, sends, settingsClosed, tab, watchConsole } from './journey';

/**
 * Whether the control Tab reached shows focus: its outline or ring (or, for a
 * field inside a framed box, the box's, via :focus-within) differs from the
 * same control unfocused. Focus goes back to it afterwards, so the next Tab
 * continues from there.
 */
async function focusShows(page: Page) {
  return page.evaluate(async () => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return { label: 'body', shows: true };
    const shown = (
      element.matches('input, textarea')
        ? (element.closest('[data-slot="composer"], .coven-agent-search, .coven-find') ?? element)
        : element
    ) as HTMLElement;
    const look = () => {
      const style = getComputedStyle(shown);
      return `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor} | ${style.boxShadow} | ${style.borderColor}`;
    };
    // A ring may fade in or out. Reading the style starts any transition;
    // the look that counts is the one after it has finished.
    const settled = async () => {
      look();
      while (document.getAnimations().some((animation) => animation.playState === 'running')) {
        await new Promise(requestAnimationFrame);
      }
      return look();
    };
    const focused = await settled();
    element.blur();
    const unfocused = await settled();
    element.focus();
    const label =
      element.getAttribute('aria-label') ||
      element.textContent?.trim().slice(0, 30) ||
      element.tagName.toLowerCase();
    return { label, shows: focused !== unfocused };
  });
}

for (const colorScheme of ['dark', 'light'] as const) {
  // Journey 9: a whole session without a pointer. Every key used is one the
  // README documents; nothing here clicks.
  // README: "Keyboard shortcuts", "While a run is going", "Persistent familiar chats".
  test(`keyboard only: write, send, stop, move between familiars and settings (${colorScheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    const problems = watchConsole(page);
    await installRuntimeFixture(page, { population: 2 });
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    const otherComposer = page.getByRole('textbox', { name: 'Message Familiar 1' });
    const stop = page.getByRole('button', { name: 'Stop run', exact: true });
    const shell = page.locator('.coven-chat');

    await test.step('Typing with nothing focused starts a message with that letter', async () => {
      await page.goto('/');
      await expect(composer).toBeEnabled();
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.type('Hello there');
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('Hello there');
    });

    await test.step('Enter sends; Escape stops; focus and text come back', async () => {
      await page.keyboard.press('Enter');
      await expect(stop).toBeVisible();
      await expect(composer).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(stop).toHaveCount(0);
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('Hello there');
    });

    await test.step('Send again and let the reply finish, still in the composer', async () => {
      await page.keyboard.press('Enter');
      await expect(stop).toBeVisible();
      await page.evaluate(() => window.__covenFixture.finish?.());
      await expect(stop).toHaveCount(0);
      await expect(composer).toBeFocused();
      await expect(page.getByText('Hello there', { exact: true }).last()).toBeVisible();
    });

    await test.step('Rail shortcuts pin the list and toggle the inspector without losing the draft', async () => {
      await page.keyboard.type('Draft kept through shortcuts');
      // The familiar list starts folded to its avatars; Cmd+\ pins it open.
      await expect(shell).toHaveAttribute('data-sidebar', 'closed');
      await page.keyboard.press('ControlOrMeta+Backslash');
      await expect(shell).toHaveAttribute('data-sidebar', 'open');
      await page.keyboard.press('ControlOrMeta+Shift+Backslash');
      await expect(shell).toHaveAttribute('data-inspector', 'closed');
      await page.keyboard.press('ControlOrMeta+Backslash');
      await expect(shell).toHaveAttribute('data-sidebar', 'closed');
      await page.keyboard.press('ControlOrMeta+Shift+Backslash');
      await expect(shell).toHaveAttribute('data-inspector', 'open');
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('Draft kept through shortcuts');
    });

    await test.step('Settings opens and closes from the keyboard, returning focus', async () => {
      await page.keyboard.press('ControlOrMeta+Comma');
      const settings = page.getByRole('dialog', { name: 'Settings' });
      await expect(settings).toBeVisible();
      await page.keyboard.press('Escape');
      await settingsClosed(page);
      await expect(composer).toBeFocused();
      // Escape in the dialog closed the dialog and nothing else.
      await expect(composer).toHaveValue('Draft kept through shortcuts');
    });

    await test.step('Stepping between familiars carries each one’s own draft', async () => {
      await page.keyboard.press('ControlOrMeta+BracketRight');
      await expect(otherComposer).toBeFocused();
      await expect(otherComposer).toHaveValue('');
      await page.keyboard.type('Second familiar, by keyboard');
      await page.keyboard.press('ControlOrMeta+BracketLeft');
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('Draft kept through shortcuts');
      await page.keyboard.press('ControlOrMeta+BracketRight');
      await expect(otherComposer).toHaveValue('Second familiar, by keyboard');
    });

    await test.step('Familiar search finds a familiar and lands in its composer', async () => {
      await page.keyboard.press('ControlOrMeta+K');
      await expect(page.getByRole('searchbox', { name: 'Search familiars' })).toBeFocused();
      await page.keyboard.type('Familiar 1');
      await page.keyboard.press('Enter');
      await expect(otherComposer).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(stop).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(stop).toHaveCount(0);
      await expect(otherComposer).toBeFocused();
      await expect(otherComposer).toHaveValue('Second familiar, by keyboard');
      // The choice ended the search, so stepping walks the whole list again.
      await expect(page.locator('.coven-agent-row')).toHaveCount(2);
      await page.keyboard.press('ControlOrMeta+BracketLeft');
      await expect(composer).toBeFocused();
      await page.keyboard.press('ControlOrMeta+BracketRight');
      await expect(otherComposer).toBeFocused();
      // Escape in the search box clears a filter nobody chose from.
      await page.keyboard.press('ControlOrMeta+K');
      await page.keyboard.type('Familiar 1');
      await expect(page.locator('.coven-agent-row')).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(page.locator('.coven-agent-row')).toHaveCount(2);
    });

    await test.step('Every stop on the way through the window shows focus', async () => {
      await otherComposer.focus();
      const hidden: string[] = [];
      for (let stop = 0; stop < 30; stop++) {
        await tab(page);
        const focus = await focusShows(page);
        if (!focus.shows) hidden.push(focus.label);
      }
      expect(hidden).toEqual([]);
    });

    await test.step('Every send went where the keyboard sent it', async () => {
      const inputs = await sends(page);
      expect(inputs.map((input) => [input.familiarId, input.prompt])).toEqual([
        ['fixture-familiar', 'Hello there'],
        ['fixture-familiar', 'Hello there'],
        ['fixture-familiar-1', 'Second familiar, by keyboard'],
      ]);
    });

    await endJourney(page, problems, [
      'Hello there',
      'Draft kept through shortcuts',
      'Second familiar, by keyboard',
    ]);
  });
}
