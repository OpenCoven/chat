import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import chatIconUrl from '../../assets/brand/chat-app-icon-rounded.svg';
import packageJson from '../../package.json';
import { Field, Radio, SearchField, Select, Switch, TextInput } from '../design/controls';
import { Dialog, DialogHeader } from '../design/dialog';
import { cx, FamButton, RowButton, Segmented } from '../design/familiars-ui';
import { EmptyState, Notice, StatusPill } from '../design/inspector';
import { Icon, type IconName } from '../design/minimal-icons';
import { Kbd, SectionHeading } from '../design/surfaces';
import type { CovenProjectAccess, PermissionLogEntry } from '../lib/coven-runtime';
import { CopyButton } from './copy-button';
import { FamiliarAvatar } from './familiar-avatar';
import { INSPECTOR_DEFAULT_WIDTH } from './inspector-width';
import { closeModal, openModal } from './modal';
import {
  DEFAULT_MAX_TURNS,
  HARNESS_LABEL,
  HARNESSES,
  isValidMaxTurns,
  isValidModel,
  MAX_TURNS,
  MODEL_MAX,
  modelsByHarness,
  type Preferences,
  runOptions,
  SPEED_LABEL,
  SPEEDS,
  TEXT_SCALE,
  TEXT_SIZE_LABEL,
  TEXT_SIZES,
} from './preferences';
import { RuntimeDetails } from './runtime-details';
import './settings-dialog.css';

export type SettingsSection =
  | 'general'
  | 'model'
  | 'chats'
  | 'access'
  | 'devices'
  | 'shortcuts'
  | 'about';

const SECTIONS: readonly Readonly<{
  id: SettingsSection;
  label: string;
  icon: IconName | '⌘';
  blurb: string;
}>[] = [
  {
    id: 'general',
    label: 'General',
    icon: 'sliders-horizontal',
    blurb: 'How conversations read in this window.',
  },
  {
    id: 'model',
    label: 'Model',
    icon: 'brain',
    blurb: 'What runs the messages you send from this window.',
  },
  { id: 'chats', label: 'Chats', icon: 'chats-circle', blurb: 'What the familiars sidebar lists.' },
  {
    id: 'access',
    label: 'Access',
    icon: 'folder-open',
    blurb: 'Familiar chats run with full access as your user account.',
  },
  { id: 'devices', label: 'Devices', icon: 'monitor', blurb: 'Your iPhone and remote screens.' },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    icon: '⌘',
    blurb: 'Keyboard shortcuts in this window.',
  },
  { id: 'about', label: 'About', icon: 'info', blurb: 'This app and the Coven CLI it talks to.' },
];

/** True on Apple platforms, where shortcuts read ⌘ and ⇧ rather than Ctrl and Shift. */
export function isApplePlatform(): boolean {
  const nav = typeof navigator === 'undefined' ? undefined : navigator;
  return /Mac|iPhone|iPad/i.test(nav?.platform || nav?.userAgent || '');
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  '⌘': 'Command',
  Ctrl: 'Control',
  '⇧': 'Shift',
  '↑': 'Up arrow',
  '↓': 'Down arrow',
  Esc: 'Escape',
  '\\': 'Backslash',
  '[': 'Left bracket',
  ']': 'Right bracket',
  ',': 'Comma',
};

function keyName(key: string, apple: boolean) {
  if (key === '⏎') return apple ? 'Return' : 'Enter';
  return KEY_NAMES[key] ?? key;
}

/** The window's shortcuts, spelled for the reader's platform. */
export function shortcutList(
  apple: boolean,
): readonly Readonly<{ keys: string[]; label: string }>[] {
  const mod = apple ? '⌘' : 'Ctrl';
  const shift = apple ? '⇧' : 'Shift';
  return [
    { keys: [mod, '\\'], label: 'Show or hide the familiars sidebar' },
    { keys: [mod, shift, '\\'], label: 'Show or hide the details panel' },
    { keys: [mod, 'K'], label: 'Search familiars' },
    { keys: [mod, '['], label: 'Previous familiar' },
    { keys: [mod, ']'], label: 'Next familiar' },
    { keys: [mod, 'F'], label: 'Find in the conversation' },
    { keys: ['⏎'], label: 'Next match in Find' },
    { keys: [shift, '⏎'], label: 'Previous match in Find' },
    { keys: [mod, ','], label: 'Open settings' },
    { keys: ['⏎'], label: 'Send the message or insert the highlighted suggestion' },
    { keys: [shift, '⏎'], label: 'Start a new line' },
    { keys: ['↑'], label: 'Previous inline suggestion' },
    { keys: ['↓'], label: 'Next inline suggestion' },
    { keys: ['Tab'], label: 'Insert the highlighted suggestion' },
    { keys: ['Esc'], label: 'Dismiss inline suggestions' },
    { keys: ['Space'], label: 'Preview a focused attachment' },
    { keys: ['Esc'], label: 'Stop a run, or close a dialog or panel' },
  ];
}

