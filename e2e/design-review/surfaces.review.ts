// Every screen the other two passes miss, for the "one Coven look" work
// (#1095). Like them it is not part of the e2e suite: it runs only with the
// design-review config, drives the built UI through the shared Tauri IPC
// fixture, and writes one screenshot per state, scheme and size, so a change
// can be compared with the same states before it.
//
//   OUT_DIR=$PWD/.artifacts/luxe/before corepack pnpm exec playwright test \
//     --config e2e/design-review/playwright.config.ts surfaces --project webkit
//
// The familiars are deliberately awkward: a long name, a long path, one with
// no portrait. Portraits are drawn here so a face reads as a face.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Browser, type Page, test } from '@playwright/test';
import { installRuntimeFixture, type RuntimeFixtureOptions } from '../fixtures/runtime';

const OUT = process.env.OUT_DIR ?? resolve('.artifacts/design-review/surfaces');
mkdirSync(OUT, { recursive: true });

const SCHEMES = ['dark', 'light'] as const;
const VIEWPORTS = {
  wide: { width: 1680, height: 1000 },
  compact: { width: 960, height: 700 },
  narrow: { width: 480, height: 520 },
} as const;
type Scheme = (typeof SCHEMES)[number];
type Size = keyof typeof VIEWPORTS;

const LONG_NAME = 'Nightingale of the Long Release Corridor';
const FAMILIARS = [
  { name: 'Astra', role: 'Release steward', hue: 262 },
  { name: 'Wren', role: 'Research', hue: 158 },
  { name: LONG_NAME, role: 'Documentation and verification', hue: 24 },
  { name: 'Moss', role: 'Design', hue: 90, bare: true },
  { name: 'Ibis', role: 'Triage', hue: 210 },
];

const REPLY = `Here is where the release stands. The updater can't prove itself in one release: the first build that carries it is installed by hand, and only the one after it can be found, downloaded and installed by the app.

## What is left

1. Set the public key in the release environment.
2. Rehearse with \`dry_run\` before the first signed tag.
3. Publish, then watch [the release guide](https://docs.example.test/releases/guide).

> Two releases means two chances for a flake to move the date.

| Lane | Owner | State | Next action |
| --- | --- | --- | --- |
| Updater | Val | Waiting | Set the public key |
| Signing | Val | Unsigned | Rehearse with a dry run |
| Proof | Astra | Not started | Publish the first updater release |

\`\`\`bash
gh api -X POST repos/OpenCoven/chat/actions/workflows/release.yml/dispatches -f ref=main -f "inputs[dry_run]=true"
gh release view v0.1.12
\`\`\`
`;

function tool(id: string, name: string, input: object, result: string, failed = false) {
  return [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } },
    {
      type: 'tool_result',
      tool_use_id: id,
      is_error: failed,
      content: [{ type: 'text', text: result }],
    },
  ];
}

const EVENTS = [
  {
    type: 'user',
    source: 'chat-input',
    attachments: [{ name: 'release-checklist.md', size: 4812 }],
    message: { content: [{ type: 'text', text: 'Check the release against this list.' }] },
  },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'I’ll read it first.' }] } },
  ...tool('t1', 'Read', { file_path: 'release-checklist.md' }, '1 Sign the tag\n2 Check secrets'),
  ...tool('t2', 'Bash', { command: 'gh release list --limit 3' }, 'v0.1.12\nv0.1.11\nv0.1.10'),
  ...tool('t3', 'Bash', { command: 'gh secret list' }, 'HTTP 403: Resource not accessible', true),
  { type: 'assistant', message: { content: [{ type: 'text', text: REPLY }] } },
  { type: 'result', is_error: false },
];

type Host = {
  population?: number;
  seeded?: boolean;
  archived?: boolean;
  update?: boolean;
  companion?: boolean;
  handoffs?: boolean;
  readDelay?: number;
  /** The seeded reply's link is past what Chat reviews. */
  longLink?: boolean;
};

