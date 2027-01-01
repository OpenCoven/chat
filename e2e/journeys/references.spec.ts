import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, sends, watchConsole } from './journey';

// Journey 5: one message that refers to another familiar and two projects,
// built with the Add context picker and inline completion, with a dismissed
// suggestion and ordinary text left alone. The recipient never changes and
// nothing is sent until Send.
// README: "Referring to familiars and projects".
test('references: build a message with familiar and project references, then send it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page, { population: 2, orders: ['supreme', 'weaver'] });
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  const local = page.locator('.coven-agent-row', { hasText: 'Local familiar' });
  const familiarRef = '@{Familiar 1} (id: "fixture-familiar-1") ';
  const workspaceRef = '#{workspace} (path: "/fixture/workspace") ';
  const libraryRef = '#{workspace} (path: "/fixture/projects/library/workspace") ';

  await test.step('Add context inserts a familiar reference at the cursor', async () => {
    await page.goto('/');
    await expect(composer).toBeEnabled();
    await composer.fill('Plan the redesign with ');
    await page.getByRole('button', { name: 'Add context', exact: true }).click();
    const search = page.getByRole('combobox', { name: 'Search familiars and workspaces' });
    for (const tile of ['supreme', 'weaver']) {
      const selector = `img[src="/familiar-orders/${tile}.webp"]`;
      for (const surface of ['.coven-agent-row', '[role=option]']) {
        const image = page.locator(`${surface} ${selector}`);
        await expect(image).toBeVisible();
        await expect
          .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
          .toBeGreaterThan(0);
      }
    }
    await search.fill('@Familiar 1');
    await search.press('Enter');
    await expect(composer).toHaveValue(`Plan the redesign with ${familiarRef}`);
    await expect(composer).toBeFocused();
  });

  await test.step('Add context offers only this familiar’s declared projects, by path', async () => {
    await page.getByRole('button', { name: 'Add context', exact: true }).click();
    const search = page.getByRole('combobox', { name: 'Search familiars and workspaces' });
    await search.fill('#workspace');
    await expect(page.getByRole('option')).toHaveCount(3);
    await expect(
      page.getByRole('option', { name: 'workspace /fixture/workspace', exact: true }),
    ).toContainText('Write access');
    await page.getByRole('option', { name: 'workspace /fixture/workspace', exact: true }).click();
    await expect(composer).toHaveValue(`Plan the redesign with ${familiarRef}${workspaceRef}`);
  });

  await test.step('Inline, a dismissed suggestion and an email address stay plain text', async () => {
    await composer.press('End');
    await composer.pressSequentially('and cc @Fam');
    await expect(page.getByRole('option').first()).toBeVisible();
    await composer.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await composer.pressSequentially(' at team@example.com ');
    await expect(page.getByRole('listbox')).toHaveCount(0);
  });

  await test.step('Inline completion with Tab adds a read-only project', async () => {
    await composer.pressSequentially('using #library');
    await expect(page.getByRole('option')).toHaveCount(1);
    await expect(page.getByRole('option')).toContainText('Read-only access');
    await composer.press('Tab');
    await expect(composer).toBeFocused();
  });

  const message = `Plan the redesign with ${familiarRef}${workspaceRef}and cc @Fam at team@example.com using ${libraryRef}`;

  await test.step('Nothing was sent and the recipient never changed', async () => {
    await expect(composer).toHaveValue(message);
    expect(await sends(page)).toHaveLength(0);
    await expect(local).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('textbox', { name: 'Message Familiar 1' })).toHaveCount(0);
  });

  await test.step('Send delivers the references as text, to the same familiar', async () => {
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
    const inputs = await sends(page);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ familiarId: 'fixture-familiar', prompt: message });
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
    await expect(page.locator('.fr-bubble--user').last()).toContainText('team@example.com');
    // The familiar it mentions has no chat: a reference neither delegates nor switches.
    await expect(page.locator('.coven-agent-row', { hasText: 'Familiar 1' })).toContainText(
      'Start a conversation',
    );
  });

  await test.step('The other familiar is offered only its own projects', async () => {
    await page
      .locator('.coven-agent-row', { hasText: 'Familiar 1' })
      .locator('.coven-agent-face')
      .click();
    const other = page.getByRole('textbox', { name: 'Message Familiar 1' });
    await other.fill('#');
    await expect(page.getByRole('option')).toHaveCount(1);
    await expect(page.getByRole('option')).toContainText('/fixture/private/1');
    await other.press('Escape');
    await other.fill('');
  });

  await endJourney(page, problems, [message, 'team@example.com']);
});
