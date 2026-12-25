// Rendered-state pass for the Recall and Missions inspector tabs (#944).
// Like capture.review.ts it is not part of the e2e suite: it runs only with
// the design-review config, drives the built UI through the shared Tauri IPC
// fixture, and writes one screenshot per reachable state, so a slice's
// before and after can be compared at the same states.
//
//   corepack pnpm exec playwright test --config e2e/design-review/playwright.config.ts inspector
//
// OUT_DIR picks the folder (default .artifacts/design-review/inspector).
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Page, test } from '@playwright/test';
import { installRuntimeFixture, type MissionScript } from '../fixtures/runtime';

const OUT = process.env.OUT_DIR ?? resolve('.artifacts/design-review/inspector');
mkdirSync(OUT, { recursive: true });

const SCHEMES = ['dark', 'light'] as const;
const VIEWPORTS = {
  wide: { width: 1680, height: 1000 },
  compact: { width: 960, height: 700 },
  narrow: { width: 480, height: 520 },
} as const;

type Scheme = (typeof SCHEMES)[number];
type Size = keyof typeof VIEWPORTS;

async function openTab(page: Page, tab: 'Recall' | 'Missions') {
  await page.getByRole('textbox', { name: 'Message Local familiar' }).waitFor();
  const toggle = page.getByRole('button', { name: 'Show inspector', exact: true });
  if (await toggle.isVisible()) await toggle.click();
  const inspector = page.getByRole('complementary', { name: 'Familiar inspector' });
  await inspector.getByRole('button', { name: tab, exact: true }).click();
  return inspector;
}

async function shot(page: Page, name: string) {
  // Let transitions and the search debounce settle.
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
}

// ---------------------------------------------------------------- Recall

type RecallMode = {
  /** Answers to `step` until indexing finishes; `true` keeps indexing forever. */
  indexing?: boolean;
  /** `search` rejects with this message. */
  searchError?: string;
  /** `search` returns no hits. */
  empty?: boolean;
  /** Long names and a long message, as people really write them. */
  long?: boolean;
  /** Nothing answers, so the first load never ends. */
  waiting?: boolean;
};

const EXCERPTS = [
  ['Keep the archive local and rebuild the index only from Settings.', '2026-12-12', ['archive']],
  [
    'We agreed the release notes go out after the installer checks pass.',
    '2026-12-11',
    ['release'],
  ],
  [
    'The build failed because the signing step ran before notarization.',
    '2026-12-03',
    ['release', 'signing'],
  ],
  [
    'Recall should stay per familiar; mentions never grant project access.',
    '2026-11-20',
    ['archive'],
  ],
  [
    'Prefer the inset shell with Phosphor light icons and a sparse header.',
    '2026-10-30',
    ['design'],
  ],
] as const;