/** `/Users/name/…` and `/home/name/…` read as `~/…`; the full path stays in the tooltip. */
export function homeRelative(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

export type SettingsFamiliar = Readonly<{
  name: string;
  emblemUrl?: string | undefined;
  avatarUrl?: string | undefined;
  projectAccess: readonly CovenProjectAccess[];
  projectAccessUnavailable?: boolean | undefined;
}>;

export type SettingsDialogProps = Readonly<{
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  onClose: () => void;
  preferences: Preferences;
  onPreferences: (patch: Partial<Preferences>) => void;
  chatHarness?: string | undefined;
  archivedFilter?: boolean | undefined;
  onArchivedFilter?: ((archived: boolean) => void) | undefined;
  archivedFilterDisabled?: boolean | undefined;
  /** The selected familiar, with its access already ordered for display. */
  familiar?: SettingsFamiliar | undefined;
  status: string;
  connected: boolean;
  onRefresh: () => void;
  refreshDisabled: boolean;
  onRefreshProjectAccess?: (() => Promise<void>) | undefined;
  /** The iPhone companion's opener, which owns its own dialog. */
  companion?: ReactNode;
  /** About › Updates, which owns its own state (#356). */
  updates?: ReactNode;
  /** Reads the permission log, newest first. */
  onPermissionLog?: (() => Promise<PermissionLogEntry[]>) | undefined;
  /** The name a familiar goes by, for the log's lines. */
  familiarName?: ((id: string) => string) | undefined;
}>;

/**
 * Settings, in one modal: a section rail on the left, the section on the
 * right. Everything here is real: preferences take effect as they change,
 * and Access shows what Coven declares without claiming to enforce it.
 */
export function SettingsDialog(props: SettingsDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  // WebKit can restore focus after the close-button handler returns. The native
  // close event lets the parent restore the opener before the next user key.
  const onClose = props.onClose;
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    openModal(node);
    node.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
    return () => closeModal(node);
  }, []);
  const active = SECTIONS.find((item) => item.id === props.section) ?? SECTIONS[0];
  const titleId = useId();
  return (
    // A click on the backdrop closes; Escape is the keyboard path, handled by the native dialog.
    <Dialog
      ref={dialog}
      size="xl"
      className="coven-settings"
      aria-label="Settings"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) closeModal(event.currentTarget);
      }}
    >
      <nav className="coven-settings-nav" aria-label="Settings sections">
        <p className="coven-settings-heading">Settings</p>
        <ul>
          {SECTIONS.map((item) => (
            <li key={item.id}>
              <RowButton
                className="coven-settings-nav-item"
                aria-current={item.id === active?.id ? 'page' : undefined}
                onFocus={(event) =>
                  event.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
                }
                onClick={() => props.onSection(item.id)}
              >
                <span className="coven-settings-nav-icon" aria-hidden="true">
                  {item.icon === '⌘' ? '⌘' : <Icon name={item.icon} size={16} />}
                </span>
                {item.label}
              </RowButton>
            </li>
          ))}
        </ul>
        <p className="coven-settings-brand">Coven Chat</p>
      </nav>
      <section className="coven-settings-body" aria-labelledby={titleId}>
        <DialogHeader
          className="coven-settings-head"
          title={active?.label}
          titleId={titleId}
          description={active?.blurb}
          closeLabel="Close settings"
          onClose={() => dialog.current && closeModal(dialog.current)}
        />
        <section
          key={active?.id}
          className="fr-dialog-body coven-settings-scroll"
          aria-label="Settings content"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll sections that have no controls, such as Shortcuts.
          tabIndex={0}
        >
          {active?.id === 'general' ? <GeneralSection {...props} /> : null}
          {active?.id === 'model' ? <ModelSection {...props} /> : null}
          {active?.id === 'chats' ? <ChatsSection {...props} /> : null}
          {active?.id === 'access' ? <AccessSection {...props} /> : null}
          {active?.id === 'devices' ? <DevicesSection {...props} /> : null}
          {active?.id === 'shortcuts' ? <ShortcutsSection /> : null}
          {active?.id === 'about' ? <AboutSection {...props} /> : null}
        </section>
      </section>
    </Dialog>
  );
}

/** One card of rows. A lone group needs no name: the section's title is already it. */
function Group({ title, children }: Readonly<{ title?: string; children: ReactNode }>) {
  return (
    <div className="coven-settings-group">
      {title ? <SectionHeading>{title}</SectionHeading> : null}
      <div className="fr-card fr-rows">{children}</div>
    </div>
  );
}

