import { Channel, invoke } from '@tauri-apps/api/core';
import { canUseTauriCommands, type InvokeCommand } from './desktop-host';

/** Whether one route to a model provider is usable. */
export type SignInState = 'signed-in' | 'signed-out' | 'missing' | 'unknown';
/** What a person still needs before Chat can hold a conversation. */
export type SetupReport = {
  platform: { ok: boolean; os: string };
  /**
   * `ok` means qualified for Chat and able to give Coven Code a model-round allowance.
   * `installed` without `ok` identifies an incompatible or unverifiable executable.
   * `slow` means it didn't answer in time, so its version isn't known.
   * `required` is the managed version. `path` is for local inspection only.
   */
  coven: {
    ok: boolean;
    daemonProblem?: string;
    databaseProblem?: string;
    installed?: boolean;
    slow?: boolean;
    version?: string;
    required?: string;
    path?: string;
  };
  /**
   * `ok` means installed and new enough. `installed` without `ok` is an
   * engine older than `required`, or one whose version could not be read
   * (then `version` is absent). `command` is what installs a usable engine
   * from a terminal. `override` means the `COVEN_ENGINE_BIN` variable chose
   * the older engine, so nothing Chat installs would be used.
   */
  engine: {
    ok: boolean;
    installed?: boolean;
    version?: string;
    required?: string;
    command?: string;
    override?: boolean;
  };
  /**
   * `engine` is the engine's own sign-in, `claude` a Claude subscription,
   * `chatgpt` ChatGPT, and `antigravity` Google Antigravity (`agy`).
   * `claudeInstaller` is the command that installs Claude Code on this
   * platform, for the person to run.
   */
  signIn: {
    ok: boolean;
    engine: SignInState;
    claude: SignInState;
    chatgpt: SignInState;
    antigravity?: SignInState;
    claudeInstaller: string;
  };
  familiar: { ok: boolean; count: number };
};
/** A step Chat can complete for the person. */
export type SetupRunStep =
  | 'install_coven'
  | 'install_engine'
  | 'sign_in_claude'
  | 'sign_in_chatgpt';
/** Progress from a running step: download bytes, a stage, or a line of output. */
export type SetupRunEvent =
  | { type: 'progress'; stage: 'download'; received: number; total: number }
  | { type: 'progress'; stage: 'install' }
  | { type: 'line'; text: string }
  /** A sign-in address the tool printed in case it could not open the browser. */
  | { type: 'link'; url: string };
export type Setup = {
  /** `null` outside the desktop app, where there is nothing to set up. */
  check(): Promise<SetupReport | null>;
  /** Runs one step; resolves when it finishes and rejects with a readable reason. */
  run?(runId: string, step: SetupRunStep, onEvent: (event: SetupRunEvent) => void): Promise<void>;
  cancel?(runId: string): Promise<void>;
  /** Creates a familiar through Coven; rejects with a reason a person can act on. */
  createFamiliar?(name: string): Promise<{ id: string; displayName: string }>;
};

const SIGN_IN_STATES: readonly string[] = ['signed-in', 'signed-out', 'missing', 'unknown'];
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function step(value: unknown): value is Record<string, unknown> & { ok: boolean } {
  return record(value) && typeof value.ok === 'boolean';
}
function shortText(value: unknown, limit: number): boolean {
  return value === undefined || (typeof value === 'string' && value.length <= limit);
}
function report(value: unknown): value is SetupReport {
  if (!record(value)) return false;
  const { platform, coven, engine, signIn, familiar } = value;
  return (
    step(platform) &&
    typeof platform.os === 'string' &&
    platform.os.length <= 32 &&
    step(coven) &&
    (coven.version === undefined ||
      (typeof coven.version === 'string' && coven.version.length <= 256)) &&
    (coven.installed === undefined || typeof coven.installed === 'boolean') &&
    (coven.slow === undefined || typeof coven.slow === 'boolean') &&
    shortText(coven.daemonProblem, 512) &&
    shortText(coven.databaseProblem, 512) &&
    shortText(coven.required, 64) &&
    shortText(coven.path, 1024) &&
    step(engine) &&
    (engine.installed === undefined || typeof engine.installed === 'boolean') &&
    (engine.override === undefined || typeof engine.override === 'boolean') &&
    shortText(engine.version, 64) &&
    shortText(engine.required, 64) &&
    shortText(engine.command, 256) &&
    step(signIn) &&
    ['engine', 'claude', 'chatgpt'].every(
      (route) => typeof signIn[route] === 'string' && SIGN_IN_STATES.includes(signIn[route]),
    ) &&
    (signIn.antigravity === undefined ||
      (typeof signIn.antigravity === 'string' && SIGN_IN_STATES.includes(signIn.antigravity))) &&
    typeof signIn.claudeInstaller === 'string' &&
    signIn.claudeInstaller.length > 0 &&
    signIn.claudeInstaller.length <= 256 &&
    step(familiar) &&
    Number.isSafeInteger(familiar.count) &&
    (familiar.count as number) >= 0
  );
}