async function installRecall(page: Page, mode: RecallMode) {
  await page.evaluate((m) => {
    const host = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    const excerpts = (window as unknown as { __excerpts: typeof EXCERPTS }).__excerpts;
    host.invoke = async (command, args) => {
      if (command !== 'coven_runtime_recall') return invoke(command, args);
      if (m.waiting) await new Promise(() => {});
      const request = args.request as Record<string, string>;
      switch (request.action) {
        case 'step':
        case 'rebuild':
          if (m.indexing) await new Promise((r) => setTimeout(r, 200));
          return { more: !!m.indexing, partial: false };
        case 'groups':
          return {
            topics: [
              { name: 'release', count: 6, day: '2026-12-11' },
              { name: 'archive', count: 4, day: '2026-12-12' },
              { name: 'design', count: 2, day: '2026-10-30' },
              { name: 'signing', count: 1, day: '2026-12-03' },
              ...(m.long
                ? [
                    {
                      name: 'moving the installer checks ahead of notarization on every platform',
                      count: 128,
                      day: '2025-09-30',
                    },
                  ]
                : []),
            ],
            projects: [
              { name: 'opencoven/chat', count: 9, day: '2026-12-12' },
              { name: 'opencoven/coven', count: 3, day: '2026-12-03' },
            ],
          };
        case 'search': {
          if (m.searchError) throw new Error(m.searchError);
          // A held search shows the dimmed results it will replace.
          const held = (window as unknown as { __holdSearch?: boolean }).__holdSearch;
          if (held) await new Promise(() => {});
          const hits = m.empty
            ? []
            : excerpts.map(([excerpt, day, topics], i) => ({
                session: `s${i}`,
                hash: `h${i}`,
                first: 1,
                last: 1,
                role: i % 2 ? 'assistant' : 'user',
                excerpt:
                  m.long && !i
                    ? `${excerpt} See /fixture/workspace/packages/installer/resources/entitlements.plist. ${excerpts.map(([text]) => text).join(' ')}`
                    : excerpt,
                day,
                topics,
                suggestion: i === 1 ? 'Decision' : undefined,
                memory:
                  i === 0
                    ? {
                        body: 'Keep the archive local.',
                        kind: 'Decision',
                        state: 'pinned',
                        changed: '2026-12-12 12:30:01',
                        subject: '',
                        expires: '',
                      }
                    : undefined,
              }));
          return { hits, more: !m.empty, stale: false, workspace: '/fixture/workspace' };
        }
        case 'window':
          return {
            first: 1,
            events: [
              { type: 'system', subtype: 'init', session_id: request.session },
              {
                type: 'user',
                message: { content: [{ type: 'text', text: 'When do the release notes go out?' }] },
              },
              { type: 'text_delta', text: excerpts[1][0] },
            ],
          };
        default:
          throw new Error('The local history could not be written.');
      }
    };
  }, mode);
}

async function recallPage(browser: import('@playwright/test').Browser, scheme: Scheme, size: Size) {
  const page = await browser.newPage({ viewport: VIEWPORTS[size], colorScheme: scheme });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installRuntimeFixture(page);
  await page.addInitScript((e) => {
    (window as unknown as { __excerpts: unknown }).__excerpts = e;
  }, EXCERPTS);
  await page.goto('/');
  return page;
}

/** Recall needs a saved chat, so send one message and let it finish. */
async function withChat(page: Page) {
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Review current work');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Copy reply' }).waitFor();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached' });
}

