import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('a failed phone turn replaces the desktop result in Activity and the live region', async ({
  page,
}) => {
  await installRuntimeFixture(page, { reply: 'Desktop reply' });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('First turn');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  const announcements = page.getByLabel('Run announcements');
  await expect(announcements).toContainText('Local familiar: Replied in');
  await page.evaluate(() =>
    window.__covenFixture.pushPhone?.({
      familiarId: 'fixture-familiar',
      runId: 'phone-1',
      status: 'running',
    }),
  );
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
  await page.evaluate(() =>
    window.__covenFixture.pushPhone?.({
      familiarId: 'fixture-familiar',
      runId: 'phone-1',
      status: 'failed',
      error: 'Phone turn interrupted',
    }),
  );
  await expect(announcements).toHaveText('Local familiar: iPhone run failed');
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  const activity = page.getByRole('region', { name: 'Activity' });
  await expect(activity).toContainText('iPhone run failed');
  await expect(activity).not.toContainText('Replied in');
});

test('a stopped background phone run does not announce an earlier unread reply again', async ({
  page,
}) => {
  await installRuntimeFixture(page, { population: 2 });
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  const announcements = page.getByLabel('Run announcements');
  const background = async (runId: string, status: 'running' | 'completed' | 'stopped') => {
    await page.evaluate(
      ({ runId, status }) =>
        window.__covenFixture.pushPhone?.({ familiarId: 'fixture-familiar-1', runId, status }),
      { runId, status },
    );
  };
  await background('one', 'running');
  await expect(page.getByRole('button', { name: 'Familiar 1 (responding)' })).toBeVisible();
  await background('one', 'completed');
  await expect(announcements).toHaveText('Familiar 1 replied in another chat');
  await background('two', 'running');
  await expect(page.getByRole('button', { name: 'Familiar 1 (responding)' })).toBeVisible();
  await background('two', 'stopped');
  await expect(announcements).toHaveText("Familiar 1's run stopped in another chat");
  await page.getByRole('button', { name: 'Familiar 1 (new reply)' }).press('Enter');
  await expect(page.getByRole('textbox', { name: 'Message Familiar 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Activity' })).toContainText('iPhone run stopped');
});