function Row({
  label,
  hint,
  hintId,
  control,
  htmlFor,
  stacked,
}: Readonly<{
  label: string;
  hint?: ReactNode;
  hintId?: string;
  control?: ReactNode;
  htmlFor?: string;
  /** Puts a wide control under its label instead of beside it. */
  stacked?: boolean;
}>) {
  return (
    // The copy is paragraphs, not spans: WebKitGTK hands AT-SPI no text for a
    // row drawn only in spans, so Orca had nothing to read here (#548).
    <div className={cx('coven-settings-row', stacked && 'coven-settings-row--stacked')}>
      <div className="fr-row-copy">
        {htmlFor ? (
          <label className="coven-settings-row-label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <p className="coven-settings-row-label">{label}</p>
        )}
        {hint ? (
          <p id={hintId} className="coven-settings-row-hint">
            {hint}
          </p>
        ) : null}
      </div>
      {control ? <div className="coven-settings-row-control">{control}</div> : null}
    </div>
  );
}

function GeneralSection({ preferences, onPreferences }: SettingsDialogProps) {
  const groupId = useId();
  const groupHint = useId();
  const widthId = useId();
  return (
    <>
      <Group title="Text size">
        <fieldset className="coven-text-sizes" aria-label="Text size">
          {TEXT_SIZES.map((size) => (
            // biome-ignore lint/a11y/noLabelWithoutControl: Radio is the control inside it.
            <label
              key={size}
              className="coven-text-size"
              data-checked={preferences.textSize === size || undefined}
            >
              <span
                className="coven-text-size-sample"
                aria-hidden="true"
                style={{ fontSize: `${Math.round(18 * TEXT_SCALE[size])}px` }}
              >
                Aa
              </span>
              <span className="coven-text-size-label">
                <Radio
                  name="coven-text-size"
                  value={size}
                  checked={preferences.textSize === size}
                  onChange={() => onPreferences({ textSize: size })}
                />
                {TEXT_SIZE_LABEL[size]}
              </span>
            </label>
          ))}
        </fieldset>
        <p
          className="coven-text-size-preview"
          style={{ fontSize: `${(16 * TEXT_SCALE[preferences.textSize]).toFixed(1)}px` }}
        >
          Messages in every chat read at this size.
        </p>
      </Group>
      <Group title="Layout">
        <Row
          label="Inspector width"
          hint="Drag the edge between the details panel and the conversation, or focus its Resize inspector handle and use the arrow keys, Home and End. The conversation keeps at least 440px."
          control={
            <div className="coven-inspector-width">
              <p id={widthId}>{preferences.inspectorWidth}px</p>
              <FamButton
                size="sm"
                aria-label="Reset inspector width"
                aria-describedby={widthId}
                disabled={preferences.inspectorWidth === INSPECTOR_DEFAULT_WIDTH}
                onClick={() => onPreferences({ inspectorWidth: INSPECTOR_DEFAULT_WIDTH })}
              >
                Reset
              </FamButton>
            </div>
          }
        />
        <Row
          label="Group tool calls"
          htmlFor={groupId}
          hintId={groupHint}
          hint="Fold two or more calls in a row into one line, such as “Ran 4 commands and read 2 files”. Click the line to see each call."
          control={
            <Switch
              id={groupId}
              aria-describedby={groupHint}
              checked={preferences.groupTools}
              onChange={(event) => onPreferences({ groupTools: event.target.checked })}
            />
          }
        />
      </Group>
    </>
  );
}