for (const scheme of SCHEMES) {
  for (const size of Object.keys(VIEWPORTS) as Size[]) {
    test(`recall states (${scheme}, ${size})`, async ({ browser }) => {
      const name = (state: string) => `recall-${scheme}-${size}-${state}`;

      let page = await recallPage(browser, scheme, size);
      await openTab(page, 'Recall');
      await shot(page, name('00-no-chat'));
      await page.close();

      page = await recallPage(browser, scheme, size);
      await withChat(page);
      await installRecall(page, { indexing: true });
      await openTab(page, 'Recall');
      await shot(page, name('01-indexing'));
      await page.close();

      page = await recallPage(browser, scheme, size);
      await withChat(page);
      await installRecall(page, {});
      const inspector = await openTab(page, 'Recall');
      await shot(page, name('02-open'));
      await inspector.getByRole('searchbox').fill('release');
      await shot(page, name('03-results'));
      await inspector.getByRole('button', { name: 'Load more' }).scrollIntoViewIfNeeded();
      await shot(page, name('03d-load-more'));
      await page.evaluate(() => {
        (window as unknown as { __holdSearch?: boolean }).__holdSearch = true;
      });
      await inspector.getByRole('searchbox').fill('release notes');
      await page.waitForSelector('.recall[data-pending]');
      await page.waitForTimeout(300);
      await shot(page, name('03e-searching'));
      await page.evaluate(() => {
        (window as unknown as { __holdSearch?: boolean }).__holdSearch = false;
      });
      await inspector.getByRole('searchbox').fill('release');
      await page.waitForSelector('.recall:not([data-pending])');
      // Back to the top, so the next states start where a person would.
      await page.evaluate(() => {
        for (const e of document.querySelectorAll<HTMLElement>('*'))
          if (e.scrollTop) e.scrollTop = 0;
      });
      const filters = inspector.getByRole('button', { name: /^Filters/ });
      if (await filters.isVisible()) {
        await filters.click();
        await shot(page, name('03a-filters-empty'));
        await inspector.getByRole('button', { name: 'Last month' }).click();
        await inspector.getByRole('button', { name: 'Last week' }).hover();
        await shot(page, name('03b-filters-open'));
        await filters.click();
        await shot(page, name('03c-chips'));
        await inspector.getByRole('button', { name: 'Clear all' }).click();
      }
      await inspector.getByRole('button', { name: 'Topics', exact: true }).click();
      await shot(page, name('04-topics'));
      await inspector.getByRole('button', { name: 'Projects', exact: true }).click();
      await shot(page, name('05-projects'));
      await inspector.getByRole('button', { name: 'Memory', exact: true }).click();
      await shot(page, name('06-memory'));
      const context = inspector.getByRole('button', { name: 'Memory and context' }).first();
      if (await context.isVisible()) {
        await context.click();
        await shot(page, name('07-memory-editor'));
        await inspector.getByRole('button', { name: 'Save correction' }).first().click();
        await inspector.getByRole('alert').scrollIntoViewIfNeeded();
        await shot(page, name('07b-save-failed'));
      }
      await page.close();

      page = await recallPage(browser, scheme, size);
      await withChat(page);
      await installRecall(page, { waiting: true });
      await openTab(page, 'Recall');
      await shot(page, name('01b-first-load'));
      await page.close();

      page = await recallPage(browser, scheme, size);
      await withChat(page);
      await installRecall(page, { long: true });
      const long = await openTab(page, 'Recall');
      await long.getByRole('button', { name: 'Topics', exact: true }).click();
      await shot(page, name('10-long'));
      await long.getByRole('button', { name: /^moving the installer/ }).click();
      const edit = long.getByRole('button', { name: /^Edit moving/ });
      await edit.click();
      await edit.scrollIntoViewIfNeeded();
      await shot(page, name('10b-edit-topic'));
      const local = long.getByRole('button', { name: 'Local history', exact: true });
      await local.click();
      await long.getByRole('button', { name: 'Rebuild index' }).scrollIntoViewIfNeeded();
      await shot(page, name('11-local-history'));
      await long.getByRole('button', { name: /^Reply · Dec 11/ }).click();
      await page.getByRole('button', { name: 'Latest', exact: true }).waitFor();
      await shot(page, name('12-reading'));
      await page.close();

      page = await recallPage(browser, scheme, size);
      await withChat(page);
      await installRecall(page, { empty: true });
      await (await openTab(page, 'Recall')).getByRole('searchbox').fill('kubernetes');
      await shot(page, name('08-no-results'));
      await page.close();

      page = await recallPage(browser, scheme, size);
      await withChat(page);
      await installRecall(page, { searchError: 'The local history could not be read.' });
      await (await openTab(page, 'Recall')).getByRole('searchbox').fill('release');
      await shot(page, name('09-search-error'));
      await page.close();
    });
  }
}

// --------------------------------------------------------------- Missions

const ROOT = `familiar:${'a'.repeat(32)}`;
const revision = (n: number) => `familiar-revision:${'a'.repeat(32)}:${n}`;
const MISSION = `mission-${'b'.repeat(32)}`;
const ready = {
  status: 'ready',
  familiarId: 'fixture-familiar',
  rootId: ROOT,
  revisionId: revision(4),
  envelopeId: 'r0-read.2',
  envelopeDigest: '3'.repeat(64),
  claudeNeeded: '2.1.305',
  claudeFound: '2.1.305',
  claudeInstall: 'claude install 2.1.305',
};

function view(state: string, extra: Record<string, unknown> = {}) {
  const terminal = [
    'completed',
    'failed',
    'cancelled',
    'rejected',
    'revoked',
    'unavailable',
  ].includes(state);
  return {
    kind: 'view',
    mission: {
      missionId: MISSION,
      familiarId: 'fixture-familiar',
      revision: 2,
      state,
      terminal,
      rootId: ROOT,
      revisionId: revision(4),
      principalId: `principal:coven-local-owner:${'c'.repeat(32)}`,
      statement: 'Why does the build fail?',
      projectCwd: '/fixture/familiars/0/workspace',
      envelopeId: 'r0-read.2',
      scopes: [
        { path: 'README.md', recursive: false },
        { path: 'src/app', recursive: true },
      ],
      submittedAt: '2026-12-13T12:00:00.000Z',
      validUntil: '2026-12-13T12:10:00.000Z',
      attempts: terminal ? 1 : 0,
      ...extra,
    },
  };
}

