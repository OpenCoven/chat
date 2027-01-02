import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { INSPECTOR_DEFAULT_WIDTH, preferredInspectorWidth } from './inspector-width';

/**
 * Preferences the reader sets in Settings: how this window looks, and which
 * harness, model, reasoning and speed its messages ask for. None of them is
 * anything that was said, so they may live in browser storage (SECURITY.md
 * keeps conversation content out of it).
 */
export type TextSize = 'compact' | 'default' | 'large' | 'larger';

/** Harnesses Chat sends to: the ids `coven run <harness>` and the host accept. */
export type Harness = 'coven-code' | 'codex' | 'claude' | 'agy';
/** `coven run --speed`; `default` sends no hint and leaves the harness to choose. */
export type Speed = 'default' | 'fast' | 'balanced' | 'thorough';

export type Preferences = Readonly<{
  textSize: TextSize;
  /** Fold consecutive tool calls into one summary line. */
  groupTools: boolean;
  /** The inspector rail's preferred width in CSS pixels, a number and nothing more. */
  inspectorWidth: number;
  /** Whether the familiar list is pinned open. A narrow window's drawer never changes it. */
  sidebarPinned: boolean;
  /** The harness a familiar's chat starts on. An existing chat keeps its own. */
  harness: Harness;
  /** Last chosen ID, retained for settings saved before per-engine choices. */
  model: string;
  models?: Readonly<Partial<Record<Harness, string>>>;
  /** Ask for deeper reasoning (`coven run --think`). */
  think: boolean;
  /** Latency and reasoning hint (`coven run --speed`). */
  speed: Speed;
  /** Finite model-round allowance for a Coven Code reply. */
  maxTurns?: number;
}>;

export const HARNESSES: readonly Harness[] = ['coven-code', 'codex', 'claude', 'agy'];

export const HARNESS_LABEL: Readonly<Record<Harness, string>> = {
  'coven-code': 'Coven Code',
  codex: 'Codex',
  claude: 'Claude Code',
  agy: 'Antigravity',
};

/** A harness id as the reader knows it; an id Chat has no name for is shown as is. */
export function harnessLabel(harness: string): string {
  return HARNESSES.includes(harness as Harness) ? HARNESS_LABEL[harness as Harness] : harness;
}

export const SPEEDS: readonly Speed[] = ['default', 'fast', 'balanced', 'thorough'];

export const SPEED_LABEL: Readonly<Record<Speed, string>> = {
  default: 'Default',
  fast: 'Fast',
  balanced: 'Balanced',
  thorough: 'Thorough',
};

/** The longest model id Chat stores or sends. */
export const MODEL_MAX = 200;

export const DEFAULT_MAX_TURNS = 50;
export const MAX_TURNS = 4294967295;

export function isValidMaxTurns(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_TURNS;
}

/**
 * A model id is empty (the harness's default) or a token that starts with a
 * letter or digit and holds only the characters a provider-qualified id uses
 * (`openai/gpt-5.5`). Nothing it allows can read as an option. The host checks
 * the same rule (`valid_model` in `src-tauri/src/coven_runtime.rs`).
 */
export function isValidModel(value: string): boolean {
  return value === '' || (value.length <= MODEL_MAX && /^[A-Za-z0-9][\w./:+-]*$/.test(value));
}

export const TEXT_SIZES: readonly TextSize[] = ['compact', 'default', 'large', 'larger'];

export const TEXT_SIZE_LABEL: Readonly<Record<TextSize, string>> = {
  compact: 'Compact',
  default: 'Default',
  large: 'Large',
  larger: 'Larger',
};

/** Transcript scale per size, applied as `--coven-text-scale`. */
export const TEXT_SCALE: Readonly<Record<TextSize, number>> = {
  compact: 0.92,
  default: 1,
  large: 1.1,
  larger: 1.22,
};

export const DEFAULT_PREFERENCES: Preferences = {
  textSize: 'default',
  groupTools: true,
  inspectorWidth: INSPECTOR_DEFAULT_WIDTH,
  sidebarPinned: false,
  harness: 'coven-code',
  model: '',
  think: false,
  speed: 'default',
  maxTurns: DEFAULT_MAX_TURNS,
};