function runEvent(value: unknown): value is SetupRunEvent {
  if (!record(value)) return false;
  if (value.type === 'line') {
    // shown_line takes 512 Rust chars. Each can occupy two UTF-16 code units.
    return (
      typeof value.text === 'string' &&
      value.text.length <= 1024 &&
      Array.from(value.text).length <= 512
    );
  }
  if (value.type === 'link') {
    if (typeof value.url !== 'string' || value.url.length > 2048) return false;
    try {
      return new URL(value.url).protocol === 'https:';
    } catch {
      return false;
    }
  }
  if (value.type !== 'progress') return false;
  if (value.stage === 'install') return true;
  return (
    value.stage === 'download' &&
    Number.isSafeInteger(value.received) &&
    Number.isSafeInteger(value.total) &&
    (value.received as number) >= 0 &&
    (value.total as number) > 0
  );
}

/** Every step is done: Chat can open on a conversation. */
export function setupComplete(value: SetupReport): boolean {
  return (
    value.platform.ok && value.coven.ok && value.engine.ok && value.signIn.ok && value.familiar.ok
  );
}

/** Coven is installed, but Chat cannot verify compatibility. */
export function covenOutdated(value: SetupReport): boolean {
  return !value.coven.ok && value.coven.installed === true && value.coven.slow !== true;
}

/** An engine is installed, but it is older than Chat needs. */
export function engineOutdated(value: SetupReport): boolean {
  return !value.engine.ok && value.engine.installed === true;
}

/**
 * Coven and its engine are the hard requirements: without them Chat cannot
 * reach anything. Sign-in and familiars can be finished from inside Chat, and
 * a sign-in this check cannot see (an API key in the environment, say) must
 * not lock a working setup out. A Coven or engine older than Chat needs is as
 * hard a stop as a missing one: no chat runs until it is updated.
 */
export function chatReachable(value: SetupReport): boolean {
  return value.platform.ok && value.coven.ok && value.engine.ok;
}

export function createSetup(
  options: { available?: () => boolean; invoke?: InvokeCommand } = {},
): Setup {
  const available = options.available ?? canUseTauriCommands;
  const invokeCommand = options.invoke ?? invoke;
  async function call(
    command: string,
    fallback: string,
    args?: Record<string, unknown>,
  ): Promise<unknown> {
    try {
      return args ? await invokeCommand(command, args) : await invokeCommand(command);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : typeof error === 'string' ? error : '';
      throw new Error(message.slice(0, 2048) || fallback);
    }
  }
  return {
    async check() {
      if (!available()) return null;
      const value = await call('setup_check', 'Chat could not check your setup.');
      if (!report(value)) throw new Error('Chat received an invalid setup report.');
      return value;
    },
    async run(runId, step, onEvent) {
      if (!available()) throw new Error('Setup requires the desktop app.');
      const channel = new Channel<unknown>();
      channel.onmessage = (value) => {
        if (runEvent(value)) onEvent(value);
      };
      await call('setup_run', 'This setup step did not finish. Try again.', {
        runId,
        step,
        onEvent: channel,
      });
    },
    async cancel(runId) {
      if (!available()) return;
      await call('setup_cancel', 'This setup step could not be stopped.', { runId });
    },
    async createFamiliar(name) {
      if (!available()) throw new Error('Setup requires the desktop app.');
      const value = await call('setup_create_familiar', 'The familiar could not be created.', {
        name,
      });
      if (
        !record(value) ||
        typeof value.id !== 'string' ||
        value.id.length === 0 ||
        value.id.length > 64 ||
        typeof value.displayName !== 'string' ||
        value.displayName.length === 0 ||
        value.displayName.length > 256
      ) {
        throw new Error('Coven returned an invalid familiar.');
      }
      return { id: value.id, displayName: value.displayName };
    },
  };
}