const ended = (outcome: string) => ({
  outcome,
  settledAt: '2026-12-13T12:10:00.000Z',
  observation: 'partial',
  reports: 0,
  usage: null,
});

const MISSION_STATES: [string, MissionScript][] = [
  ['01-update-coven', { prepare: [{ status: 'unavailable', reason: 'update-coven', detail: '' }] }],
  ['02-form', { prepare: [ready] }],
  [
    '04-running',
    {
      prepare: [ready],
      list: [{ missionId: MISSION, phase: 'committed' }],
      get: [view('running')],
      cancel: [{ kind: 'not-sent', message: '' }],
    },
  ],
  // Coven takes missions, but the saved one can't be read (an empty script throws).
  [
    '18-list-failed',
    { prepare: [ready], list: [{ missionId: MISSION, phase: 'committed' }], get: [] },
  ],
  [
    '05-finished',
    {
      prepare: [ready],
      list: [{ missionId: MISSION, phase: 'terminal' }],
      get: [
        view('completed', {
          result: {
            outcome: 'completed',
            settledAt: '2026-12-13T12:03:00.000Z',
            observation: 'complete',
            reports: 1,
            usage: { cacheReadTokens: 450, cacheWriteTokens: 0 },
          },
        }),
      ],
    },
  ],
  [
    '06-couldnt-run',
    {
      prepare: [ready],
      list: [{ missionId: MISSION, phase: 'terminal' }],
      get: [
        view('unavailable', {
          attempts: 0,
          reason: 'authority_unavailable',
          result: {
            outcome: 'unavailable',
            settledAt: '2026-12-13T12:00:01.000Z',
            observation: 'unknown',
            reports: 0,
            usage: null,
          },
        }),
      ],
    },
  ],
  [
    '12-held',
    {
      prepare: [ready],
      list: [{ missionId: MISSION, phase: 'committed' }],
      get: [
        view('reconciling', {
          attempts: 1,
          reason: 'ambiguous_execution',
          cancellation: 'recovery_required',
        }),
      ],
    },
  ],
  [
    '13-older-format',
    {
      prepare: [ready],
      list: [{ missionId: MISSION, phase: 'terminal' }],
      get: [
        view('unavailable', {
          attempts: 0,
          envelopeId: 'r0-read.1',
          scopes: undefined,
          reason: 'authority_unavailable',
          result: {
            outcome: 'unavailable',
            settledAt: '2026-12-13T12:00:01.000Z',
            observation: 'unknown',
            reports: 0,
            usage: null,
          },
        }),
      ],
    },
  ],
  [
    '17-several',
    {
      prepare: [ready],
      list: ['b', 'c', 'd'].map((c) => ({
        missionId: `mission-${c.repeat(32)}`,
        phase: 'terminal',
      })),
      get: [
        view('running', {
          statement:
            'Which of the scheduled jobs in the release pipeline still write to the old archive, and why?',
          projectCwd:
            '/Users/someone/Documents/clients/northwind-trading/services/release-pipeline',
          scopes: [
            {
              path: 'services/release/configuration/environments/production.yaml',
              recursive: false,
            },
            { path: 'services/release/jobs', recursive: true },
          ],
        }),
        view('failed', {
          missionId: `mission-${'c'.repeat(32)}`,
          reason: 'timeout',
          result: ended('failed'),
        }),
        view('cancelled', {
          missionId: `mission-${'d'.repeat(32)}`,
          statement: 'Slow tests',
          result: ended('cancelled'),
        }),
      ],
    },
  ],
  ['14-other-claude', { prepare: [{ ...ready, claudeFound: '2.1.348' }] }],
  [
    '07-failed',
    {
      prepare: [ready],
      list: [{ missionId: MISSION, phase: 'terminal' }],
      get: [
        view('failed', {
          reason: 'timeout',
          result: {
            outcome: 'failed',
            settledAt: '2026-12-13T12:10:00.000Z',
            observation: 'partial',
            reports: 0,
            usage: null,
          },
        }),
      ],
    },
  ],
];