export const PREFERENCES_KEY = 'opencoven.chat.preferences.v1';

function validModels(models: Record<string, unknown>) {
  return Object.fromEntries(
    HARNESSES.flatMap((harness) => {
      const model = models[harness];
      return typeof model === 'string' && isValidModel(model) ? [[harness, model]] : [];
    }),
  );
}

/** Stored preferences, each field falling back to its default when absent or malformed. */
export function readPreferences(): Preferences {
  return storedPreferences() ?? DEFAULT_PREFERENCES;
}

function storedPreferences(): Preferences | undefined {
  let raw: string | null;
  try {
    raw = localStorage.getItem(PREFERENCES_KEY);
  } catch {
    // Missing storage is safe to initialize. Inaccessible storage may still hold choices.
    return undefined;
  }
  try {
    if (raw === null) return DEFAULT_PREFERENCES;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || !value) return DEFAULT_PREFERENCES;
    const record = value as Record<string, unknown>;
    return {
      textSize: TEXT_SIZES.includes(record.textSize as TextSize)
        ? (record.textSize as TextSize)
        : DEFAULT_PREFERENCES.textSize,
      groupTools:
        typeof record.groupTools === 'boolean' ? record.groupTools : DEFAULT_PREFERENCES.groupTools,
      inspectorWidth: preferredInspectorWidth(record.inspectorWidth),
      sidebarPinned:
        typeof record.sidebarPinned === 'boolean'
          ? record.sidebarPinned
          : DEFAULT_PREFERENCES.sidebarPinned,
      harness: HARNESSES.includes(record.harness as Harness)
        ? (record.harness as Harness)
        : DEFAULT_PREFERENCES.harness,
      model:
        typeof record.model === 'string' && isValidModel(record.model)
          ? record.model
          : DEFAULT_PREFERENCES.model,
      ...(record.models && typeof record.models === 'object' && !Array.isArray(record.models)
        ? {
            models: validModels(record.models as Record<string, unknown>),
          }
        : {}),
      think: typeof record.think === 'boolean' ? record.think : DEFAULT_PREFERENCES.think,
      speed: SPEEDS.includes(record.speed as Speed)
        ? (record.speed as Speed)
        : DEFAULT_PREFERENCES.speed,
      maxTurns: isValidMaxTurns(record.maxTurns) ? record.maxTurns : DEFAULT_MAX_TURNS,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function writePreferences(preferences: Preferences) {
  try {
    // An invalid ID stays editable and blocks sending in this window only.
    const { model, models, ...rest } = preferences;
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({
        ...rest,
        model: isValidModel(model) ? model : '',
        ...(models ? { models: validModels(models) } : {}),
      }),
    );
  } catch {
    // Storage can be unavailable; the choice still holds for this window.
    return false;
  }
  return true;
}

function mergeEdits(saved: Preferences, previous: Preferences, next: Preferences): Preferences {
  const { maxTurns, models, ...fields } = next;
  const edits = Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) => !Object.is(value, previous[key as keyof Preferences]),
    ),
  );
  // Incomplete input blocks this window's send but must not replace a usable allowance.
  if (isValidMaxTurns(maxTurns) && maxTurns !== previous.maxTurns) edits.maxTurns = maxTurns;
  if (!models || models === previous.models) return { ...saved, ...edits };

  // A switch can copy every engine from a stale window. Resolve legacy IDs
  // against the original harness before applying only the edited engines.
  const before = modelsByHarness(previous);
  const merged = { ...modelsByHarness(saved) };
  for (const harness of HARNESSES) {
    const model = models[harness];
    if (model !== undefined && model !== before[harness]) merged[harness] = model;
  }
  return { ...saved, ...edits, models: merged };
}

/** The window's preferences and a setter that keeps storage in step. */
export function useStoredPreferences() {
  const [preferences, setPreferences] = useState(readPreferences);
  // Compare with this window's last successful save so a later edit retries
  // interrupted changes without restoring stale choices from another window.
  const previous = useRef(preferences);
  useEffect(() => {
    if (preferences === previous.current) return;
    const saved = storedPreferences();
    if (saved && writePreferences(mergeEdits(saved, previous.current, preferences))) {
      previous.current = preferences;
    }
  }, [preferences]);
  const update = useCallback(
    (patch: Partial<Preferences>) => setPreferences((previous) => ({ ...previous, ...patch })),
    [],
  );
  return [preferences, update] as const;
}

