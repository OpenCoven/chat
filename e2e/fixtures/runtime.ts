import type { Page } from '@playwright/test';

/** A command the window sent to the host, with its arguments (channels left out). */
export type FixtureRequest = { command: string; args: Record<string, unknown> };

declare global {
  interface Window {
    __covenFixture: {
      calls: string[];
      inputs?: unknown[];
      finish?: (nextSessionId?: string) => void;
      /** Ends the open run with this error, as a harness that exits badly does. */
      fail?: (message: string) => void;
      finishBusyCheck?: () => void;
      /** Append to both the active channel and the eventual saved transcript. */
      appendDelta?: (text: string) => void;
      /** Mission, screen and lifecycle requests in order, for journeys to read back. */
      requests?: FixtureRequest[];
      pushPhone?: (event: import('../../src/lib/companion-runs').CompanionRunEvent) => void;
      /**
       * Sends an answer down the open `mission_watch` channel for the mission it
       * names, as Coven would; an answer that names no mission goes to every one.
       */
      pushMission?: (answer: unknown) => void;
    };
    /** Overrides the first familiar's name, for layout tests with long names. */
    __fixtureFamiliarName?: string;
    __fixtureReadDelayMs?: number;
    /** Publish a new canonical sibling on init, including turns that are stopped. */
    __fixtureSiblingId?: string;
    /** Addresses the window asked the host to open, in order. */
    __openedLinks?: unknown[];
    /**
     * Whether the Coven CLI answers right now. Unset, it follows the fixture's
     * `available` option and what first-run setup installed. A journey sets it
     * to take Coven away (or bring it back) while the window is open.
     */
    __fixtureCovenAvailable?: boolean;
    /** Makes Chat's handoff records unreadable, as a damaged file would. */
    __fixtureHandoffsUnreadable?: boolean;
  }
}

/**
 * Coven's answers to the mission commands, in the order the window asks.
 * Each list's last answer repeats once the list runs out. The shapes are the
 * ones `src/lib/missions.ts` checks; anything else would be dropped there.
 */
export type MissionScript = {
  prepare: Record<string, unknown>[];
  submit?: Record<string, unknown>[];
  get?: Record<string, unknown>[];
  cancel?: Record<string, unknown>[];
  list?: Record<string, unknown>[];
  /** Folder listings by path (`''` is the project); the default holds README.md. */
  readable?: Record<string, Record<string, unknown>>;
};

/**
 * What the screen server behind `coven_screen_connect` does. `rfb` speaks the
 * RFB 3.8 handshake with no authentication (RFC 6143) and names its desktop;
 * with `ard`, it is a Mac as the host's gate leaves it: it offers only Apple
 * Remote Desktop sign-in (security type 30), sends Diffie-Hellman parameters,
 * and records the length of the viewer's encrypted answer as a
 * `screen_ard_answer` request. `refuse` is a host-reported failure, given as
 * the host's own message.
 */
export type ScreenScript =
  | { rfb: { desktopName: string; ard?: boolean; refuseSignIn?: boolean } }
  | { refuse: string };

export type RuntimeFixtureOptions = {
  /** Whether the Coven CLI answers. Default true. */
  available?: boolean;
  reply?: string;
  /** How many familiars Coven already knows. Default 1. */
  population?: number;
  /** Their names, in the same order. A gap keeps the numbered default. */
  names?: string[];
  orders?: string[];
  /** When set, these frames replace the single assistant reply. */
  stream?: Record<string, unknown>[];
  observerFailure?: boolean;
  /** First-run setup's own answer. Defaults to `available`. */
  setupComplete?: boolean;
  /** Coven is already on this computer when setup first checks. Default false. */
  covenInstalled?: boolean;
  /** Hold a manual recheck at the database warning until the test releases it. */
  busyDatabase?: boolean;
  /**
   * An engine already on this computer that is older than Chat needs, as
   * `coven engine status` reports it. `override` when `COVEN_ENGINE_BIN` chose it.
   */
  olderEngine?: { version?: string; override?: boolean };
  /** Requests the host says are open. Allowing one holds its turn open until Stop. */
  approvals?: Record<string, unknown>[];
  missions?: MissionScript;
  /** One server for every connect, or one per connect in order, the last repeating. */
  screenDirectory?: boolean;
  screen?: ScreenScript | ScreenScript[];
};

/**
 * Stands in for the desktop host at the Tauri IPC boundary, so the real
 * window runs against host answers instead of stubbed React state. Either
 * pass an options object, or the original positional arguments.
 */
/**
 * Rests the pointer over the chat after each navigation, as a person reading it
 * would. On Linux CI, Chromium treats a pointer that never moved as resting at
 * the window's corner, inside the folded familiar list, so the list revealed
 * over the panels and covered whatever a test clicked next.
 */