async function open(
  browser: Browser,
  scheme: Scheme,
  size: Size,
  host: Host = {},
  options: RuntimeFixtureOptions = {},
) {
  const page = await browser.newPage({ viewport: VIEWPORTS[size], colorScheme: scheme });
  page.setDefaultTimeout(8_000);
  const population = host.population ?? FAMILIARS.length;
  await page.addInitScript(
    ({ events, seeded, archived, handoffs, readDelay }) => {
      if (readDelay) window.__fixtureReadDelayMs = readDelay;
      const session = (familiarId: string, at: string) => ({
        id: `head-${familiarId}`,
        title: 'Release lane',
        harness: 'coven-code',
        status: 'completed',
        familiarId,
        updatedAt: at,
        projectRoot: '/Users/fixture/Documents/GitHub/OpenCoven/chat/.worktrees/release-lane',
        ...(archived ? { archived: true } : {}),
      });
      const heads = seeded
        ? {
            'fixture-familiar': {
              session: session('fixture-familiar', '2026-12-20T09:12:00Z'),
              events: events.map((e) => ({ ...e, session_id: 'head-fixture-familiar' })),
            },
          }
        : {};
      const handoff = (runId: string, status: string, text: string) => ({
        runId,
        fromFamiliarId: 'fixture-familiar',
        fromSessionId: 'head-fixture-familiar',
        toFamiliarId: 'fixture-familiar-1',
        toSessionId: 'head-fixture-familiar-1',
        startedMs: Date.UTC(2026, 11, 20, 9, 0),
        status,
        events: [
          {
            type: 'user',
            source: 'chat-input',
            message: { content: [{ type: 'text', text: 'Find out why the signing step fails.' }] },
          },
          { type: 'assistant', message: { content: [{ type: 'text', text }] } },
          { type: 'result', is_error: false },
        ],
      });
      localStorage.setItem(
        'coven-browser-fixture',
        JSON.stringify({
          heads,
          calls: [],
          inputs: [],
          handoffs: handoffs
            ? [
                handoff('r1', 'finished', 'The secret is set on the wrong environment.'),
                handoff('r2', 'stopped', 'I checked the first two logs before stopping.'),
              ]
            : [],
          retained: {
            'head-fixture-familiar:0': '# Release checklist\n\n1. Sign the tag\n2. Check secrets\n',
          },
        }),
      );
    },
    {
      events: host.longLink
        ? (JSON.parse(
            JSON.stringify(EVENTS).replace('releases/guide', `releases/${'guide-'.repeat(1500)}`),
          ) as typeof EVENTS)
        : EVENTS,
      seeded: host.seeded ?? false,
      archived: host.archived ?? false,
      handoffs: host.handoffs ?? false,
      readDelay: host.readDelay ?? 0,
    },
  );
  await installRuntimeFixture(page, { population, ...options });
  await page.addInitScript(
    ({ familiars, update, companion }) => {
      const face = (hue: number) => {
        const c = document.createElement('canvas');
        c.width = c.height = 256;
        const g = c.getContext('2d');
        if (!g) return undefined;
        const sky = g.createLinearGradient(0, 0, 256, 256);
        sky.addColorStop(0, `hsl(${hue} 32% 34%)`);
        sky.addColorStop(1, `hsl(${hue + 30} 36% 14%)`);
        g.fillStyle = sky;
        g.fillRect(0, 0, 256, 256);
        g.fillStyle = `hsl(${hue} 30% 78%)`;
        g.beginPath();
        g.arc(128, 108, 46, 0, Math.PI * 2);
        g.ellipse(128, 246, 86, 78, 0, 0, Math.PI * 2);
        g.fill();
        return c.toDataURL('image/png');
      };
      const host = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      let paired = companion;
      const status = () =>
        paired
          ? {
              enabled: true,
              pairingLink: `coven-chat://pair?host=192.0.2.10&code=${'4'.repeat(40)}`,
            }
          : { enabled: false };
      host.invoke = async (command, args) => {
        switch (command) {
          case 'coven_runtime_familiars': {
            const list = (await invoke(command, args)) as Record<string, unknown>[];
            return list.map((item, index) => {
              const look = familiars[index];
              if (!look) return item;
              const { avatarUrl: _drop, ...rest } = item;
              const url = look.bare ? undefined : face(look.hue);
              return {
                ...rest,
                name: look.name,
                displayName: look.name,
                role: look.role,
                description:
                  'Keeps the release lane honest: reads the logs, checks the signatures and says plainly what is still missing.',
                workspace: `/Users/fixture/Documents/GitHub/OpenCoven/familiars/${look.name.toLowerCase().replaceAll(' ', '-')}/workspace`,
                ...(url ? { avatarUrl: url } : {}),
              };
            });
          }
          case 'updater_check':
            return update
              ? {
                  available: true,
                  currentVersion: '0.1.12',
                  version: '0.1.13',
                  notes: '- Conversations keep your place\n- Faster start',
                }
              : { available: false, currentVersion: '0.1.12' };
          case 'companion_status':
            return status();
          case 'companion_enable':
            paired = true;
            return status();
          case 'companion_disable':
          case 'companion_forget':
            paired = false;
            return status();
          case 'coven_runtime_permission_log':
            return [];
          default:
            return invoke(command, args);
        }
      };
    },
    { familiars: FAMILIARS, update: host.update ?? false, companion: host.companion ?? false },
  );
  await page.goto('/');
  return page;
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
}

