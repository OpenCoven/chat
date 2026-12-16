import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, watchConsole } from './journey';

// Identifiers in the shapes src/lib/missions.ts accepts; anything else is
// dropped there as an invalid answer.
const ROOT = `familiar:${'a'.repeat(32)}`;
const REVISION = `familiar-revision:${'a'.repeat(32)}:4`;
const DIGEST = '3'.repeat(64);
const FIRST = `mission-${'b'.repeat(32)}`;
const SECOND = `mission-${'d'.repeat(32)}`;
const firstTitle = 'Why does the build fail?';
const firstAsk = 'Read the last CI log and say which step broke.';
const secondTitle = 'Which tests are slowest?';
const secondAsk = 'List the five slowest tests in the last run.';

// Coven's view of one mission at one revision. Views only move forward, so each
// later answer carries a higher revision.
const view = (
  missionId: string,
  statement: string,
  revision: number,
  state: string,
  extra: Record<string, unknown> = {},
) => ({
  missionId,
  familiarId: 'fixture-familiar',
  revision,
  state,
  terminal: ['completed', 'failed', 'cancelled', 'rejected', 'revoked', 'unavailable'].includes(
    state,
  ),
  rootId: ROOT,
  revisionId: REVISION,
  principalId: `principal:coven-local-owner:${'c'.repeat(32)}`,
  statement,
  projectCwd: '/fixture/familiars/0/workspace',
  submittedAt: '2026-12-10T12:00:00.000Z',
  validUntil: '2026-12-10T12:10:00.000Z',
  attempts: state === 'queued' ? 0 : 1,
  ...extra,
});
const settledAt = '2026-12-10T12:01:00.000Z';

// Journey: stop a mission that hasn't finished, and see the other one carry on.
// A Coven that can run missions reports them waiting and running before they
// settle; the Coven Chat installs today settles each one as unavailable at once
// (see missions.spec.ts). README: "Missions".
test('cancelling a mission: stop one, keep the other, and a cancel that comes too late', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page, {
    missions: {
      prepare: [
        {
          status: 'ready',
          familiarId: 'fixture-familiar',
          rootId: ROOT,
          revisionId: REVISION,
          envelopeId: 'r0-read.1',
          envelopeDigest: DIGEST,
        },
      ],
      submit: [
        { kind: 'view', mission: view(FIRST, firstTitle, 1, 'queued') },
        { kind: 'view', mission: view(SECOND, secondTitle, 2, 'running') },
      ],
      cancel: [
        // Coven takes the first cancel and stops the mission.
        {
          kind: 'view',
          mission: view(FIRST, firstTitle, 2, 'cancelling', { cancellation: 'pending' }),
        },
        // The second mission finished before its cancel arrived.
        {
          kind: 'settled',
          mission: view(SECOND, secondTitle, 4, 'completed', {
            result: {
              outcome: 'completed',
              settledAt,
              observation: 'complete',
              reports: 1,
              usage: null,
            },
          }),
        },
      ],
    },
  });
  const inspector = page.getByRole('complementary', { name: 'Familiar inspector' });
  const missions = inspector.getByRole('list', { name: 'Missions' });
  const card = (statement: string) => missions.getByRole('listitem').filter({ hasText: statement });
  const requests = (command: string) =>
    page.evaluate(
      (name) =>
        (window.__covenFixture.requests ?? []).filter((request) => request.command === name),
      command,
    );

  async function send(statement: string, ask: string) {
    // Once a mission is listed, the form folds behind New mission.
    const add = inspector.getByRole('button', { name: 'New mission' });
    if (await add.isVisible()) await add.click();
    await inspector.getByLabel('Title').fill(statement);
    await inspector.getByLabel('What should Local familiar look into?').fill(ask);
    await inspector.getByRole('button', { name: 'Review mission' }).click();
    await inspector.getByRole('button', { name: 'Send mission' }).click();
  }

  await test.step('A mission waiting to start offers Cancel mission', async () => {
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
    await inspector.getByRole('button', { name: 'Missions', exact: true }).click();
    await send(firstTitle, firstAsk);
    await expect(card(firstTitle)).toContainText('Waiting to start');
    await expect(card(firstTitle).getByRole('button', { name: 'Cancel mission' })).toBeVisible();
  });

  await test.step('A second mission runs beside it, with its own Cancel mission', async () => {
    await send(secondTitle, secondAsk);
    await expect(card(secondTitle)).toContainText('Running');
    await expect(card(secondTitle).getByRole('button', { name: 'Cancel mission' })).toBeVisible();
    await expect(card(firstTitle)).toContainText('Waiting to start');
  });

  await test.step('Cancel mission stops only that mission', async () => {
    await card(firstTitle).getByRole('button', { name: 'Cancel mission' }).click();
    await expect(card(firstTitle)).toContainText('Stopping');
    await expect(card(firstTitle).getByRole('button', { name: 'Cancel mission' })).toHaveCount(0);
    await expect(card(secondTitle)).toContainText('Running');
    await expect(card(secondTitle).getByRole('button', { name: 'Cancel mission' })).toBeVisible();
    expect(await requests('mission_cancel')).toEqual([
      { command: 'mission_cancel', args: { missionId: FIRST } },
    ]);
  });

  await test.step('When Coven reports it cancelled, the card says so and offers Remove', async () => {
    await page.evaluate((answer) => window.__covenFixture.pushMission?.(answer), {
      kind: 'view',
      mission: view(FIRST, firstTitle, 3, 'cancelled', {
        cancellation: 'cancelled',
        result: {
          outcome: 'cancelled',
          settledAt,
          observation: 'unknown',
          reports: 0,
          usage: null,
        },
      }),
    });
    await expect(card(firstTitle)).toContainText('Cancelled');
    await expect(card(firstTitle).getByRole('button', { name: 'Remove' })).toBeVisible();
    // The other mission heard nothing of it.
    await expect(card(secondTitle)).toContainText('Running');
  });

  await test.step('A cancel that arrives after the mission finished says nothing was cancelled', async () => {
    await card(secondTitle).getByRole('button', { name: 'Cancel mission' }).click();
    await expect(card(secondTitle)).toContainText('Finished');
    await expect(card(secondTitle)).toContainText(
      'The mission had already finished, so there was nothing to cancel.',
    );
    await expect(card(secondTitle).getByRole('button', { name: 'Remove' })).toBeVisible();
    expect((await requests('mission_cancel')).map((request) => request.args)).toEqual([
      { missionId: FIRST },
      { missionId: SECOND },
    ]);
  });

  await test.step('Remove forgets the cancelled mission and leaves the finished one', async () => {
    await card(firstTitle).getByRole('button', { name: 'Remove' }).click();
    await card(firstTitle).getByRole('button', { name: 'Remove mission' }).click();
    await expect(card(firstTitle)).toHaveCount(0);
    await expect(card(secondTitle)).toContainText('Finished');
    expect(await requests('mission_remove')).toEqual([
      { command: 'mission_remove', args: { missionId: FIRST } },
    ]);
  });

  await endJourney(page, problems, [firstTitle, firstAsk, secondTitle, secondAsk]);
});