export const PreferencesContext = createContext<Preferences>(DEFAULT_PREFERENCES);

export function usePreferences(): Preferences {
  return useContext(PreferencesContext);
}

/** What the reader asked messages to run with. */
export type RunOptions = Readonly<
  Pick<Preferences, 'harness' | 'model' | 'think' | 'speed' | 'maxTurns'>
>;

export function modelsByHarness(
  preferences: Preferences,
): Readonly<Partial<Record<Harness, string>>> {
  if (preferences.models) return preferences.models;
  const { harness, model } = preferences;
  if (!model) return {};
  let legacyHarness = harness;
  if (/^(?:anthropic\/|claude-)/i.test(model)) {
    legacyHarness = harness === 'claude' ? 'claude' : 'coven-code';
  } else if (/^(?:codex|openai|antigravity|agy)\//i.test(model)) {
    legacyHarness = 'coven-code';
  } else if (/^gemini-/i.test(model)) {
    legacyHarness = harness === 'coven-code' ? 'coven-code' : 'agy';
  } else if ((harness === 'claude' || harness === 'agy') && /^(?:gpt-|o\d(?:-|$))/i.test(model)) {
    legacyHarness = 'codex';
  }
  return { [legacyHarness]: model };
}

export function runOptions(preferences: Preferences, chatHarness?: string): RunOptions {
  const harness = HARNESSES.includes(chatHarness as Harness)
    ? (chatHarness as Harness)
    : preferences.harness;
  const { think, speed } = preferences;
  const model = modelsByHarness(preferences)[harness] ?? '';
  return {
    harness,
    model,
    think,
    speed,
    ...(harness === 'coven-code'
      ? { maxTurns: preferences.maxTurns === undefined ? DEFAULT_MAX_TURNS : preferences.maxTurns }
      : {}),
  };
}

/**
 * Harnesses that honour `--think` and `--speed`. Coven 0.4.10 declares neither
 * for Codex: it ignores both with a warning Chat never sees, so Chat doesn't
 * send them there.
 */
const REASONING_HARNESSES: ReadonlySet<string> = new Set(['coven-code', 'claude', 'agy']);

/** The harness a message will run on: an existing chat's own, or the preference. */
function runsOn(options: RunOptions, chatHarness?: string): string {
  return chatHarness ?? options.harness;
}

/**
 * The run fields one send carries. The harness is named only when a chat
 * starts, since an existing chat keeps its own. Model defaults stay with the
 * harness; Coven Code always receives its finite round allowance. Codex is
 * never sent reasoning or speed.
 */
export function sendOptions(
  options: RunOptions,
  chatHarness?: string,
): {
  harness?: Harness;
  model?: string;
  think?: boolean;
  speed?: Exclude<Speed, 'default'>;
  maxTurns?: number;
} {
  const harness = runsOn(options, chatHarness);
  const reasoning = REASONING_HARNESSES.has(harness);
  const maxTurns = options.maxTurns === undefined ? DEFAULT_MAX_TURNS : options.maxTurns;
  if (harness === 'coven-code' && !isValidMaxTurns(maxTurns)) {
    throw new Error('Choose a whole number of model rounds between 1 and 4294967295.');
  }
  return {
    ...(chatHarness === undefined && options.harness !== 'coven-code'
      ? { harness: options.harness }
      : {}),
    ...(harness === options.harness && options.model ? { model: options.model } : {}),
    ...(reasoning && options.think ? { think: true } : {}),
    ...(reasoning && options.speed !== 'default' ? { speed: options.speed } : {}),
    ...(harness === 'coven-code' ? { maxTurns } : {}),
  };
}

/** Only Coven Code takes attached files; the host refuses them for the others. */
export function canAttach(options: RunOptions, chatHarness?: string): boolean {
  return runsOn(options, chatHarness) === 'coven-code';
}
