import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, sends, watchConsole } from './journey';

// Journey 16: handing work to another familiar (#782). The person writes the
// brief, reviews the exact text, and brings the reply back themselves.
// README: "Handing off to another familiar", "While a run is going".
test('handing off: review, send, bring the reply back, and find it after a restart', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page, { population: 2, reply: 'The budget holds at 40.' });
  const row = (name: string) =>
    page.locator('.coven-agent-row', { hasText: name }).locator('.coven-agent-face');
  const composer = (name: string) => page.getByRole('textbox', { name: `Message ${name}` });
  const dialog = page.getByRole('dialog');
  const handOff = page.getByRole('button', { name: 'Hand off…', exact: true });
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });
  const handoffs = page.getByRole('list', { name: 'Handoffs' });

  await test.step('The brief starts as the draft, and Back and Cancel send nothing', async () => {
    await page.goto('/');
    await expect(composer('Local familiar')).toBeEnabled();
    await composer('Local familiar').fill('Check the budget.');
    await handOff.click();
    await expect(
      dialog.getByRole('heading', { name: 'Hand off from Local familiar' }),
    ).toBeVisible();
    await expect(dialog.getByRole('radio')).toHaveCount(1);
    await expect(dialog.getByRole('button', { name: 'Review handoff' })).toBeDisabled();
    await dialog.getByRole('radio', { name: /Familiar 1/ }).check();
    await expect(dialog.getByRole('textbox', { name: 'Brief' })).toHaveValue('Check the budget.');
    await dialog.getByRole('button', { name: 'Review handoff' }).click();
    await dialog.getByRole('button', { name: 'Back' }).click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(composer('Local familiar')).toBeFocused();
    expect(await sends(page)).toHaveLength(0);
  });

  await test.step('The review shows exactly what is sent', async () => {
    await handOff.click();
    await dialog.getByRole('radio', { name: /Familiar 1/ }).check();
    await dialog.getByRole('textbox', { name: 'Brief' }).fill('Check the budget for June.');
    await dialog.getByRole('button', { name: 'Review handoff' }).click();
    await expect(dialog.locator('pre')).toHaveText(
      'Handoff from Local familiar (fixture-familiar):\n\nCheck the budget for June.',
    );
    await dialog.getByRole('button', { name: 'Send handoff' }).click();
  });

  await test.step('The receiver’s chat opens, runs it, and names the sender', async () => {
    await expect(page).toHaveTitle(/Familiar 1/);
    await expect(dialog).toHaveCount(0);
    await expect(stop).toBeVisible();
    await expect(page.getByText('Handoff from Local familiar', { exact: true })).toBeVisible();
    // Chat runs one turn at a time, so nothing else can be handed off yet.
    await expect(handOff).toBeDisabled();
    await page.getByRole('button', { name: 'Handoffs', exact: true }).click();
    await expect(handoffs.getByText('Familiar 1 is working on it')).toBeVisible();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(stop).toHaveCount(0);
    const inputs = await sends(page);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      familiarId: 'fixture-familiar-1',
      prompt: 'Check the budget for June.',
      handoff: { fromFamiliarId: 'fixture-familiar' },
    });
  });

  await test.step('Back in the sender’s chat, the draft waited and nothing was sent', async () => {
    // The open Handoffs tab offers the same button; this is the one on the message.
    await page
      .locator('.coven-handoff-from')
      .getByRole('button', { name: 'Open Local familiar’s chat' })
      .click();
    await expect(composer('Local familiar')).toHaveValue('Check the budget.');
    await page.getByRole('button', { name: 'Handoffs', exact: true }).click();
    await expect(handoffs.getByText('Familiar 1 finished')).toBeVisible();
    await expect(handoffs.getByText('The budget holds at 40.')).toBeVisible();
    // The card's text keeps clear of its edge.
    const inset = await handoffs.getByRole('listitem').evaluate((card) => {
      const title = card.querySelector('.coven-handoff-item-title');
      if (!title) throw new Error('The handoff has no title.');
      return title.getBoundingClientRect().left - card.getBoundingClientRect().left;
    });
    expect(inset).toBeGreaterThanOrEqual(12);
    await handoffs.getByRole('button', { name: 'Add result to message' }).click();
    await expect(composer('Local familiar')).toHaveValue(
      /Check the budget\.[\s\S]*> The budget holds at 40\./,
    );
    expect(await sends(page)).toHaveLength(1);
  });

  await test.step('After a restart both chats still show it', async () => {
    await page.reload();
    await expect(composer('Local familiar')).toBeEnabled();
    await page.getByRole('button', { name: 'Handoffs', exact: true }).click();
    await expect(handoffs.getByText('To Familiar 1')).toBeVisible();
    await row('Familiar 1').click();
    await expect(page.getByText('Handoff from Local familiar', { exact: true })).toBeVisible();
    await expect(handoffs.getByText('From Local familiar')).toBeVisible();
    // The receiver's own reply is already in this chat, so there is nothing to bring back.
    await expect(handoffs.getByRole('button', { name: 'Add result to message' })).toHaveCount(0);
  });

  await test.step('Records Chat can’t read say so, and Try again reads them again', async () => {
    await page.evaluate(() => {
      window.__fixtureHandoffsUnreadable = true;
    });
    await row('Local familiar').click();
    const alert = page.getByRole('alert').filter({ hasText: 'Chat couldn' });
    await expect(alert).toContainText('this list may be missing some');
    await page.evaluate(() => {
      window.__fixtureHandoffsUnreadable = false;
    });
    await alert.getByRole('button', { name: 'Try again' }).click();
    await expect(handoffs.getByText('To Familiar 1')).toBeVisible();
  });

  await test.step('In the smallest window the dialog fits and its controls are reachable', async () => {
    await page.setViewportSize({ width: 480, height: 520 });
    await composer('Local familiar').fill('Small window brief.');
    await handOff.click();
    await dialog.getByRole('radio', { name: /Familiar 1/ }).check();
    const review = dialog.getByRole('button', { name: 'Review handoff' });
    await expect(review).toBeInViewport({ ratio: 1 });
    const box = await dialog.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 480).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(composer('Local familiar')).toHaveValue('Small window brief.');
  });

  await endJourney(page, problems, [
    'Check the budget.',
    'Check the budget for June.',
    'The budget holds at 40.',
    'Small window brief.',
  ]);
});

test('a long recipient list keeps the brief in view and Back returns to the choice', async ({
  page,
}) => {
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page, { population: 12 });
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Draft for eleven');
  await page.getByRole('button', { name: 'Hand off…', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const choice = dialog.getByRole('radio').last();
  await expect(dialog.getByRole('textbox', { name: 'Brief' })).toBeInViewport({ ratio: 0.9 });
  await choice.check();
  await dialog.getByRole('button', { name: 'Review handoff' }).click();
  await dialog.getByRole('button', { name: 'Back' }).click();
  await expect(choice).toBeFocused();
  await expect(choice).toBeChecked();
  await page.keyboard.press('Escape');
  expect(await sends(page)).toHaveLength(0);
  await endJourney(page, problems, ['Draft for eleven']);
});
