import { expect, type Locator, test } from '@playwright/test';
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
  envelopeId: 'r0-read.2',
  scopes: [{ path: 'README.md', recursive: false }],
  submittedAt: '2026-12-10T12:00:00.000Z',
  validUntil: '2026-12-10T12:10:00.000Z',
  attempts: state === 'queued' ? 0 : 1,
  ...extra,
});
const settledAt = '2026-12-10T12:01:00.000Z';

const ready = {
  status: 'ready',
  familiarId: 'fixture-familiar',
  rootId: ROOT,
  revisionId: REVISION,
  envelopeId: 'r0-read.2',
  envelopeDigest: DIGEST,
  claudeNeeded: '2.1.305',
  claudeFound: '2.1.305',
  claudeInstall: 'claude install 2.1.305',
};

/** Fills the form, reviews it and sends it. */
async function send(inspector: Locator, statement: string, ask: string) {
  // Once a mission is listed, the form folds behind New mission.
  const add = inspector.getByRole('button', { name: 'New mission' });
  if (await add.isVisible()) await add.click();
  await inspector.getByLabel('Title').fill(statement);
  await inspector.getByLabel('What should Local familiar look into?').fill(ask);
  if (!(await inspector.getByRole('button', { name: 'Remove README.md' }).isVisible())) {
    await inspector.getByRole('button', { name: 'Choose files and folders' }).click();
    await inspector.getByRole('button', { name: 'Add README.md' }).click();
  }
  await inspector.getByRole('button', { name: 'Review mission' }).click();
  await inspector.getByRole('button', { name: 'Send mission' }).click();
}

/** Presses Cancel mission, then confirms it. */
async function cancel(card: Locator) {
  await card.getByRole('button', { name: 'Cancel mission' }).click();
  await card
    .getByRole('group', { name: 'Cancel this mission?' })
    .getByRole('button', { name: 'Cancel mission' })
    .click();
}

// Journey: stop a mission that hasn't finished, and see the other one carry on.
// These outcomes come from Coven's contract; Coven 0.5.3 was only seen to leave
// a cancelled run unsettled, which the next journey covers. README: "Missions".
test('cancelling a mission: stop one, keep the other, and a cancel that comes too late', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page, {
    missions: {
      prepare: [ready],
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

  await test.step('A mission waiting to start offers Cancel mission', async () => {
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
    await inspector.getByRole('button', { name: 'Missions', exact: true }).click();
    await send(inspector, firstTitle, firstAsk);
    await expect(card(firstTitle)).toContainText('Waiting to start');
    await expect(card(firstTitle).getByRole('button', { name: 'Cancel mission' })).toBeVisible();
  });

  await test.step('A second mission runs beside it, with its own Cancel mission', async () => {
    await send(inspector, secondTitle, secondAsk);
    await expect(card(secondTitle)).toContainText('Running');
    await expect(card(secondTitle).getByRole('button', { name: 'Cancel mission' })).toBeVisible();
    await expect(card(firstTitle)).toContainText('Waiting to start');
  });

  await test.step('A lost connection closes Cancel and keeps focus with the changed mission', async () => {
    const second = card(secondTitle);
    await second.getByRole('button', { name: 'Cancel mission' }).click();
    await expect(second.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await page.evaluate((answer) => window.__covenFixture.pushMission?.(answer), {
      kind: 'unreachable',
      missionId: SECOND,
      message: 'Offline',
    });
    await expect(second.getByRole('button', { name: 'Check again' })).toBeVisible();
    await expect(second).toBeFocused();
    await page.evaluate((answer) => window.__covenFixture.pushMission?.(answer), {
      kind: 'view',
      mission: view(SECOND, secondTitle, 3, 'running'),
    });
    await expect(second.getByRole('button', { name: 'Cancel mission' })).toBeVisible();
    await expect(second.getByRole('group', { name: 'Cancel this mission?' })).toHaveCount(0);
    expect(await requests('mission_cancel')).toEqual([]);
  });

  await test.step('Cancel mission stops only that mission', async () => {
    await cancel(card(firstTitle));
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
    await cancel(card(secondTitle));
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

// Journey: what Coven 0.5.3 really does when a running mission is cancelled. It
// can't confirm that the run stopped, so the mission stays open and holds its
// project. Recorded in src-tauri/src/fixtures/coven-0.5.3-missions.json.
test('cancelling a running mission Coven can’t account for keeps it open, and says so', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = watchConsole(page);
  const held = {
    kind: 'view',
    mission: view(FIRST, firstTitle, 4, 'reconciling', {
      reason: 'ambiguous_execution',
      cancellation: 'recovery_required',
    }),
  };
  await installRuntimeFixture(page, {
    missions: {
      prepare: [ready],
      submit: [
        { kind: 'view', mission: view(FIRST, firstTitle, 2, 'running') },
        {
          kind: 'refused',
          code: 'CONCURRENCY_LIMIT',
          message: 'this familiar already has an active mission in this project',
        },
      ],
      cancel: [held],
      get: [held],
    },
  });
  const inspector = page.getByRole('complementary', { name: 'Familiar inspector' });
  const card = inspector.getByRole('list', { name: 'Missions' }).getByRole('listitem').filter({
    hasText: firstTitle,
  });

  await test.step('Cancel asks first, and Keep it leaves the mission running', async () => {
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
    await inspector.getByRole('button', { name: 'Missions', exact: true }).click();
    await send(inspector, firstTitle, firstAsk);
    await card.getByRole('button', { name: 'Cancel mission' }).click();
    await expect(card).toContainText('Coven may not be able to confirm that it stopped');
    await card.getByRole('button', { name: 'Keep it' }).click();
    await expect(card).toContainText('Running');
  });

  await test.step('The card never claims the mission stopped', async () => {
    await cancel(card);
    await expect(card).toContainText('Outcome unknown');
    await expect(card).toContainText('Coven can’t confirm that it did');
    await expect(card).not.toContainText(/Nothing ran|nothing changed/);
    await expect(card.getByRole('button', { name: 'Remove' })).toHaveCount(0);
    await card.getByRole('button', { name: 'Check again' }).click();
    await expect(card).toContainText('Outcome unknown');
  });

  await test.step('A second mission is refused with a way forward, and stays to edit', async () => {
    await send(inspector, secondTitle, secondAsk);
    await expect(
      inspector.getByText(
        'Coven still holds an earlier mission for Local familiar in this project, so this one wasn’t started. Wait for that one to finish, or choose another project folder.',
      ),
    ).toBeVisible();
    await expect(inspector.getByLabel('Title')).toHaveValue(secondTitle);
  });

  await endJourney(page, problems, [firstTitle, firstAsk, secondTitle, secondAsk]);
});