for (const scheme of SCHEMES) {
  for (const size of Object.keys(VIEWPORTS) as Size[]) {
    test(`mission states (${scheme}, ${size})`, async ({ browser }) => {
      const name = (state: string) => `missions-${scheme}-${size}-${state}`;
      for (const [state, missions] of MISSION_STATES) {
        const page = await browser.newPage({ viewport: VIEWPORTS[size], colorScheme: scheme });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await installRuntimeFixture(page, { missions });
        await page.goto('/');
        const inspector = await openTab(page, 'Missions');
        await shot(page, name(state));
        if (state === '02-form') {
          await inspector.getByLabel('Title').fill('Why does the build fail?');
          await shot(page, name('02c-form-missing'));
          await inspector
            .getByLabel('What should Local familiar look into?')
            .fill('Read the last CI log and say which step broke.');
          await inspector.getByRole('button', { name: 'Choose files and folders' }).click();
          await inspector.getByRole('button', { name: 'Add README.md' }).click();
          await shot(page, name('02d-form-choosing'));
          await inspector.getByRole('button', { name: 'Done choosing' }).click();
          await shot(page, name('02b-form-filled'));
          await inspector.getByRole('button', { name: 'Review mission' }).click();
          await shot(page, name('03-review'));
        }
        if (state === '04-running') {
          await inspector.getByRole('button', { name: 'Cancel mission' }).click();
          await shot(page, name('04b-cancel-confirm'));
          await inspector.getByRole('button', { name: 'Cancel mission' }).click();
          const warning = inspector.getByRole('alert');
          await warning.scrollIntoViewIfNeeded();
          await shot(page, name('04c-cancel-not-sent'));
        }
        if (state === '05-finished') {
          await inspector.getByRole('button', { name: 'Remove', exact: true }).click();
          await shot(page, name('05b-remove-confirm'));
        }
        if (state === '17-several') {
          await inspector.getByRole('button', { name: 'New mission' }).click();
          await shot(page, name('17b-another'));
        }
        await page.close();
      }

      // Why the familiar can't take a mission, and the one error card when
      // Coven's answer can't be read at all (an empty script throws).
      const unavailable: [string, MissionScript][] = [
        [
          '08-no-read-envelope',
          { prepare: [{ status: 'unavailable', reason: 'no-read-envelope', detail: '' }] },
        ],
        [
          '09-coven-not-ready',
          { prepare: [{ status: 'unavailable', reason: 'coven-not-ready', detail: '' }] },
        ],
        [
          '10-familiar-unregistered',
          { prepare: [{ status: 'unavailable', reason: 'familiar-unregistered', detail: '' }] },
        ],
        [
          '15-missing-key',
          { prepare: [{ status: 'unavailable', reason: 'missing-key', detail: '' }] },
        ],
        [
          '16-unsupported-computer',
          { prepare: [{ status: 'unavailable', reason: 'unsupported-computer', detail: '' }] },
        ],
        ['11-error-card', { prepare: [] }],
      ];
      for (const [state, missions] of unavailable) {
        const page = await browser.newPage({ viewport: VIEWPORTS[size], colorScheme: scheme });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await installRuntimeFixture(page, { missions });
        await page.goto('/');
        await openTab(page, 'Missions');
        await shot(page, name(state));
        await page.close();
      }

      // Before Coven's first answer.
      const page = await browser.newPage({ viewport: VIEWPORTS[size], colorScheme: scheme });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await installRuntimeFixture(page, { missions: { prepare: [ready] } });
      await page.goto('/');
      await page.evaluate(() => {
        const host = (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (command: string, args: unknown) => Promise<unknown> };
          }
        ).__TAURI_INTERNALS__;
        const invoke = host.invoke.bind(host);
        host.invoke = (command, args) =>
          command.includes('mission') ? new Promise(() => {}) : invoke(command, args);
      });
      await openTab(page, 'Missions');
      await shot(page, name('19-checking'));
      await page.close();
    });
  }
}
