import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, watchConsole } from './journey';

// Identifiers in the shapes src/lib/missions.ts accepts; anything else is
// dropped there as an invalid answer.
const ROOT = `familiar:${'a'.repeat(32)}`;
const revision = (n: number) => `familiar-revision:${'a'.repeat(32)}:${n}`;
const DIGEST = '3'.repeat(64);
const MISSION = `mission-${'b'.repeat(32)}`;
const ready = (n: number) => ({
  status: 'ready',
  familiarId: 'fixture-familiar',
  rootId: ROOT,
  revisionId: revision(n),
  envelopeId: 'r0-read.1',
  envelopeDigest: DIGEST,
});
const title = 'Why does the build fail?';
const ask = 'Read the last CI log and say which step broke.';
// What the Coven that Chat installs today answers: it records the mission but
// can't run it, so it settles as unavailable with nothing ran.
const settled = {
  kind: 'view',
  mission: {
    missionId: MISSION,
    familiarId: 'fixture-familiar',
    revision: 2,
    state: 'unavailable',
    terminal: true,
    reason: 'authority_unavailable',
    rootId: ROOT,
    revisionId: revision(5),
    principalId: `principal:coven-local-owner:${'c'.repeat(32)}`,
    statement: title,
    projectCwd: '/fixture/familiars/0/workspace',
    submittedAt: '2026-12-07T12:00:00.000Z',
    validUntil: '2026-12-07T12:10:00.000Z',
    attempts: 0,
    result: {
      outcome: 'unavailable',
      settledAt: '2026-12-07T12:00:01.000Z',
      observation: 'unknown',
      reports: 0,
      usage: null,
    },
  },
};

// Journey 11: ask a familiar to look into something, through every honest
// state the README promises: too old a Coven, a familiar that changed after
// review, an unconfirmed send that Chat keeps asking about, and the outcome.
// README: "Missions".
test('missions: update Coven, review, re-review after a change, confirm, read the outcome, remove', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = watchConsole(page);
  await installRuntimeFixture(page, {
    missions: {
      prepare: [{ status: 'unavailable', reason: 'update-coven', detail: '' }, ready(4), ready(5)],
      submit: [
        {
          kind: 'refused',
          code: 'REVISION_CONFLICT',
          message: 'stale',
          currentRevisionId: revision(5),
        },
        { kind: 'checking', missionId: MISSION },
      ],
      get: [settled],
    },
  });
  const requests = () =>
    page.evaluate(() =>
      (window.__covenFixture.requests ?? []).filter((request) =>
        request.command.startsWith('mission_'),
      ),
    );
  const inspector = page.getByRole('complementary', { name: 'Familiar inspector' });

  await test.step('An older Coven can’t take missions, and the tab says so', async () => {
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
    await inspector.getByRole('button', { name: 'Missions', exact: true }).click();
    await expect(
      inspector.getByText(
        'Missions need a newer version of Coven. Update Coven, then choose Try again.',
      ),
    ).toBeVisible();
    await expect(inspector.getByLabel('Title')).toHaveCount(0);
  });

  await test.step('After updating, Try again offers the mission form', async () => {
    await inspector.getByRole('button', { name: 'Try again' }).click();
    await expect(inspector.getByLabel('Title')).toBeVisible();
    await inspector.getByLabel('Title').fill(title);
    await inspector.getByLabel('What should Local familiar look into?').fill(ask);
  });

  await test.step('Review mission shows exactly what will be sent, and sends nothing', async () => {
    await inspector.getByRole('button', { name: 'Review mission' }).click();
    const review = inspector.getByRole('region', { name: 'Review mission' });
    await expect(review).toContainText('Local familiar, version 4');
    await expect(review).toContainText(revision(4));
    await expect(review).toContainText('/fixture/familiars/0/workspace');
    await expect(review).toContainText('On this computer, read-only. No paid cloud.');
    expect((await requests()).some((request) => request.command === 'mission_submit')).toBe(false);
  });

  await test.step('The familiar changed since review: Coven refuses, Chat asks for a new review', async () => {
    await inspector.getByRole('button', { name: 'Send mission' }).click();
    await expect(
      inspector.getByText(
        'Local familiar changed since you reviewed this mission. Review it again before sending.',
      ),
    ).toBeVisible();
    await inspector.getByRole('button', { name: 'Review mission' }).click();
    await expect(inspector.getByRole('region', { name: 'Review mission' })).toContainText(
      'Local familiar, version 5',
    );
  });

  await test.step('An unconfirmed send is never reported as nothing happened', async () => {
    await inspector.getByRole('button', { name: 'Send mission' }).click();
    await expect(
      inspector.getByText('Checking whether Coven received this mission. Chat will keep asking.'),
    ).toBeVisible();
    const submits = (await requests()).filter((request) => request.command === 'mission_submit');
    expect(submits).toHaveLength(2);
    expect(submits[1]?.args).toMatchObject({
      input: {
        familiarId: 'fixture-familiar',
        revisionId: revision(5),
        statement: title,
        prompt: ask,
        projectCwd: '/fixture/familiars/0/workspace',
        timeoutMinutes: 10,
      },
    });
    // Chat follows that same mission by its id.
    expect(await requests()).toContainEqual({
      command: 'mission_watch',
      args: { missionId: MISSION },
    });
  });

  await test.step('Asking again for the same mission brings Coven’s outcome', async () => {
    await inspector.getByRole('button', { name: 'Check again' }).click();
    await expect(inspector.getByText('Couldn’t run')).toBeVisible();
    await expect(
      inspector.getByText(
        'Nothing ran. This version of Coven records missions but can’t run them yet.',
      ),
    ).toBeVisible();
    expect(await requests()).toContainEqual({
      command: 'mission_get',
      args: { missionId: MISSION },
    });
  });

  await test.step('Remove forgets the finished mission', async () => {
    await inspector.getByRole('button', { name: 'Remove' }).click();
    await inspector.getByRole('button', { name: 'Remove mission' }).click();
    await expect(inspector.getByText('Couldn’t run')).toHaveCount(0);
    expect(await requests()).toContainEqual({
      command: 'mission_remove',
      args: { missionId: MISSION },
    });
  });

  await endJourney(page, problems, [title, ask]);
});
