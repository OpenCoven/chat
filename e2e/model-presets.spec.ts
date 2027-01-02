import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

const gptModels = ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'];
const claudeModels = [
  'claude-fable-5-2',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
];
const covenCodeAgyModels = [
  'antigravity/gemini-4-neon-xhigh',
  'antigravity/gemini-4-neon-high',
  'antigravity/gemini-4-carbon-high',
  'antigravity/gemini-helium-high',
  'antigravity/gemini-4-hydrogen-high',
  'antigravity/gemini-pro-orchestrator-neon',
  'antigravity/gemini-pro-orchestrator',
];
const agyModels = [
  'gemini-4-neon-xhigh',
  'gemini-4-neon-high',
  'gemini-4-neon-medium',
  'gemini-4-neon-low',
  'gemini-4-carbon-high',
  'gemini-4-carbon-medium',
  'gemini-4-carbon-low',
  'gemini-helium-xhigh',
  'gemini-helium-high',
  'gemini-helium-medium',
  'gemini-helium-low',
  'gemini-4-hydrogen-xhigh',
  'gemini-4-hydrogen-high',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-low',
  'gemini-pro-orchestrator-neon',
  'gemini-pro-orchestrator',
];

for (const harness of ['coven-code', 'codex', 'claude', 'agy']) {
  test(`${harness} model presets reach the send boundary with the correct IDs`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await installRuntimeFixture(page);
    await page.addInitScript((harness) => {
      localStorage.setItem('opencoven.chat.preferences.v1', JSON.stringify({ harness }));
    }, harness);
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    const picker = dialog.getByRole('combobox', { name: 'Model', exact: true });
    const expected =
      harness === 'coven-code'
        ? [...gptModels.map((id) => `codex/${id}`), ...claudeModels, ...covenCodeAgyModels]
        : harness === 'codex'
          ? gptModels
          : harness === 'claude'
            ? claudeModels
            : agyModels;
    const selections: readonly string[] =
      harness === 'coven-code'
        ? ['codex/gpt-6.1-sol', 'claude-fable-5-2', 'antigravity/gemini-4-neon-high']
        : harness === 'codex'
          ? expected.slice(2, 3)
          : harness === 'claude'
            ? expected.slice(0, 1)
            : ['gemini-4-neon-high', 'gemini-pro-orchestrator-neon'];
    for (const [index, id] of selections.entries()) {
      await page.getByRole('button', { name: 'Open settings', exact: true }).click();
      await dialog.getByRole('button', { name: 'Model', exact: true }).click();
      expect(
        await picker
          .locator('optgroup option')
          .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
      ).toEqual(expected);
      await picker.selectOption(id);
      await expect(picker).toHaveValue(id);
      await expect(picker).toBeInViewport();
      if (id.includes('sol') || id.includes('fable') || harness !== 'coven-code') {
        await page.screenshot({
          path: testInfo.outputPath(`${harness}-${id.replaceAll('/', '-')}.png`),
        });
      }
      await dialog.getByRole('button', { name: 'Close settings' }).click();
      await expect(composer).toBeEnabled();
      await composer.fill(`Use ${id}`);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect
        .poll(() => page.evaluate(() => window.__covenFixture.inputs?.at(-1)))
        .toMatchObject({ model: id });
      if (harness !== 'coven-code') {
        const lastInput = await page.evaluate(() => window.__covenFixture.inputs?.at(-1));
        if (index === 0) {
          expect(lastInput).toMatchObject({ harness });
        } else {
          expect(lastInput).not.toHaveProperty('harness');
        }
      }
      await page.evaluate(() => window.__covenFixture.finish?.());
      await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
    }
  });
}

test('legacy and custom model IDs survive Settings and relaunch; Engine default omits the ID', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page);
  await page.addInitScript(() => {
    const key = 'opencoven.chat.preferences.v1';
    if (!localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify({ model: 'openai/gpt-5.5' }));
  });
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const picker = dialog.getByRole('combobox', { name: 'Model', exact: true });
  const custom = dialog.getByRole('textbox', { name: 'Custom model ID' });
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  for (const id of ['openai/gpt-5.5', 'provider/my-custom-model']) {
    await page.getByRole('button', { name: 'Open settings', exact: true }).click();
    await dialog.getByRole('button', { name: 'Model', exact: true }).click();
    await expect(picker).toHaveValue(':custom');
    await expect(custom).toHaveValue(id);
    await custom.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`custom-${id.replaceAll('/', '-')}.png`) });
    await dialog.getByRole('button', { name: 'Close settings' }).click();
    await expect(composer).toBeEnabled();
    await composer.fill('Keep the saved model');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => window.__covenFixture.inputs?.at(-1)))
      .toMatchObject({ model: id });
    await page.getByRole('button', { name: 'Open settings', exact: true }).click();
    await dialog.getByRole('button', { name: 'Model', exact: true }).click();
    await custom.fill('provider/my-custom-model');
    await page.reload();
  }
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  await dialog.getByRole('button', { name: 'Model', exact: true }).click();
  await picker.selectOption('');
  await expect(picker).toHaveValue('');
  await expect(custom).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await expect(composer).toBeEnabled();
  await composer.fill('Use the engine default');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__covenFixture.inputs?.length)).toBe(3);
  expect(await page.evaluate(() => window.__covenFixture.inputs?.at(-1))).not.toHaveProperty(
    'model',
  );
});

test('a long custom ID cannot silently select its first 200 characters', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'Model', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Model', exact: true }).selectOption(':custom');
  const custom = dialog.getByRole('textbox', { name: 'Custom model ID' });
  const limit = 'm'.repeat(200);
  await custom.focus();
  await page.keyboard.insertText(`${limit}x`);
  await expect(custom).toHaveValue(`${limit}x`);
  await expect(custom).toHaveAccessibleDescription(/200 characters/);
  await expect(custom).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByText(/Use at most 200 characters/)).toBeInViewport({ ratio: 1 });
  await expect(custom).toBeFocused();
  await expect(custom).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath('long-model.png') });
  const close = dialog.getByRole('button', { name: 'Close settings' });
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const prompt = 'Use the corrected ID';
  await close.click();
  await composer.fill(prompt);
  await send.click();
  await expect(page.getByRole('alert')).toContainText('The model in Settings › Model');
  await expect(composer).toHaveValue(prompt);
  expect(await page.evaluate(() => window.__covenFixture.inputs)).toEqual([]);

  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  await dialog.getByRole('button', { name: 'Model', exact: true }).click();
  await expect(custom).toHaveValue(`${limit}x`);
  await custom.focus();
  await custom.evaluate((field: HTMLInputElement) =>
    field.setSelectionRange(field.value.length, field.value.length),
  );
  await custom.press('Backspace');
  await expect(custom).toHaveValue(limit);
  await expect(custom).not.toHaveAttribute('aria-invalid', 'true');
  await close.click();
  await expect(composer).toHaveValue(prompt);
  await send.click();
  await expect
    .poll(() => page.evaluate(() => window.__covenFixture.inputs))
    .toMatchObject([{ model: limit, prompt }]);
});