/** From now on the host refuses one command, as it would with the reason given. */
async function refuse(page: Page, command: string, reason: string) {
  await page.evaluate(
    ([refused, why]) => {
      const host = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      host.invoke = (name, args) => (name === refused ? Promise.reject(why) : invoke(name, args));
    },
    [command, reason],
  );
}

const composer = (page: Page) => page.getByRole('textbox', { name: /^Message / });

async function inspectorTab(page: Page, tab: string) {
  await composer(page).waitFor();
  const show = page.getByRole('button', { name: 'Show inspector', exact: true });
  if (await show.isVisible()) await show.click();
  await page
    .getByRole('complementary', { name: 'Familiar inspector' })
    .getByRole('button', { name: tab, exact: true })
    .click();
}

async function familiarList(page: Page) {
  const pin = page.getByRole('button', { name: /^(Show|Pin) familiars/ }).first();
  if (await pin.isVisible()) await pin.click({ position: { x: 20, y: 16 } });
}

async function select(page: Page, size: Size, name: string) {
  if (size === 'narrow') await familiarList(page);
  // Folded, a row is only as wide as its avatar, so click there.
  await page
    .locator('.fr-conv-list')
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .first()
    .click({ position: { x: 20, y: 20 } });
}

for (const scheme of SCHEMES) {
  for (const size of Object.keys(VIEWPORTS) as Size[]) {
    const name = (state: string) => `s-${state}-${scheme}-${size}`;

    test(`setup (${scheme}, ${size})`, async ({ browser }) => {
      const states: [string, RuntimeFixtureOptions][] = [
        ['setup-1-nothing', { available: false, setupComplete: false }],
        ['setup-2-coven', { available: false, setupComplete: false, covenInstalled: true }],
        [
          'setup-3-older-engine',
          {
            available: false,
            setupComplete: false,
            covenInstalled: true,
            olderEngine: { version: '0.9.1', override: true },
          },
        ],
      ];
      for (const [state, options] of states) {
        const page = await open(browser, scheme, size, { population: 0 }, options);
        await page.getByRole('heading', { name: 'Set up Coven Chat' }).waitFor();
        await shot(page, name(state));
        if (state === 'setup-2-coven') {
          await page.getByRole('button', { name: /^Install (the )?engine/i }).click();
          await shot(page, name('setup-4-signin'));
        }
        await page.close();
      }
    });

    test(`setup states (${scheme}, ${size})`, async ({ browser }) => {
      const page = await open(
        browser,
        scheme,
        size,
        { population: 0 },
        { available: false, setupComplete: false },
      );
      const heading = page.getByRole('heading', { name: 'Set up Coven Chat' });
      await heading.waitFor();
      // Each state is what the next check or run returns, so the page moves
      // through them the way a reader would.
      await page.evaluate(() => {
        const host = window as unknown as {
          __report?: object | string;
          __run?: (emit: (message: object) => void) => Promise<void>;
          __TAURI_INTERNALS__: {
            invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
            callbacks?: unknown;
          };
        };
        const invoke = host.__TAURI_INTERNALS__.invoke;
        host.__TAURI_INTERNALS__.invoke = async (command, args) => {
          if (command === 'setup_check' && host.__report) {
            if (typeof host.__report === 'string') throw new Error(host.__report);
            return { ...((await invoke(command, args)) as object), ...host.__report };
          }
          if (command === 'setup_run' && host.__run) {
            const channel = args?.onEvent as { onmessage: (message: object) => void };
            return host.__run((message) => channel.onmessage(message));
          }
          return invoke(command, args);
        };
      });
      const report = (value: object | string) =>
        page.evaluate((next) => Object.assign(window, { __report: next }), value);
      const again = () => page.getByRole('button', { name: 'Check again' }).click();

      // With no amount to report yet, the bar must not look full, moving or still.
      await page.evaluate(() =>
        Object.assign(window, {
          __run: () => new Promise((_, fail) => setTimeout(() => fail(new Error('Later.')), 2_600)),
        }),
      );
      await page.getByRole('button', { name: 'Install Coven' }).click();
      await page.getByText('Starting…').waitFor();
      await shot(page, name('setup-5-starting'));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await shot(page, name('setup-5-starting-still'));
      await page.emulateMedia({ reducedMotion: null });
      await page.getByRole('button', { name: 'Try again' }).waitFor();

      await page.evaluate(() =>
        Object.assign(window, {
          __run: (emit: (message: object) => void) => {
            emit({ type: 'progress', stage: 'download', received: 52, total: 100 });
            return new Promise((_, fail) => {
              setTimeout(
                () => fail(new Error('Coven could not be downloaded. Check your connection.')),
                2_000,
              );
            });
          },
        }),
      );
      await page.getByRole('button', { name: 'Try again' }).click();
      await page.getByText('Downloading Coven… 52%').waitFor();
      await shot(page, name('setup-5-installing'));
      await page.getByRole('alert').waitFor();
      await shot(page, name('setup-6-failed'));

      const signedOut = {
        ok: false,
        engine: 'signed-out',
        claude: 'signed-out',
        chatgpt: 'signed-out',
        claudeInstaller: 'curl -fsSL https://claude.ai/install.sh | bash',
      };
      await report({
        coven: {
          ok: true,
          version: 'coven v0.5.3',
          path: '/Users/fixture/.local/share/opencoven-chat/runtime/0.5.3/bin/coven',
        },
        engine: { ok: true },
        signIn: signedOut,
      });
      await again();
      await page.getByRole('button', { name: 'Sign in with Claude' }).waitFor();
      await shot(page, name('setup-7-two-routes'));
      await page.evaluate(() =>
        Object.assign(window, {
          __run: (emit: (message: object) => void) => {
            emit({
              type: 'link',
              url: `https://claude.ai/oauth/authorize?code=true&state=${'a1b2c3d4'.repeat(12)}`,
            });
            return new Promise(() => {});
          },
        }),
      );
      await page.getByRole('button', { name: 'Sign in with Claude' }).click();
      await page.getByText('If your browser did not open').waitFor();
      await shot(page, name('setup-8-signing-in'));
      await page.close();
    });

    test(`setup held (${scheme}, ${size})`, async ({ browser }) => {
      const page = await browser.newPage({ viewport: VIEWPORTS[size], colorScheme: scheme });
      await installRuntimeFixture(page, { available: false, setupComplete: false });
      await page.addInitScript(() => {
        const host = (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__;
        const invoke = host.invoke;
        let checks = 0;
        host.invoke = async (command, args) => {
          if (command !== 'setup_check') return invoke(command, args);
          if (checks++) throw new Error('Local Coven is busy. Try again shortly.');
          return {
            ...((await invoke(command, args)) as object),
            coven: {
              ok: false,
              databaseProblem:
                'Chat could not recognize the Coven database. Keep your data in place, let active sessions finish, then choose Check again. Support code WARD_SCHEMA_UNKNOWN.',
            },
          };
        };
      });
      await page.goto('/');
      await page.getByRole('alert').waitFor();
      await shot(page, name('setup-9-held'));
      await page.getByRole('button', { name: 'Check again' }).click();
      await page.getByText('Local Coven is busy').waitFor();
      await shot(page, name('setup-10-check-failed'));
      await page.close();
    });

    test(`settings (${scheme}, ${size})`, async ({ browser }) => {
      const page = await open(browser, scheme, size, { seeded: true, update: true });
      await composer(page).waitFor();
      await page.keyboard.press('Meta+Comma');
      const dialog = page.getByRole('dialog', { name: 'Settings' });
      await dialog.waitFor();
      const nav = page.getByRole('navigation', { name: 'Settings sections' });
      for (const section of [
        'General',
        'Model',
        'Chats',
        'Access',
        'Devices',
        'Shortcuts',
        'About',
      ]) {
        await nav.getByRole('button', { name: section, exact: true }).click();
        if (section === 'About') {
          const check = dialog.getByRole('button', { name: 'Check for updates' });
          if (await check.isVisible()) await check.click();
        }
        await shot(page, name(`settings-${section.toLowerCase()}`));
      }
      await page.close();
    });

    test(`settings states (${scheme}, ${size})`, async ({ browser }) => {
      const page = await open(browser, scheme, size, { seeded: true });
      await composer(page).waitFor();
      await page.evaluate(() => {
        const host = window as unknown as {
          __failAccess?: boolean;
          __TAURI_INTERNALS__: {
            invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
          };
        };
        const invoke = host.__TAURI_INTERNALS__.invoke;
        host.__TAURI_INTERNALS__.invoke = async (command, args) => {
          if (command === 'updater_check') throw new Error("Chat couldn't check for updates.");
          if (command === 'setup_check')
            return {
              path: '/Users/fixture/.local/share/opencoven-chat/runtime/0.5.3/bin/coven',
              support: { state: 'qualified', cli: 'coven v0.5.3', source: 'managed' },
            };
          if (command !== 'coven_runtime_familiars') return invoke(command, args);
          if (host.__failAccess) throw new Error('unreadable');
          const familiars = (await invoke(command, args)) as Record<string, unknown>[];
          return familiars.map((familiar) => ({
            ...familiar,
            projectAccess: Array.from({ length: 14 }, (_, i) => ({
              name: i === 1 ? 'nightingale-release-corridor-design-and-evidence' : `project-${i}`,
              path: `/Users/fixture/Documents/GitHub/OpenCoven/worktrees/release-evidence-${i}`,
              access: i < 4 ? 'write' : 'read',
            })),
          }));
        };
      });
      await page.keyboard.press('Meta+Comma');
      const dialog = page.getByRole('dialog', { name: 'Settings' });
      const go = (section: string) =>
        dialog.getByRole('button', { name: section, exact: true }).click();
      await go('Model');
      await dialog.getByRole('combobox', { name: 'Model', exact: true }).selectOption(':custom');
      await dialog.getByRole('textbox', { name: 'Custom model ID' }).fill('--opus');
      await dialog.getByRole('textbox', { name: 'Model rounds' }).fill('0');
      await shot(page, name('settings-model-invalid'));
      await go('Access');
      const refresh = dialog.getByRole('button', { name: 'Refresh project access' });
      await refresh.click();
      await dialog.getByText('14 projects').waitFor();
      await shot(page, name('settings-access-many'));
      await page.evaluate(() => Object.assign(window, { __failAccess: true }));
      await refresh.click();
      await dialog.getByRole('alert').waitFor();
      await shot(page, name('settings-access-failed'));
      await go('About');
      await dialog.getByRole('button', { name: 'Check for updates' }).click();
      await dialog.getByRole('button', { name: 'Check Coven version' }).click();
      await dialog.getByText('coven v0.5.3').scrollIntoViewIfNeeded();
      await shot(page, name('settings-about-checked'));
      await page.close();
    });

    test(`settings permission log (${scheme}, ${size})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: VIEWPORTS[size],
        colorScheme: scheme,
      });
      const page = await context.newPage();
      await installRuntimeFixture(page);
      // The app doesn't hand Settings its log yet, so the built script is given
      // one here. Everything drawn is still the real component and styles.
      let wired = 0;
      await page.route('**/assets/*.js', async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
          /onPermissionLog:\w+\.onPermissionLog/g,
          () => {
            wired += 1;
            return 'onPermissionLog:window.__permissionLog';
          },
        );
        await route.fulfill({ response, body });
      });
      await page.addInitScript(() => {
        const at = Date.parse('2026-12-24T15:04:00Z');
        const one = { approvalId: 'a', familiarId: 'fixture-familiar' };
        const log = Promise.resolve([
          { ...one, at, event: 'finished', outcome: 'completed' },
          {
            ...one,
            at: at - 20_000,
            event: 'action',
            tool: 'Write',
            detail:
              '/Users/fixture/Documents/GitHub/OpenCoven/worktrees/release-evidence/notes/checklist.md',
          },
          {
            ...one,
            at: at - 40_000,
            event: 'allowed',
            device: 'iphone',
            summary: 'Save the release checklist',
          },
          { ...one, at: at - 60_000, event: 'requested', summary: 'Save the release checklist' },
        ]);
        Object.assign(window, { __permissionLog: () => log });
      });
      await page.goto('/');
      await composer(page).waitFor();
      await page.keyboard.press('Meta+Comma');
      const dialog = page.getByRole('dialog', { name: 'Settings' });
      await dialog.getByRole('button', { name: 'Access', exact: true }).click();
      if (!wired) throw new Error('The built script no longer names onPermissionLog.');
      await dialog.getByRole('list', { name: /Permission log/ }).scrollIntoViewIfNeeded();
      await shot(page, name('settings-permission-log'));
      await context.close();
    });

    test(`dialogs (${scheme}, ${size})`, async ({ browser }) => {
      const page = await open(browser, scheme, size, { seeded: true });
      await page.getByRole('heading', { name: 'What is left' }).waitFor();
      await page.getByRole('link', { name: 'the release guide' }).click();
      await page.getByRole('dialog', { name: 'Open this link?' }).waitFor();
      await shot(page, name('dialog-link'));
      await page.getByRole('button', { name: 'Copy address' }).click();
      await shot(page, name('dialog-link-copy'));
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Expand table' }).click();
      await shot(page, name('dialog-table'));
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Preview release-checklist.md' }).click();
      await shot(page, name('dialog-preview'));
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Hand off…', exact: true }).click();
      const handoff = page.getByRole('dialog');
      await handoff.getByRole('radio').first().check();
      await handoff
        .getByRole('textbox', { name: 'Brief' })
        .fill('Find out why the signing step fails, and say which secret it needs.');
      await shot(page, name('dialog-handoff'));
      await handoff.getByRole('textbox', { name: 'Brief' }).fill('Too long. '.repeat(3400));
      await shot(page, name('dialog-handoff-long'));
      await handoff
        .getByRole('textbox', { name: 'Brief' })
        .fill('Find out why the signing step fails, and say which secret it needs.');
      await handoff.getByRole('button', { name: 'Review handoff' }).click();
      await shot(page, name('dialog-handoff-review'));
      await handoff.getByRole('button', { name: 'Back' }).click();
      await handoff.getByRole('button', { name: 'Cancel' }).click();
      await inspectorTab(page, 'Overview');
      await page.getByRole('button', { name: 'Delete chat', exact: true }).click();
      await shot(page, name('dialog-delete'));
      await refuse(page, 'coven_runtime_chat_lifecycle', 'The history folder is read-only.');
      await page.getByRole('button', { name: 'Delete from Chat' }).click();
      await page.getByRole('dialog').getByRole('alert').waitFor();
      await shot(page, name('dialog-delete-failed'));
      await page.getByRole('button', { name: 'Keep chat' }).click();
      await page.close();

      const long = await open(browser, scheme, size, { seeded: true, longLink: true });
      await long.getByRole('link', { name: 'the release guide' }).click();
      await long.getByRole('dialog', { name: 'This link is too long to review' }).waitFor();
      await shot(long, name('dialog-link-long'));
      await long.close();

      const phone = await open(browser, scheme, size, { seeded: true, companion: true });
      await composer(phone).waitFor();
      await phone.keyboard.press('Meta+Comma');
      await phone
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('button', { name: 'Devices', exact: true })
        .click();
      await phone.getByRole('button', { name: 'iPhone companion' }).click();
      await shot(phone, name('dialog-iphone'));
      await phone.getByRole('button', { name: 'My iPhone can’t connect' }).click();
      await phone.getByRole('button', { name: 'Forget paired phones' }).click();
      await shot(phone, name('dialog-iphone-forget'));
      await phone.getByRole('button', { name: 'Forget all phones' }).click();
      await phone.getByText('Companion is off').waitFor();
      await shot(phone, name('dialog-iphone-off'));
      await refuse(phone, 'companion_enable', 'No local network is available. Join Wi-Fi first.');
      await phone.getByRole('button', { name: 'Turn on companion' }).click();
      await phone.getByRole('dialog').getByRole('alert').waitFor();
      await shot(phone, name('dialog-iphone-failed'));
      await phone.close();
    });

    test(`shell (${scheme}, ${size})`, async ({ browser }) => {
      const page = await open(browser, scheme, size, { seeded: true });
      await page.getByRole('heading', { name: 'What is left' }).waitFor();
      await shot(page, name('shell-folded'));
      await select(page, size, 'Wren');
      await composer(page).fill('Look into the signing step');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByRole('button', { name: 'Copy reply' }).waitFor();
      await select(page, size, 'Ibis');
      await composer(page).fill('A half-written thought about triage');
      await select(page, size, 'Moss');
      await familiarList(page);
      await shot(page, name('shell-list-running'));
      await page.evaluate(() => window.__covenFixture.finish?.());
      await shot(page, name('shell-list-finished'));
      await page.getByRole('searchbox', { name: 'Search familiars' }).fill('zebra');
      await shot(page, name('shell-list-nomatch'));
      await page.getByRole('searchbox', { name: 'Search familiars' }).fill('');
      await select(page, size, 'Nightingale');
      await shot(page, name('shell-longname'));
      await page.close();
    });

    test(`inspector (${scheme}, ${size})`, async ({ browser }) => {
      const page = await open(
        browser,
        scheme,
        size,
        { seeded: true, handoffs: true },
        { screenDirectory: true, screen: { refuse: 'The screen did not answer.' } },
      );
      await inspectorTab(page, 'Overview');
      await shot(page, name('inspector-overview'));
      for (const tab of ['Activity', 'Handoffs', 'Screen']) {
        await inspectorTab(page, tab);
        await shot(page, name(`inspector-${tab.toLowerCase()}`));
      }
      await page.close();
      const empty = await open(browser, scheme, size);
      await inspectorTab(empty, 'Handoffs');
      await shot(empty, name('inspector-handoffs-empty'));
      await empty.close();
    });

    test(`transcript and composer (${scheme}, ${size})`, async ({ browser }) => {
      const page = await open(browser, scheme, size, { seeded: true });
      await page.getByRole('heading', { name: 'What is left' }).waitFor();
      const scroll = (end: boolean) =>
        page.locator('.fr-transcript').evaluate((el, to) => {
          el.scrollTop = to ? el.scrollHeight : 0;
        }, end);
      await scroll(false);
      await shot(page, name('transcript-top'));
      await scroll(true);
      await shot(page, name('transcript-bottom'));
      await scroll(false);
      await page.locator('.fr-transcript .fr-disclosure-trigger').first().click();
      await shot(page, name('transcript-tools'));
      await page.keyboard.press('Meta+f');
      await page.getByRole('searchbox', { name: 'Find in conversation' }).fill('release');
      await shot(page, name('composer-find'));
      await page.getByRole('button', { name: 'Close find' }).click();
      await page.getByRole('button', { name: 'Add context' }).click();
      await shot(page, name('composer-context'));
      await page.keyboard.press('Escape');
      await composer(page).click();
      await composer(page).pressSequentially('Ask @W');
      await page.locator('.chat-mention-panel').waitFor();
      await shot(page, name('composer-mention'));
      await page.keyboard.press('Escape');
      await page.getByLabel('Select text attachments').setInputFiles({
        name: 'signing-notes-for-the-december-release.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('# Signing\n\nCheck the secret names first.\n'),
      });
      await composer(page).fill('Compare these notes with the checklist.');
      await shot(page, name('composer-attachment'));
      await composer(page).fill('Compare these notes');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByRole('button', { name: 'Stop run', exact: true }).waitFor();
      await shot(page, name('composer-running'));
      await page.close();
    });

    test(`states (${scheme}, ${size})`, async ({ browser }) => {
      let page = await open(browser, scheme, size);
      await composer(page).waitFor();
      await shot(page, name('state-empty'));
      await page.close();

      page = await open(browser, scheme, size, {}, { available: false, setupComplete: true });
      await page.getByText('No familiar selected').first().waitFor();
      await shot(page, name('state-disconnected'));
      await page.close();

      page = await open(browser, scheme, size, { population: 0 });
      await page.getByRole('button', { name: 'Check for familiars' }).first().waitFor();
      await shot(page, name('state-no-familiars'));
      await page.close();

      page = await open(browser, scheme, size, { seeded: true, readDelay: 6_000 });
      await page.getByText('Loading conversation').waitFor();
      await shot(page, name('state-loading'));
      await page.close();

      page = await open(browser, scheme, size, { seeded: true, archived: true });
      await page.waitForTimeout(500);
      await page.keyboard.press('Meta+Comma');
      await page
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('button', { name: 'Chats', exact: true })
        .click();
      await page.getByRole('checkbox', { name: 'Show archived chats' }).setChecked(true);
      await page.keyboard.press('Escape');
      await shot(page, name('state-archived'));
      await page.close();

      page = await open(browser, scheme, size);
      await composer(page).fill('Is v0.1.12 fully published?');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByRole('button', { name: 'Stop run', exact: true }).click();
      await shot(page, name('state-stopped'));
      await page.close();
    });
  }
}