export function restPointerAfterLoad(page: Page) {
  const goto = page.goto.bind(page);
  const reload = page.reload.bind(page);
  page.goto = async (...args: Parameters<Page['goto']>) => {
    const response = await goto(...args);
    await restPointerClear(page);
    return response;
  };
  page.reload = async (...args: Parameters<Page['reload']>) => {
    const response = await reload(...args);
    await restPointerClear(page);
    return response;
  };
}

/**
 * Moves the pointer to the chat side of the window, clear of the familiar list,
 * and waits for a list it had revealed to finish folding.
 */
export async function restPointerClear(page: Page) {
  const viewport = page.viewportSize();
  if (!viewport) return;
  const mirrored = await page.evaluate(() => document.documentElement.dir === 'rtl');
  await page.mouse.move(mirrored ? 40 : viewport.width - 40, Math.round(viewport.height / 2));
  await page.waitForFunction(
    () =>
      !document.querySelector('.fr-sidebar[data-peek]') &&
      document
        .getAnimations()
        .every(
          (animation) =>
            animation.playState !== 'running' ||
            animation.effect?.getTiming().iterations === Number.POSITIVE_INFINITY,
        ),
  );
}

export async function installRuntimeFixture(
  page: Page,
  options?: RuntimeFixtureOptions,
): Promise<void>;
export async function installRuntimeFixture(
  page: Page,
  available?: boolean,
  reply?: string,
  population?: number,
  stream?: Record<string, unknown>[],
  observerFailure?: boolean,
  setupComplete?: boolean,
  approvals?: Record<string, unknown>[],
): Promise<void>;
export async function installRuntimeFixture(
  page: Page,
  first: boolean | RuntimeFixtureOptions = true,
  reply = 'Streamed through the Coven boundary.',
  population = 1,
  // When set, these frames replace the single assistant reply so a test can
  // stream the structured tool shapes the runtime documents.
  stream?: Record<string, unknown>[],
  observerFailure = false,
  // First-run setup's own answer. It normally follows `available`; a test of
  // the chat's disconnected state sets it so Coven goes missing after setup.
  setupComplete?: boolean,
  // Requests the host says are open. Allowing one holds its turn open until Stop.
  approvals: Record<string, unknown>[] = [],
) {
  const options: RuntimeFixtureOptions =
    typeof first === 'object'
      ? first
      : {
          available: first,
          reply,
          population,
          observerFailure,
          approvals,
          ...(stream ? { stream } : {}),
          ...(setupComplete === undefined ? {} : { setupComplete }),
        };
  const available = options.available ?? true;
  restPointerAfterLoad(page);
  await page.addInitScript(
    ({
      ready,
      reply,
      population,
      names,
      orders,
      stream,
      observerFailure,
      setupComplete,
      approvals,
      missions,
      screen,
      screenDirectory,
      covenInstalled,
      busyDatabase,
      olderEngine,
    }) => {
      const nameOf = (index: number) =>
        names?.[index] ??
        (index ? `Familiar ${index}` : (window.__fixtureFamiliarName ?? 'Local familiar'));
      const portrait = document.createElement('canvas');
      portrait.width = 2;
      portrait.height = 2;
      const paint = portrait.getContext('2d');
      if (!paint) throw new Error('Cannot create the PNG avatar fixture.');
      paint.fillStyle = '#9386d0';
      paint.fillRect(0, 0, 2, 2);
      const avatarUrl = portrait.toDataURL('image/png');
      const callbacks = new Map<number, (data: unknown) => void>();
      let callbackId = 0;
      let setupChecks = 0;
      let rejectRun: ((error: Error) => void) | undefined;
      // Whether a run is open: the host refuses lifecycle changes until it ends.
      let running = false;
      type FixtureHead = {
        session: {
          id: string;
          title: string;
          harness: string;
          status: string;
          familiarId: string;
          updatedAt: string;
          projectRoot: string;
          archived?: boolean;
        };
        events: Record<string, unknown>[];
      };
      type FixtureHandoff = {
        runId: string;
        fromFamiliarId: string;
        fromSessionId: string | null;
        toFamiliarId: string;
        toSessionId: string | null;
        startedMs: number;
        status: string;
        events: Record<string, unknown>[];
      };
      const saved = localStorage.getItem('coven-browser-fixture');
      // This key is the test harness's stand-in for the host's own storage,
      // which in the desktop app lives outside the webview. It is not the
      // window's storage, and the journeys' privacy checks leave it out.
      const state: {
        heads: Record<string, FixtureHead>;
        calls: string[];
        inputs: unknown[];
        /** Session ids deleted from Chat; never listed or read again. */
        tombstones?: string[];
        /** What first-run setup has done, kept across reloads like a real install. */
        setup?: { coven: boolean; engine: boolean; signedIn: boolean };
        created?: { id: string; displayName: string }[];
        /** Per-familiar count of chats started, so a new chat gets a new id. */
        started?: Record<string, number>;
        /** Chat's saved copies of sent files, by `<session>:<slot>`. */
        retained?: Record<string, string>;
        /** Chat's handoff records, oldest first (`chat_handoffs.rs`). */
        handoffs?: FixtureHandoff[];
      } = saved ? JSON.parse(saved) : { heads: {}, calls: [], inputs: [] };
      state.tombstones ??= [];
      state.setup ??= { coven: covenInstalled, engine: false, signedIn: false };
      state.created ??= [];
      state.started ??= {};
      state.retained ??= {};
      state.handoffs ??= [];
      const setup = state.setup;
      const persist = () => localStorage.setItem('coven-browser-fixture', JSON.stringify(state));
      const requests: { command: string; args: Record<string, unknown> }[] = [];
      window.__covenFixture = { calls: state.calls, inputs: state.inputs, requests };
      const record = (command: string, args: Record<string, unknown>) => {
        const plain: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(args)) {
          if (key !== 'onEvent' && key !== 'onFrame') plain[key] = value;
        }
        requests.push({ command, args: plain });
      };
      const covenAnswers = () =>
        window.__fixtureCovenAvailable ?? (ready || (setup.coven && setup.engine));
      const channelCallback = (channel: unknown) => {
        if (
          typeof channel !== 'object' ||
          !channel ||
          !('id' in channel) ||
          typeof channel.id !== 'number'
        )
          throw new Error('Invalid channel.');
        const callback = callbacks.get(channel.id);
        if (!callback) throw new Error('Channel callback not registered.');
        return callback;
      };

      // Missions: Coven's scripted answers, in order, the last one repeating.
      const missionScript = missions ?? undefined;
      const answered: Record<string, number> = {};
      const nextAnswer = (kind: string, list: Record<string, unknown>[] | undefined) => {
        if (!list?.length) throw new Error(`Unexpected mission command: ${kind}`);
        const at = answered[kind] ?? 0;
        answered[kind] = at + 1;
        return list[Math.min(at, list.length - 1)];
      };
      // One watch per mission, as the host keeps them (`mission_watch` and
      // `mission_watch_stop` in src-tauri/src/chat_missions.rs).
      const watchers: {
        missionId: unknown;
        send: (answer: unknown) => void;
        end: () => void;
      }[] = [];
      const missionOf = (answer: unknown) => {
        if (typeof answer !== 'object' || !answer) return undefined;
        const { missionId, mission } = answer as { missionId?: unknown; mission?: unknown };
        if (missionId !== undefined) return missionId;
        return typeof mission === 'object' && mission
          ? (mission as { missionId?: unknown }).missionId
          : undefined;
      };
      window.__covenFixture.pushMission = (answer) => {
        const id = missionOf(answer);
        for (const watcher of watchers)
          if (id === undefined || watcher.missionId === id) watcher.send(answer);
      };

      // Screens: one relay per connect, speaking the script's server.
      type Relay = { send: (bytes: number[]) => void; close: () => void };
      const relays = new Map<string, Relay>();
      let cloudSignedIn = false;
      const cloudAccount = {
        accountId: 'fixture',
        email: 'alex@example.invalid',
        subscribed: true,
        machines: [
          { id: 'design', name: 'Design desktop', status: 'ready' },
          { id: 'research', name: 'Research', status: 'sleeping' },
          { id: 'worker', name: 'Build worker', status: 'headless' },
        ],
      };
      let relayCount = 0;
      const screens = screen ? (Array.isArray(screen) ? screen : [screen]) : [];
      let connects = 0;
      const openRelay = (
        channel: unknown,
        desktopName: string,
        ard: boolean,
        refuseSignIn: boolean,
      ): string => {
        const callback = channelCallback(channel);
        let index = 0;
        let buttons = 0;
        // The host answers after a network round trip, never inside the call
        // that asked; the index keeps the frames in order.
        const frame = (tag: number, payload: number[] = []) => {
          const at = index++;
          const message = new Uint8Array([tag, ...payload]).buffer;
          setTimeout(() => callback({ index: at, message }), 0);
        };
        const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));
        const u16 = (value: number) => [(value >> 8) & 255, value & 255];
        const u32 = (value: number) => [
          (value >>> 24) & 255,
          (value >>> 16) & 255,
          (value >>> 8) & 255,
          value & 255,
        ];
        // RFB 3.8 (RFC 6143 §7.1–7.3): version, security type None, result, ServerInit.
        // With `ard`, type 30 instead, whose answer is 128 bytes of encrypted
        // credentials and the viewer's 128-byte public key.
        let stage: 'version' | 'security' | 'ard' | 'init' | 'normal' = 'version';
        let pending: number[] = [];
        const need = {
          version: 12,
          security: 1,
          ard: 256,
          init: 1,
          normal: Number.POSITIVE_INFINITY,
        };
        // The 1024-bit MODP prime of RFC 2409 §6.2, as Apple's servers send.
        const prime = Array.from(
          (
            'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD' +
            'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED' +
            'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE65381FFFFFFFFFFFFFFFF'
          ).match(/../g) ?? [],
          (byte) => Number.parseInt(byte, 16),
        );
        const serverKey = [...new Array(127).fill(0), 2];
        const id = `screen-${++relayCount}`;
        frame(1);
        frame(0, ascii('RFB 003.008\n'));
        relays.set(id, {
          send(bytes) {
            // noVNC flushes each input separately. Observe only the event
            // kind and mouse position, never typed characters or credentials.
            if (stage === 'normal' && screenDirectory) {
              if (bytes[0] === 4 && bytes.length === 8) record('screen_key', { down: bytes[1] });
              if (bytes[0] === 5 && bytes.length === 6 && buttons !== bytes[1]) {
                buttons = bytes[1] ?? 0;
                const view = new DataView(Uint8Array.from(bytes).buffer);
                record('screen_click', { buttons, x: view.getUint16(2), y: view.getUint16(4) });
              }
            }
            pending = [...pending, ...bytes];
            while (stage !== 'normal' && pending.length >= need[stage]) {
              const received = pending.length;
              pending = pending.slice(need[stage]);
              if (stage === 'version') {
                frame(0, ard ? [1, 30] : [1, 1]);
                stage = 'security';
              } else if (stage === 'security' && ard) {
                frame(0, [...u16(2), ...u16(prime.length), ...prime, ...serverKey]);
                stage = 'ard';
              } else if (stage === 'security' || stage === 'ard') {
                if (stage === 'ard') record('screen_ard_answer', { bytes: received });
                if (stage === 'ard' && refuseSignIn) {
                  const reason = ascii('Untrusted server diagnostic');
                  frame(0, [...u32(1), ...u32(reason.length), ...reason]);
                  stage = 'normal';
                  return;
                }
                frame(0, u32(0));
                stage = 'init';
              } else {
                const name = ascii(desktopName);
                frame(0, [
                  ...u16(64),
                  ...u16(48),
                  // 32 bpp, depth 24, little-endian, true colour, 255 maxima, shifts 16/8/0.
                  32,
                  24,
                  0,
                  1,
                  ...u16(255),
                  ...u16(255),
                  ...u16(255),
                  16,
                  8,
                  0,
                  0,
                  0,
                  0,
                  ...u32(name.length),
                  ...name,
                ]);
                stage = 'normal';
                if (screenDirectory) {
                  // One RFB raw rectangle in noVNC's requested 32-bit format.
                  frame(0, [
                    0,
                    0,
                    ...u16(1),
                    ...u16(0),
                    ...u16(0),
                    ...u16(64),
                    ...u16(48),
                    ...u32(0),
                    ...Array.from({ length: 64 * 48 }, (_, pixel) => [
                      (pixel % 64) * 3,
                      Math.floor(pixel / 64) * 4,
                      120,
                      0,
                    ]).flat(),
                  ]);
                }
              }
            }
            // After the handshake the client's requests need no answer here.
            if (stage === 'normal') pending = [];
          },
          close() {
            frame(2, u16(1000));
            relays.delete(id);
          },
        });
        return id;
      };

      Object.defineProperty(window, '__TAURI_EVENT_PLUGIN_INTERNALS__', {
        value: { unregisterListener() {} },
      });
      // The engine step of `setup_check`, in the shape `Engine::report` gives it
      // (src-tauri/src/setup.rs): an older engine counts as installed but not
      // ready, and one that COVEN_ENGINE_BIN chose comes with no command, since
      // nothing Chat installs would be used.
      const ENGINE_VERSION = '0.9.4';
      const engineReport = () => {
        const ready = setupComplete || setup.engine;
        const older = ready ? null : olderEngine;
        const version = ready ? ENGINE_VERSION : older?.version;
        return {
          ok: ready,
          installed: ready || Boolean(older),
          required: ENGINE_VERSION,
          ...(version ? { version } : {}),
          ...(older?.override
            ? { override: true }
            : {
                command: `coven engine install --version ${ENGINE_VERSION} --sha256 6f8fa0c0c7a2b910046dc793b86b217c81817409ca819e3c065aea34c03bb266`,
              }),
        };
      };
      Object.defineProperty(window, '__TAURI_INTERNALS__', {
        value: {
          // What the host describes about the window; setTitle needs its label.
          metadata: { currentWindow: { label: 'main' } },
          transformCallback(callback: (data: unknown) => void) {
            callbacks.set(++callbackId, callback);
            return callbackId;
          },
          unregisterCallback(id: number) {
            callbacks.delete(id);
          },
          async invoke(command: string, args: Record<string, unknown> = {}) {
            window.__covenFixture.calls.push(command);
            persist();
            switch (command) {
              case 'plugin:event|listen':
                if (observerFailure) throw new Error('Fixture observer unavailable');
                if (args.event === 'companion-run' && typeof args.handler === 'number') {
                  const id = args.handler;
                  window.__covenFixture.pushPhone = (payload) => {
                    const listener = callbacks.get(id);
                    if (!listener) throw new Error('Missing companion listener');
                    listener({ event: 'companion-run', id, payload });
                  };
                }
                return 1;
              case 'plugin:event|unlisten':
              case 'companion_active_run':
                return null;
              case 'setup_check': {
                if (busyDatabase && ++setupChecks <= 2) {
                  if (setupChecks === 2) {
                    await new Promise<void>((resolve) => {
                      window.__covenFixture.finishBusyCheck = resolve;
                    });
                  }
                  return {
                    platform: { ok: true, os: 'macos' },
                    coven: {
                      ok: false,
                      databaseProblem:
                        'Coven was still writing to its database while Chat checked it. Wait a few seconds, then choose Check again. Support code WARD_BUSY.',
                    },
                    engine: { ok: false },
                    signIn: {
                      ok: false,
                      engine: 'missing',
                      claude: 'missing',
                      chatgpt: 'missing',
                      claudeInstaller: 'curl -fsSL https://claude.ai/install.sh | bash',
                    },
                    familiar: { ok: false, count: 0 },
                  };
                }
                const familiars = setupComplete ? 1 : (state.created?.length ?? 0);
                return {
                  platform: { ok: true, os: 'macos' },
                  coven:
                    setupComplete || setup.coven ? { ok: true, version: 'fixture' } : { ok: false },
                  engine: engineReport(),
                  signIn: {
                    ok: setupComplete || setup.signedIn,
                    engine: setupComplete ? 'signed-in' : 'missing',
                    claude: 'missing',
                    chatgpt: setup.signedIn ? 'signed-in' : 'missing',
                    claudeInstaller: 'curl -fsSL https://claude.ai/install.sh | bash',
                  },
                  familiar: { ok: familiars > 0, count: familiars },
                };
              }
              case 'coven_runtime_status':
                return covenAnswers()
                  ? {
                      available: true,
                      version: 'fixture',
                      transport: 'cli',
                      sdkHealth: 'unavailable',
                    }
                  : {
                      available: false,
                      error: 'Coven CLI is not installed. Install Coven CLI, then retry.',
                      setup: 'install-cli',
                    };
              case 'coven_runtime_familiars':
                return [
                  ...Array.from({ length: population }, (_, index) => ({
                    id: index ? `fixture-familiar-${index}` : 'fixture-familiar',
                    name: nameOf(index),
                    displayName: nameOf(index),
                    order: orders?.[index],
                    role: index ? 'Research' : 'Design steward',
                    workspace: `/fixture/familiars/${index}/workspace`,
                    projectAccess: index
                      ? [{ name: 'private', path: `/fixture/private/${index}`, access: 'read' }]
                      : [
                          {
                            name: 'workspace',
                            path: '/fixture/familiars/0/workspace',
                            access: 'write',
                          },
                          {
                            name: 'workspace',
                            path: '/fixture/projects/library/workspace',
                            access: 'read',
                          },
                          { name: 'workspace', path: '/fixture/workspace', access: 'write' },
                        ],
                    description:
                      population > 1
                        ? 'A detailed familiar purpose. '.repeat(100)
                        : 'Native-boundary browser fixture',
                    avatarUrl,
                  })),
                  // Familiars first-run setup created, with the workspace Coven makes.
                  ...(state.created ?? []).map((familiar) => ({
                    id: familiar.id,
                    name: familiar.displayName,
                    displayName: familiar.displayName,
                    workspace: `/fixture/familiars/${familiar.id}/workspace`,
                    projectAccess: [],
                    description: 'Created during first-run setup',
                  })),
                ];
              case 'coven_runtime_sessions':
                return Object.values(state.heads).map((head) => head.session);
              case 'coven_runtime_read': {
                if (typeof args.id === 'string' && state.tombstones?.includes(args.id))
                  throw new Error(
                    'This chat was deleted from Chat. Coven keeps its own record of the session.',
                  );
                const selected = Object.values(state.heads).find(
                  (head) => head.session.id === args.id,
                );
                if (!selected) throw new Error('Unexpected session read.');
                // After a reply the host can return the new turn alone, once its own
                // message names the chat on screen as the one it continued.
                const turn = (selected.events ?? []).filter(
                  (event) => event.session_id === selected.session.id,
                );
                const alone =
                  args.tailOnly === true &&
                  (args.depth ?? 1) === 1 &&
                  Boolean(args.parent) &&
                  turn.some(
                    (event) =>
                      event.source === 'chat-input' && event.parent_session_id === args.parent,
                  );
                const answer = alone
                  ? { ...selected, events: turn, hasMore: false, appendedTo: args.parent }
                  : selected;
                // A real read goes through the CLI and takes a moment; the composer
                // is turned off until it's done.
                if (window.__fixtureReadDelayMs) {
                  return new Promise((resolve) =>
                    setTimeout(() => resolve(answer), window.__fixtureReadDelayMs),
                  );
                }
                return answer;
              }
              case 'coven_runtime_read_attachment': {
                record(command, args);
                const copy = state.retained?.[`${String(args.source)}:${String(args.index)}`];
                if (copy === undefined)
                  throw new Error('Chat no longer has a saved copy of this file.');
                return copy;
              }
              case 'coven_runtime_chat_lifecycle': {
                record(command, args);
                if (running)
                  throw new Error(
                    'Wait for the active Coven run and cancellation cleanup before changing chats.',
                  );
                const head = Object.values(state.heads).find(
                  (candidate) => candidate.session.id === args.id,
                );
                if (!head) throw new Error('This conversation is no longer this familiar’s chat.');
                if (args.lifecycle === 'deleted') {
                  state.tombstones?.push(head.session.id);
                  delete state.heads[head.session.familiarId];
                } else if (args.lifecycle === 'archived' || args.lifecycle === 'active') {
                  head.session = { ...head.session, archived: args.lifecycle === 'archived' };
                } else throw new Error('Unknown chat lifecycle.');
                persist();
                return null;
              }
              case 'setup_run': {
                const step = args.step;
                if (
                  typeof args.runId !== 'string' ||
                  (step !== 'install_coven' &&
                    step !== 'install_engine' &&
                    step !== 'sign_in_chatgpt')
                )
                  throw new Error('Invalid setup boundary.');
                if (step === 'install_engine' && !setup.engine && olderEngine?.override)
                  throw new Error(
                    'COVEN_ENGINE_BIN points to an engine older than Coven Chat needs. Update that engine or remove the variable, then reopen Coven Chat.',
                  );
                const callback = channelCallback(args.onEvent);
                const events =
                  step === 'install_coven'
                    ? [
                        { type: 'progress', stage: 'download', received: 0, total: 100 },
                        { type: 'progress', stage: 'download', received: 50, total: 100 },
                        { type: 'progress', stage: 'download', received: 100, total: 100 },
                        { type: 'progress', stage: 'install' },
                      ]
                    : step === 'install_engine'
                      ? [
                          { type: 'line', text: 'Downloading coven-code 0.8.0' },
                          { type: 'line', text: 'Engine ready' },
                        ]
                      : [{ type: 'line', text: 'Signed in to ChatGPT.' }];
                events.forEach((message, index) => {
                  callback({ index, message });
                });
                callback({ index: events.length, end: true });
                if (step === 'install_coven') setup.coven = true;
                else if (step === 'install_engine') setup.engine = true;
                else setup.signedIn = true;
                persist();
                return step === 'install_coven'
                  ? { version: 'fixture' }
                  : step === 'install_engine'
                    ? { installed: true }
                    : null;
              }
              case 'setup_create_familiar': {
                const name = String(args.name ?? '').trim();
                const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
                if (!/[a-z0-9]/.test(id))
                  throw new Error('A familiar name needs at least one letter or number.');
                if (state.created?.some((familiar) => familiar.id === id))
                  throw new Error(`A familiar named ${name} already exists.`);
                const familiar = { id, displayName: name };
                state.created?.push(familiar);
                persist();
                return familiar;
              }
              case 'coven_runtime_handoffs': {
                if (window.__fixtureHandoffsUnreadable)
                  throw new Error(
                    "Chat's handoff records are unreadable, so they were left unchanged.",
                  );
                const handoffs = (state.handoffs ?? [])
                  .filter(
                    (item) =>
                      item.fromFamiliarId === args.familiarId ||
                      item.toFamiliarId === args.familiarId,
                  )
                  .reverse();
                return { handoffs };
              }
              case 'coven_runtime_send': {
                const input = args.input;
                window.__covenFixture.inputs?.push(input);
                const channel = args.onEvent;
                if (
                  typeof input !== 'object' ||
                  !input ||
                  !('prompt' in input) ||
                  !('runId' in input) ||
                  !('familiarId' in input) ||
                  typeof input.familiarId !== 'string' ||
                  typeof input.prompt !== 'string' ||
                  typeof channel !== 'object' ||
                  !channel ||
                  !('id' in channel) ||
                  typeof channel.id !== 'number'
                )
                  throw new Error('Invalid send boundary.');
                const callback = callbacks.get(channel.id);
                if (!callback) throw new Error('Stream callback not registered.');
                const familiarId = input.familiarId;
                const current = state.heads[familiarId];
                if (
                  (current &&
                    (!('sessionId' in input) || input.sessionId !== current.session.id)) ||
                  (!current && 'sessionId' in input && input.sessionId)
                )
                  throw new Error('Send must resume this familiar canonical head.');
                if (current?.session.archived)
                  throw new Error('Restore this archived chat before sending a message.');
                // The host checks the sender against its own records, then names it.
                const handoff =
                  'handoff' in input && typeof input.handoff === 'object' && input.handoff
                    ? (input.handoff as { fromFamiliarId: string; fromSessionId?: string })
                    : undefined;
                if (
                  handoff &&
                  (state.heads[handoff.fromFamiliarId]?.session.id ?? null) !==
                    (handoff.fromSessionId ?? null)
                )
                  throw new Error(
                    "The chat you're handing off from has changed since this view loaded. Reopen it from the sidebar, then hand off again.",
                  );
                // A familiar's first chat keeps the id earlier tests know; a chat
                // started after a delete gets a new one, as the CLI would.
                const started = state.started?.[familiarId] ?? 0;
                if (!current && state.started) state.started[familiarId] = started + 1;
                const session = (current && window.__fixtureSiblingId
                  ? { ...current.session, id: window.__fixtureSiblingId }
                  : current?.session) ?? {
                  id: started ? `head-${familiarId}-${started + 1}` : `head-${familiarId}`,
                  title: 'A real runtime boundary fixture',
                  harness:
                    'harness' in input && typeof input.harness === 'string'
                      ? input.harness
                      : 'coven-code',
                  status: 'completed',
                  familiarId: input.familiarId,
                  updatedAt: '2026-09-15T00:00:00Z',
                  projectRoot: '/fixture/workspace',
                };
                const events: Record<string, unknown>[] = [
                  { type: 'system', subtype: 'init', session_id: session.id },
                  {
                    type: 'user',
                    // The host marks what the person typed, which is what lets a
                    // sent file's card open Chat's saved copy.
                    source: 'chat-input',
                    session_id: session.id,
                    parent_session_id: 'sessionId' in input ? input.sessionId : null,
                    attachments:
                      'attachments' in input && Array.isArray(input.attachments)
                        ? input.attachments.map((file: { name: string; bytes: number[] }) => ({
                            name: file.name,
                            size: file.bytes.length,
                          }))
                        : [],
                    ...(handoff
                      ? {
                          handoff: {
                            from_familiar_id: handoff.fromFamiliarId,
                            from_name:
                              handoff.fromFamiliarId === 'fixture-familiar'
                                ? 'Local familiar'
                                : handoff.fromFamiliarId.replace('fixture-familiar-', 'Familiar '),
                            from_session_id: handoff.fromSessionId ?? null,
                          },
                        }
                      : {}),
                    message: { content: [{ type: 'text', text: input.prompt }] },
                  },
                  ...(stream
                    ? stream.map((frame) => ({ ...frame, session_id: session.id }))
                    : [
                        {
                          type: 'assistant',
                          session_id: session.id,
                          message: {
                            content: [{ type: 'text', text: reply }],
                          },
                        },
                      ]),
                ];
                state.heads[familiarId] = {
                  session,
                  events: [...(current?.events ?? []), ...events],
                };
                const handoffRecord: FixtureHandoff | undefined = handoff && {
                  runId: String(input.runId),
                  fromFamiliarId: handoff.fromFamiliarId,
                  fromSessionId: handoff.fromSessionId ?? null,
                  toFamiliarId: familiarId,
                  toSessionId: session.id,
                  startedMs: Date.now(),
                  status: 'working',
                  events,
                };
                if (handoffRecord) state.handoffs?.push(handoffRecord);
                if ('attachments' in input && Array.isArray(input.attachments)) {
                  input.attachments.forEach((file: { bytes: number[] }, slot: number) => {
                    if (state.retained)
                      state.retained[`${session.id}:${slot}`] = new TextDecoder().decode(
                        new Uint8Array(file.bytes),
                      );
                  });
                }
                persist();
                events.forEach((message, index) => {
                  callback({ index, message });
                });
                running = true;
                window.__covenFixture.appendDelta = (text) => {
                  const message = { type: 'text_delta', session_id: session.id, text };
                  const index = events.length;
                  events.push(message);
                  callback({ index, message });
                };
                return new Promise((resolve, reject) => {
                  rejectRun = (error) => {
                    delete window.__covenFixture.appendDelta;
                    running = false;
                    if (handoffRecord) {
                      handoffRecord.status = 'stopped';
                      persist();
                    }
                    reject(error);
                  };
                  window.__covenFixture.fail = (message) => rejectRun?.(new Error(message));
                  window.__covenFixture.finish = (nextSessionId) => {
                    delete window.__covenFixture.appendDelta;
                    running = false;
                    if (handoffRecord) handoffRecord.status = 'finished';
                    events.push({ type: 'result', session_id: session.id, is_error: false });
                    const completedSession = nextSessionId
                      ? { ...session, id: nextSessionId }
                      : session;
                    const completedEvents = nextSessionId
                      ? events.map((event) => ({ ...event, session_id: nextSessionId }))
                      : events;
                    state.heads[familiarId] = {
                      session: completedSession,
                      // A persisted transcript can contain non-rendered metadata absent
                      // from live output; its index-based message IDs then change.
                      events: [
                        ...(nextSessionId
                          ? [{ type: 'system', subtype: 'persisted-metadata' }]
                          : []),
                        ...(current?.events ?? []),
                        ...completedEvents,
                      ],
                    };
                    persist();
                    callback({
                      index: completedEvents.length - 1,
                      message: completedEvents[completedEvents.length - 1],
                    });
                    callback({ index: completedEvents.length, end: true });
                    resolve({ runId: input.runId, events: completedEvents });
                  };
                });
              }
              case 'coven_runtime_cancel':
                rejectRun?.(new Error('You stopped this run.'));
                return null;
              case 'coven_runtime_approvals':
                return approvals;
              case 'coven_runtime_allow':
                approvals.length = 0;
                running = true;
                return new Promise((_, reject) => {
                  rejectRun = (error) => {
                    running = false;
                    reject(error);
                  };
                });
              case 'mission_prepare':
                record(command, args);
                return nextAnswer('prepare', missionScript?.prepare);
              case 'mission_readable':
                record(command, args);
                return (
                  missionScript?.readable?.[String(args.folder)] ?? {
                    path: args.folder,
                    entries: [
                      { name: 'README.md', path: 'README.md', folder: false, selectable: true },
                    ],
                    more: false,
                  }
                );
              case 'mission_list':
                record(command, args);
                return missionScript?.list ?? [];
              case 'mission_submit':
                record(command, args);
                return nextAnswer('submit', missionScript?.submit);
              case 'mission_get':
                record(command, args);
                return nextAnswer('get', missionScript?.get);
              case 'mission_cancel':
                record(command, args);
                return nextAnswer('cancel', missionScript?.cancel);
              case 'mission_watch': {
                record(command, args);
                const callback = channelCallback(args.onEvent);
                let index = 0;
                // Coven keeps the watch open until the window stops it.
                return new Promise<null>((resolve) => {
                  watchers.push({
                    missionId: args.missionId,
                    send: (answer) => callback({ index: index++, message: answer }),
                    end: () => resolve(null),
                  });
                });
              }
              case 'mission_watch_stop':
                record(command, args);
                for (let at = watchers.length - 1; at >= 0; at--) {
                  if (watchers[at]?.missionId !== args.missionId) continue;
                  watchers[at]?.end();
                  watchers.splice(at, 1);
                }
                return null;
              case 'mission_remove':
                record(command, args);
                return null;
              case 'coven_screen_saved_devices':
                return [];
              case 'coven_screen_devices':
                return screenDirectory
                  ? [
                      {
                        id: 'studio',
                        name: 'Studio Mac',
                        os: 'macOS',
                        online: true,
                        compatible: true,
                      },
                      {
                        id: 'laptop',
                        name: 'MacBook Air',
                        os: 'macOS',
                        online: false,
                        compatible: true,
                      },
                      {
                        id: 'linux',
                        name: 'Build server',
                        os: 'linux',
                        online: true,
                        compatible: false,
                      },
                    ]
                  : [];
              case 'coven_screen_credentials':
                return null;
              case 'coven_screen_sign_in':
                cloudSignedIn = true;
                return cloudAccount;
              case 'coven_screen_sign_out':
                cloudSignedIn = false;
                return null;
              case 'coven_screen_account':
                return cloudSignedIn ? cloudAccount : null;
              case 'coven_screen_connect': {
                record(command, args);
                const server = screens[Math.min(connects++, screens.length - 1)];
                if (!server) throw new Error('Unexpected native command: coven_screen_connect');
                if ('refuse' in server) throw new Error(server.refuse);
                return openRelay(
                  args.onFrame,
                  server.rfb.desktopName,
                  server.rfb.ard === true,
                  server.rfb.refuseSignIn === true,
                );
              }
              case 'coven_screen_send': {
                const relay = relays.get(String(args.id));
                if (!relay) throw new Error('This screen is no longer connected.');
                relay.send(Array.isArray(args.bytes) ? (args.bytes as number[]) : []);
                return null;
              }
              case 'coven_screen_disconnect':
                record(command, args);
                relays.get(String(args.id))?.close();
                return null;
              // The host would hand the address to the system; the fixture records it.
              case 'open_reviewed_link':
                window.__openedLinks = [...(window.__openedLinks ?? []), args.address];
                return null;
              // The one Tauri core permission the window holds: its own title.
              case 'plugin:window|set_title':
                document.documentElement.dataset.nativeTitle = String(args.value);
                return null;
              default:
                throw new Error(`Unexpected native command: ${command}`);
            }
          },
        },
      });
    },
    {
      ready: available,
      reply: options.reply ?? 'Streamed through the Coven boundary.',
      population: options.population ?? 1,
      names: options.names,
      orders: options.orders,
      stream: options.stream,
      observerFailure: options.observerFailure ?? false,
      setupComplete: options.setupComplete ?? available,
      approvals: options.approvals ?? [],
      missions: options.missions ?? null,
      screen: options.screen ?? null,
      screenDirectory: options.screenDirectory ?? false,
      covenInstalled: options.covenInstalled ?? false,
      busyDatabase: options.busyDatabase ?? false,
      olderEngine: options.olderEngine ?? null,
    },
  );
}