const CODEX_MODELS = [
  ['gpt-6-astra', 'GPT-6 Astra'],
  ['gpt-6.1-sol', 'GPT-6.1 Sol'],
  ['gpt-6.1-terra', 'GPT-6.1 Terra'],
  ['gpt-6-luna', 'GPT-6 Luna'],
] as const;
const CLAUDE_MODELS = [
  ['claude-fable-5-2', 'Claude Fable 5.2'],
  ['claude-opus-5-5', 'Claude Opus 5.5'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5'],
] as const;
const AGY_GEMINI_MODELS = [
  ['gemini-4-neon-xhigh', 'Gemini 4 Neon (Extra High)'],
  ['gemini-4-neon-high', 'Gemini 4 Neon (High)'],
  ['gemini-4-neon-medium', 'Gemini 4 Neon (Medium)'],
  ['gemini-4-neon-low', 'Gemini 4 Neon (Low)'],
  ['gemini-4-carbon-high', 'Gemini 4 Carbon (High)'],
  ['gemini-4-carbon-medium', 'Gemini 4 Carbon (Medium)'],
  ['gemini-4-carbon-low', 'Gemini 4 Carbon (Low)'],
  ['gemini-helium-xhigh', 'Gemini 4 Helium (Extra High)'],
  ['gemini-helium-high', 'Gemini 4 Helium (High)'],
  ['gemini-helium-medium', 'Gemini 4 Helium (Medium)'],
  ['gemini-helium-low', 'Gemini 4 Helium (Low)'],
  ['gemini-4-hydrogen-xhigh', 'Gemini 4 Hydrogen (Extra High)'],
  ['gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)'],
  ['gemini-4-hydrogen-medium', 'Gemini 4 Hydrogen (Medium)'],
  ['gemini-4-hydrogen-low', 'Gemini 4 Hydrogen (Low)'],
] as const;
const AGY_ORCHESTRATOR_MODELS = [
  ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'],
  ['gemini-pro-orchestrator', 'Orchestrator (Carbon)'],
] as const;
const COVEN_CODE_AGY_MODELS = [
  ['antigravity/gemini-4-neon-xhigh', 'Gemini 4 Neon (Extra High)'],
  ['antigravity/gemini-4-neon-high', 'Gemini 4 Neon (High)'],
  ['antigravity/gemini-4-carbon-high', 'Gemini 4 Carbon (High)'],
  ['antigravity/gemini-helium-high', 'Gemini 4 Helium (High)'],
  ['antigravity/gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)'],
  ['antigravity/gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'],
  ['antigravity/gemini-pro-orchestrator', 'Orchestrator (Carbon)'],
] as const;
const ENGINE_MODEL_GROUPS: Readonly<
  Record<string, readonly { label: string; models: readonly (readonly [string, string])[] }[]>
> = {
  // Coven Code 0.9 routes GPT models through its Codex sign-in provider and
  // Antigravity models through the `antigravity/` prefix; its direct Anthropic
  // path needs bare IDs.
  'coven-code': [
    {
      label: 'OpenAI (Codex sign-in)',
      models: CODEX_MODELS.map(([id, label]) => [`codex/${id}`, label]),
    },
    { label: 'Anthropic', models: CLAUDE_MODELS },
    { label: 'Google (Antigravity CLI)', models: COVEN_CODE_AGY_MODELS },
  ],
  codex: [{ label: 'OpenAI', models: CODEX_MODELS }],
  claude: [{ label: 'Anthropic', models: CLAUDE_MODELS }],
  agy: [
    { label: 'Google Gemini 4', models: AGY_GEMINI_MODELS },
    { label: 'Orchestrator', models: AGY_ORCHESTRATOR_MODELS },
  ],
};
const CUSTOM_MODEL = ':custom';

function ModelSection({ preferences, onPreferences, chatHarness }: SettingsDialogProps) {
  const modelId = useId();
  const customId = useId();
  const modelErrorId = useId();
  const thinkId = useId();
  const thinkHint = useId();
  const budgetId = useId();
  const budgetErrorId = useId();
  const maxTurns = preferences.maxTurns ?? DEFAULT_MAX_TURNS;
  const [budgetText, setBudgetText] = useState(
    // Past 16 digits a number no longer spells what was typed (1e+25).
    Number.isSafeInteger(maxTurns) ? String(maxTurns) : '',
  );
  const validBudget = isValidMaxTurns(maxTurns);
  const [editingCustom, setEditingCustom] = useState(false);
  const { harness, model } = runOptions(preferences, chatHarness);
  const customInput = useRef<HTMLInputElement>(null);
  const modelError = isValidModel(model)
    ? null
    : model.length > MODEL_MAX
      ? `Use at most ${MODEL_MAX} characters for a custom model ID.`
      : 'A custom model ID starts with a letter or digit and uses only letters, digits and _ . / : + -.';
  useEffect(() => {
    const input = customInput.current;
    if (modelError && input && input === document.activeElement) {
      input.labels?.[0]?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [modelError]);
  const groups = ENGINE_MODEL_GROUPS[harness] ?? [];
  const preset = groups.some(({ models }) => models.some(([id]) => id === model));
  const custom = editingCustom || (model !== '' && !preset);
  function chooseModel(model: string) {
    onPreferences({ model, models: { ...modelsByHarness(preferences), [harness]: model } });
  }
  return (
    <>
      <Group title="New chats">
        <Row
          stacked
          label="Runs on"
          hint={`A familiar's chat starts on this and keeps it from then on. Only Coven Code takes attached files.${onAntigravity({ preferences, chatHarness }) ? " On Antigravity, a familiar can't run commands. With Coven 0.5.3, it also doesn't remember earlier messages." : ''}`}
          control={
            <Segmented
              label="Runs on"
              options={HARNESSES}
              getLabel={(value) => HARNESS_LABEL[value]}
              value={preferences.harness}
              onChange={(harness) => {
                setEditingCustom(false);
                onPreferences({ harness, models: modelsByHarness(preferences) });
              }}
            />
          }
        />
      </Group>
      <Group title="Every message">
        <Row
          stacked
          label="Model"
          htmlFor={modelId}
          hint={`This chat uses ${HARNESS_LABEL[harness]}. Each engine keeps its own choice. For a model that isn't listed, choose Custom model and enter its ID.${harness === 'agy' ? ' Gemini 4 Neon, Gemini 4 Carbon, and Orchestrator require an eligible paid or Workspace/Enterprise Antigravity plan.' : ''}`}
          control={
            <div className="coven-model-controls">
              <Select
                id={modelId}
                value={custom ? CUSTOM_MODEL : model}
                onChange={(event) => {
                  const model = event.target.value;
                  setEditingCustom(model === CUSTOM_MODEL);
                  if (model !== CUSTOM_MODEL) chooseModel(model);
                }}
              >
                <option value="">Engine default</option>
                {groups.map(({ label, models }) => (
                  <optgroup key={label} label={label}>
                    {models.map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value={CUSTOM_MODEL}>Custom model</option>
              </Select>
              {custom ? (
                <Field
                  label="Custom model ID"
                  error={
                    !modelError ? null : (
                      <span id={modelErrorId}>
                        {modelError} Messages won't send until you correct it or clear it.
                      </span>
                    )
                  }
                >
                  <TextInput
                    mono
                    ref={customInput}
                    id={customId}
                    // The error is inside the label too; it describes the field, not names it.
                    aria-label="Custom model ID"
                    type="text"
                    placeholder={harness === 'agy' ? 'gemini-4-neon-high' : 'provider/model'}
                    spellCheck={false}
                    autoComplete="off"
                    autoCapitalize="off"
                    value={model}
                    aria-invalid={modelError ? true : undefined}
                    aria-describedby={modelError ? modelErrorId : undefined}
                    onChange={(event) => {
                      // A restored ID can pass through empty or a preset during replacement.
                      setEditingCustom(true);
                      chooseModel(event.target.value.trim());
                    }}
                  />
                </Field>
              ) : null}
            </div>
          }
        />
        {harness === 'coven-code' ? (
          <Row
            label="Model rounds"
            htmlFor={budgetId}
            hint={
              validBudget ? (
                'The most rounds one message or continuation may take. A round may run tools. The default is 50. Time, tokens and cost are separate.'
              ) : (
                <span id={budgetErrorId} className="coven-settings-row-error">
                  {budgetText && maxTurns > MAX_TURNS
                    ? 'That number is too large. Enter a smaller one before sending.'
                    : 'Enter a whole number, 1 or more, before sending.'}
                </span>
              )
            }
            control={
              <TextInput
                id={budgetId}
                className="coven-model-rounds"
                type="text"
                inputMode="numeric"
                value={budgetText}
                aria-invalid={validBudget ? undefined : true}
                aria-describedby={validBudget ? undefined : budgetErrorId}
                onChange={(event) => {
                  const text = event.target.value;
                  setBudgetText(text);
                  onPreferences({ maxTurns: /^\d+$/.test(text) ? Number(text) : Number.NaN });
                }}
              />
            }
          />
        ) : null}
        <Row
          label="Think longer"
          htmlFor={thinkId}
          hintId={thinkHint}
          hint={
            harness === 'codex'
              ? 'Ask for deeper reasoning in supported chats. Codex ignores this setting.'
              : 'Ask for deeper reasoning.'
          }
          control={
            <Switch
              id={thinkId}
              aria-describedby={thinkHint}
              checked={preferences.think}
              onChange={(event) => onPreferences({ think: event.target.checked })}
            />
          }
        />
        <Row
          stacked
          label="Speed"
          hint={
            harness === 'codex'
              ? 'Codex does not use this speed preference. You can set it for other engines.'
              : 'How long to spend on a reply.'
          }
          control={
            <Segmented
              label="Speed"
              options={SPEEDS}
              getLabel={(value) => SPEED_LABEL[value]}
              value={preferences.speed}
              onChange={(speed) => onPreferences({ speed })}
            />
          }
        />
      </Group>
      <p className="coven-settings-footnote">
        Coven Code, Claude Code, and Antigravity use Think longer and Speed. Antigravity maps it to
        reasoning effort for models without a fixed effort. Codex ignores it, so Chat doesn't send
        it there.
      </p>
      <p className="coven-settings-footnote">
        These apply to messages you send from this window. Messages sent from your iPhone use the
        engine's defaults for model, reasoning and speed. Coven Code messages from the iPhone use 50
        model rounds.
      </p>
    </>
  );
}

function ChatsSection({
  archivedFilter,
  onArchivedFilter,
  archivedFilterDisabled,
}: SettingsDialogProps) {
  const archivedId = useId();
  const archivedHint = useId();
  const hint = archivedFilter
    ? 'The sidebar lists only archived chats. Turn this off to return to active chats.'
    : 'List only archived chats in the familiars sidebar so you can open and restore them.';
  return (
    <Group>
      {onArchivedFilter ? (
        <Row
          label="Show archived chats"
          htmlFor={archivedId}
          hintId={archivedHint}
          hint={
            archivedFilterDisabled
              ? 'Wait for the current chat change to finish before switching views.'
              : hint
          }
          control={
            <Switch
              id={archivedId}
              aria-describedby={archivedHint}
              checked={Boolean(archivedFilter)}
              disabled={archivedFilterDisabled}
              onChange={(event) => onArchivedFilter(event.target.checked)}
            />
          }
        />
      ) : (
        <Row
          label="Archived chats"
          hint="Archiving isn't available while Chat can't reach Coven. Refresh local data under About."
        />
      )}
    </Group>
  );
}

function logLine(entry: PermissionLogEntry, name: string): string {
  const device = entry.device === 'iphone' ? 'iPhone' : 'this computer';
  const summary = entry.summary ?? '';
  switch (entry.event) {
    case 'requested':
      return `${name} asked: ${summary}`;
    case 'allowed':
      return `Allowed on ${device} for ${name}: ${summary}`;
    case 'declined':
      return `Declined on ${device} for ${name}: ${summary}`;
    case 'superseded':
      return `A new message replaced ${name}'s request: ${summary}`;
    case 'action':
      return `${name} used ${entry.tool ?? 'a tool'}${entry.detail ? `: ${entry.detail}` : ''}`;
    case 'finished':
      return `${name}'s allowed turn ${entry.outcome === 'completed' ? 'finished' : (entry.outcome ?? 'ended')}.`;
  }
}

function PermissionLog({ onPermissionLog, familiarName }: SettingsDialogProps) {
  const [attempt, retry] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const [log, setLog] = useState<{ entries: PermissionLogEntry[]; error: string } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each explicit retry starts a new read.
  useEffect(() => {
    if (!onPermissionLog) return;
    setLog(null);
    let alive = true;
    onPermissionLog()
      .then((entries) => {
        if (alive) setLog({ entries, error: '' });
      })
      .catch((failure: unknown) => {
        if (alive)
          setLog({
            entries: [],
            error:
              (failure instanceof Error ? failure.message : String(failure ?? '')).trim() ||
              'Could not read the permission log.',
          });
      });
    return () => {
      alive = false;
    };
  }, [onPermissionLog, attempt]);
  return (
    <Group title="Permission log">
      <div ref={body} tabIndex={-1}>
        {log === null ? (
          <p className="coven-settings-note">Reading the log…</p>
        ) : log.error ? (
          <div>
            <p role="alert" className="coven-settings-note coven-settings-row-error">
              {log.error}
            </p>
            <FamButton
              size="sm"
              onClick={() => {
                // The button goes while the log is read again; focus must not go with it.
                body.current?.focus();
                retry((previous) => previous + 1);
              }}
            >
              Retry permission log
            </FamButton>
          </div>
        ) : log.entries.length === 0 ? (
          <p className="coven-settings-note">
            Nothing yet. When a familiar asks for permission, the request, your answer and each tool
            call Coven reports from the allowed turn appear here.
          </p>
        ) : (
          // WebKit, the window on macOS and Linux, drops the list role from a list
          // drawn without markers unless the role is stated, so VoiceOver and Orca
          // would read the log as loose lines.
          // biome-ignore lint/a11y/useSemanticElements: it is an ol; WebKit needs the role stated too.
          <ol
            className="coven-permission-log"
            // biome-ignore lint/a11y/noRedundantRoles: redundant everywhere but WebKit; see above.
            role="list"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the permission log scrolls independently.
            tabIndex={0}
            aria-label="Permission log, newest first"
          >
            {log.entries.map((entry, index) => (
              <li
                key={`${entry.approvalId}-${entry.at}-${index}`}
                className="coven-permission-log-entry"
              >
                <time dateTime={new Date(entry.at).toISOString()}>
                  {new Date(entry.at).toLocaleString()}
                </time>
                <span>{logLine(entry, familiarName?.(entry.familiarId) ?? entry.familiarId)}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Group>
  );
}

/** Whether the open chat, or the next one to start, runs on Antigravity. */
function onAntigravity({
  preferences,
  chatHarness,
}: Pick<SettingsDialogProps, 'preferences' | 'chatHarness'>): boolean {
  return preferences.harness === 'agy' || chatHarness === 'agy';
}

function AccessSection(props: SettingsDialogProps) {
  return (
    <>
      {props.familiar && !props.connected && !props.refreshDisabled ? (
        <Notice tone="warning" title="Local data may be out of date" alert>
          Chat could not reload the workspace. Check project access here or refresh local data in
          About.
        </Notice>
      ) : null}
      <FamiliarAccess {...props} />
      {props.onPermissionLog ? <PermissionLog {...props} /> : null}
    </>
  );
}

/** Names a reader or a screen reader can't tell apart share one key. */
function sameName(name: string) {
  return name.normalize().replace(/\s+/g, ' ').trim().toLowerCase();
}

function repeatedLabels(values: string[]) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return repeated;
}

function FamiliarAccess({
  familiar,
  onRefresh,
  onRefreshProjectAccess,
  refreshDisabled,
  preferences,
  chatHarness,
}: SettingsDialogProps) {
  const [query, setQuery] = useState('');
  const [refresh, setRefresh] = useState<'idle' | 'pending' | 'done' | 'failed'>('idle');
  const refreshing = refresh === 'pending';
  async function refreshAccess() {
    if (refreshing || refreshDisabled) return;
    if (!onRefreshProjectAccess) {
      onRefresh();
      return;
    }
    setRefresh('pending');
    try {
      await onRefreshProjectAccess();
      setRefresh('done');
    } catch {
      setRefresh('failed');
    }
  }
  if (!familiar) {
    return (
      <EmptyState icon="folder-open" title="No familiar selected">
        Select a familiar to see the projects Coven declares for it.
      </EmptyState>
    );
  }
  const all = familiar.projectAccess;
  // Keep labels stable as the list narrows.
  const repeatedNames = repeatedLabels(all.map((project) => sameName(project.name)));
  const ambiguousPaths = repeatedLabels(all.map((project) => homeRelative(project.path)));
  const writes = all.filter((project) => project.access === 'write').length;
  const needle = query.trim().normalize().toLowerCase();
  const shown = needle
    ? all.filter((project) =>
        [project.name, project.path, homeRelative(project.path)].some((field) =>
          field.normalize().toLowerCase().includes(needle),
        ),
      )
    : all;
  return (
    <>
      <div className="coven-access-hero">
        <FamiliarAvatar
          name={familiar.name}
          emblemUrl={familiar.emblemUrl}
          avatarUrl={familiar.avatarUrl}
          size={36}
        />
        <div className="fr-row-copy">
          <p className="coven-settings-row-label">{familiar.name}</p>
          <p className="coven-settings-row-hint" aria-live="polite">
            {refreshing
              ? 'Checking the project registry and grants…'
              : refresh === 'done'
                ? familiar.projectAccessUnavailable
                  ? 'Project access is still unknown. Check the registry and grants in Coven.'
                  : 'Project access refreshed.'
                : "Declared in Coven's project registry and grants"}
          </p>
        </div>
        <FamButton
          size="sm"
          busy={refreshing}
          disabled={refreshDisabled}
          aria-disabled={refreshing || undefined}
          aria-busy={refreshing || undefined}
          onClick={() => void refreshAccess()}
        >
          {refreshing ? 'Refreshing project access…' : 'Refresh project access'}
        </FamButton>
      </div>
      {refresh === 'failed' ? (
        <Notice tone="danger" alert title="Couldn't refresh project access">
          Try again. If it keeps failing, check that Coven is running.
        </Notice>
      ) : null}
      {all.length ? (
        <div className="coven-settings-group">
          <SectionHeading
            action={
              <span className="coven-access-counts">
                {[
                  writes ? `${writes} read and write` : '',
                  all.length - writes ? `${all.length - writes} read only` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            }
          >
            {all.length} {all.length === 1 ? 'project' : 'projects'}
          </SectionHeading>
          {all.length > 6 || query ? (
            <SearchField
              aria-label="Filter projects"
              placeholder="Filter projects"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          ) : null}
          <output className="coven-sr-only" aria-live="polite" aria-label="Project filter results">
            {needle ? `${shown.length} of ${all.length} projects` : ''}
          </output>
          <section
            className="fr-card coven-access-scroll"
            aria-label="Project access list"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users must be able to focus and scroll the project list.
            tabIndex={0}
          >
            <ul
              className="fr-rows coven-access-list"
              aria-label={`${familiar.name}'s declared project access`}
            >
              {shown.map((project) => (
                <li key={`${project.path}:${project.access}`} className="coven-access-item">
                  <span className="coven-access-name">{project.name}</span>
                  <StatusPill tone={project.access === 'write' ? 'warning' : 'neutral'}>
                    {project.access === 'write' ? 'Read and write' : 'Read only'}
                  </StatusPill>
                  <span
                    className="coven-access-path"
                    data-full={ambiguousPaths.has(homeRelative(project.path)) || undefined}
                    title={project.path}
                  >
                    <bdi dir="ltr">
                      {ambiguousPaths.has(homeRelative(project.path))
                        ? project.path
                        : homeRelative(project.path)}
                    </bdi>
                  </span>
                  <CopyButton
                    className="coven-access-copy"
                    text={project.path}
                    label={
                      repeatedNames.has(sameName(project.name))
                        ? `Copy ${project.name} path: ${project.path}`
                        : `Copy ${project.name} path`
                    }
                  />
                </li>
              ))}
              {shown.length === 0 ? (
                <li className="coven-settings-note">No projects match “{query.trim()}”.</li>
              ) : null}
            </ul>
          </section>
        </div>
      ) : (
        <EmptyState
          icon="folder-open"
          title={
            familiar.projectAccessUnavailable ? 'Project access is unknown' : 'No projects yet'
          }
        >
          {familiar.projectAccessUnavailable
            ? `Chat could not read Coven's project registry or grants, so ${familiar.name}'s declared access is unknown. Check them in Coven, then refresh.`
            : `No project access is declared for ${familiar.name} in Coven's project registry or grants.`}
        </EmptyState>
      )}
      <p className="coven-settings-footnote">
        To edit grants, open the familiar's Projects tab in Coven Cave, then refresh project access
        here. Familiar chats can change files and run commands beyond these projects without asking
        for permission.
        {onAntigravity({ preferences, chatHarness })
          ? " On Antigravity, they can change files but can't run commands."
          : ''}
      </p>
    </>
  );
}

function DevicesSection({ companion }: SettingsDialogProps) {
  return (
    <Group>
      <Row
        label="Chat from your iPhone"
        hint="Keep this Mac awake with Chat running. Use the same local network or choose Tailscale on the same tailnet."
        control={companion}
      />
      <Row
        label="Remote screen"
        hint="The Screen tab in a familiar's details panel opens a remote desktop over VNC. It starts view only."
      />
    </Group>
  );
}

function ShortcutsSection() {
  const apple = isApplePlatform();
  return (
    <Group>
      {shortcutList(apple).map((shortcut) => (
        <div className="coven-settings-row coven-shortcut" key={shortcut.label}>
          <p>
            {shortcut.label}
            <span className="coven-sr-only">
              . Press {shortcut.keys.map((key) => keyName(key, apple)).join(' plus ')}.
            </span>
          </p>
          <span className="coven-shortcut-keys" aria-hidden="true">
            {shortcut.keys.map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
          </span>
        </div>
      ))}
    </Group>
  );
}

function AboutSection({
  status,
  connected,
  onRefresh,
  refreshDisabled,
  updates,
}: SettingsDialogProps) {
  const refreshHint = useId();
  const [refreshFocused, setRefreshFocused] = useState(false);
  // A workspace reload temporarily clears connected while retaining the previous status.
  const checking = !connected && refreshDisabled;
  return (
    <>
      <div className="coven-about-hero">
        {/* The app icon (assets/brand/chat-app-icon-rounded.svg) carries its own tile. */}
        <img src={chatIconUrl} alt="" width={40} height={40} />
        <div className="fr-row-copy">
          <p className="coven-about-name">Coven Chat</p>
          <p className="coven-about-version">Version {packageJson.version}</p>
        </div>
      </div>
      {updates ? <Group title="Updates">{updates}</Group> : null}
      <Group title="Coven CLI">
        <Row
          label={checking ? 'Checking Coven…' : connected ? 'Connected' : 'Not connected'}
          hintId={refreshHint}
          hint={
            <>
              <span aria-live="polite">
                {checking
                  ? 'Waiting for local data.'
                  : status || 'Chat has not reached the Coven CLI yet.'}
              </span>
              {refreshDisabled && !checking ? (
                <span style={{ display: 'block' }}>
                  Refresh is unavailable during replies, loading and chat changes. Try again when
                  they finish.
                </span>
              ) : null}
            </>
          }
          control={
            <FamButton
              aria-describedby={refreshHint}
              aria-busy={checking || undefined}
              aria-disabled={refreshDisabled || undefined}
              disabled={refreshDisabled && !refreshFocused}
              onFocus={() => setRefreshFocused(true)}
              onBlur={() => setRefreshFocused(false)}
              onClick={() => {
                if (!refreshDisabled) onRefresh();
              }}
            >
              Refresh local data
            </FamButton>
          }
        />
        <RuntimeDetails
          label="Version"
          hint="See which Coven installation Chat uses, and copy the details for support."
        />
      </Group>
      <Group title="Privacy">
        <Row
          label="What this window stores"
          hint="Your place in the app and these preferences, in local storage. Drafts stay in memory, and message text is never written there."
        />
      </Group>
    </>
  );
}
