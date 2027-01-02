import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import chatIconUrl from '../../assets/brand/chat-app-icon-rounded.svg';
import { CopyButton } from '../coven/copy-button';
import { RuntimeDetails } from '../coven/runtime-details';
import { TextInput } from '../design/controls';
import { Disclosure, FamButton, ThinkingIndicator } from '../design/familiars-ui';
import { Notice } from '../design/inspector';
import { Icon } from '../design/minimal-icons';
import {
  chatReachable,
  covenOutdated,
  createSetup,
  engineOutdated,
  type Setup,
  type SetupReport,
  type SetupRunEvent,
  type SetupRunStep,
  setupComplete,
} from '../lib/setup';
import './onboarding.css';

const defaultSetup = createSetup();

type Phase =
  | { kind: 'checking' }
  | { kind: 'report'; report: SetupReport }
  | { kind: 'failed'; message: string }
  | { kind: 'chat' };

/** A step Chat is completing, with its latest progress. */
type Run = {
  step: SetupRunStep;
  id: string;
  checking?: boolean;
  cancellation?: 'pending' | 'failed';
  stage?: 'download' | 'install';
  received?: number;
  total?: number;
  line?: string;
  /** A sign-in address to use if the browser did not open. */
  link?: string;
};
type Runner = {
  run: Run | null;
  failure: { step: SetupRunStep; message: string } | null;
  start: (step: SetupRunStep) => void;
  stop: (() => void) | undefined;
  available: boolean;
  busy: boolean;
};

/**
 * How a step reads at a glance. `next` is the first one still needed and holds
 * the only main button; `waiting` steps come after it; a `problem` is one Chat
 * can't get past by itself, or one that just failed.
 */
type StepState = 'done' | 'next' | 'waiting' | 'problem';
/** Where a step sits: its number, and whether it is the first one still needed. */
type Place = { number: number; next: boolean };

/** The native message for a stopped run. */
const RUN_CANCELLED = 'You stopped this run.';

function runId() {
  return `setup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function advance(run: Run, event: SetupRunEvent): Run {
  if (event.type === 'line') return { ...run, line: event.text };
  if (event.type === 'link') return { ...run, link: event.url };
  if (event.stage === 'install') return { ...run, stage: 'install' };
  return { ...run, stage: 'download', received: event.received, total: event.total };
}

/**
 * First-run setup in front of the chat. It checks what a new person still
 * needs (Coven, its engine, a model sign-in, a familiar) and shows the chat
 * as soon as everything is in place. Coven and its engine are required; the
 * rest can be skipped with **Continue to Chat**, so a sign-in this check
 * cannot see never locks out a working setup. An engine older than Chat needs
 * cannot be skipped: the engine step offers the update instead.
 */
export function Onboarding({
  setup = defaultSetup,
  children,
}: {
  setup?: Setup;
  children: ReactNode;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' });
  const [rechecking, setRechecking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [failure, setFailure] = useState<Runner['failure']>(null);
  const latest = useRef(0);
  const running = useRef(false);
  const stopRequested = useRef<string | null>(null);
  const check = useCallback(async (): Promise<SetupReport | null> => {
    const id = ++latest.current;
    setRechecking(true);
    try {
      const report = await setup.check();
      if (id !== latest.current) return null;
      setPhase(
        report === null || setupComplete(report) ? { kind: 'chat' } : { kind: 'report', report },
      );
      return report;
    } catch (error) {
      if (id !== latest.current) return null;
      setPhase({
        kind: 'failed',
        message: error instanceof Error ? error.message : 'Chat could not check your setup.',
      });
      return null;
    } finally {
      if (id === latest.current) setRechecking(false);
    }
  }, [setup]);
  useEffect(() => {
    void check();
  }, [check]);

  const start = useCallback(
    async (step: SetupRunStep) => {
      if (!setup.run || running.current) return;
      running.current = true;
      setFailure(null);
      let next: SetupRunStep | null = step;
      while (next) {
        const current: SetupRunStep = next;
        next = null;
        const id = runId();
        setRun({ step: current, id });
        try {
          await setup.run(id, current, (event) =>
            setRun((value) => (value?.id === id ? advance(value, event) : value)),
          );
        } catch (error) {
          setFailure({
            step: current,
            message:
              error instanceof Error ? error.message : 'This setup step did not finish. Try again.',
          });
          break;
        }
        // Keep the controls busy while check publishes its report. The next
        // step may start automatically, without another user action.
        setRun({ step: current, id, checking: true });
        const report = await check();
        // The installer may finish successfully just as Cancel is pressed.
        // Check what landed, but never start another step after that request.
        if (
          current === 'install_coven' &&
          stopRequested.current !== id &&
          report?.coven.ok &&
          !report.engine.ok &&
          !report.engine.override
        ) {
          next = 'install_engine';
        }
      }
      setRun(null);
      running.current = false;
    },
    [setup, check],
  );
  const runner: Runner = {
    run,
    failure,
    start: (step) => void start(step),
    stop: setup.cancel
      ? () => {
          if (!run || run.cancellation === 'pending' || !setup.cancel) return;
          const update = (cancellation: NonNullable<Run['cancellation']>) => {
            setRun((value) =>
              value?.id === run.id && !value.checking ? { ...value, cancellation } : value,
            );
          };
          stopRequested.current = run.id;
          update('pending');
          void setup.cancel(run.id).catch(() => update('failed'));
        }
      : undefined,
    available: Boolean(setup.run),
    busy: rechecking || creating || run !== null,
  };

  if (phase.kind === 'chat') return children;
  const report = phase.kind === 'report' ? phase.report : null;
  const held = Boolean(
    report?.coven.databaseProblem ?? report?.coven.daemonProblem ?? report?.coven.slow,
  );
  const next = report
    ? [report.coven, report.engine, report.signIn, report.familiar].findIndex((step) => !step.ok)
    : -1;
  const place = (index: number): Place => ({ number: index + 1, next: index === next });
  // With no step to act on, checking again is what moves setup on.
  const onlyCheck = phase.kind === 'failed' || held;
  return (
    <main className="fr-shell coven-onboarding" aria-busy={rechecking}>
      <div className="coven-onboarding-card">
        <header className="coven-onboarding-header">
          <img src={chatIconUrl} alt="" width={56} height={56} />
          <h1>Set up Coven Chat</h1>
          <p>
            Coven Chat talks to familiars that run on this computer.
            {onlyCheck ? null : ' Here is what it still needs.'}
          </p>
        </header>
        {phase.kind === 'checking' ? (
          <div className="coven-onboarding-checking">
            <ThinkingIndicator label="Checking your setup…" />
          </div>
        ) : phase.kind === 'failed' ? (
          <Notice tone="danger" alert title="Chat could not check your setup">
            {phase.message}
          </Notice>
        ) : (
          <ol className="fr-card coven-onboarding-steps">
            <CovenStep report={phase.report} runner={runner} place={place(0)} />
            {held ? null : (
              <>
                <EngineStep report={phase.report} runner={runner} place={place(1)} />
                <SignInStep report={phase.report} runner={runner} place={place(2)} />
                <FamiliarStep
                  report={phase.report}
                  create={setup.createFamiliar}
                  creating={creating}
                  setCreating={setCreating}
                  busy={runner.busy}
                  place={place(3)}
                  onCreated={check}
                />
              </>
            )}
          </ol>
        )}
        {phase.kind === 'checking' ? null : (
          <footer className="coven-onboarding-actions">
            <FamButton
              variant={onlyCheck ? 'primary' : 'secondary'}
              disabled={creating || run !== null}
              aria-disabled={rechecking || undefined}
              onClick={() => {
                // Native disabling drops keyboard focus during a manual recheck.
                if (!rechecking) void check();
              }}
            >
              {rechecking ? 'Checking…' : 'Check again'}
            </FamButton>
            {!creating &&
            run === null &&
            (phase.kind === 'failed' || chatReachable(phase.report)) ? (
              <FamButton
                onClick={() => {
                  // A manual check may still be pending. It must never unmount an open chat.
                  latest.current++;
                  setPhase({ kind: 'chat' });
                }}
              >
                Continue to Chat
              </FamButton>
            ) : null}
          </footer>
        )}
      </div>
    </main>
  );
}

/** Whether one of these runs just failed. Stopping one on purpose isn't a failure. */
function failed(runner: Runner, ...steps: SetupRunStep[]) {
  const { failure } = runner;
  return failure !== null && steps.includes(failure.step) && failure.message !== RUN_CANCELLED;
}

function Step({
  title,
  done = false,
  problem = false,
  place,
  children,
}: {
  title: string;
  done?: boolean;
  problem?: boolean;
  place: Place;
  children: ReactNode;
}) {
  const state: StepState = done ? 'done' : problem ? 'problem' : place.next ? 'next' : 'waiting';
  return (
    <li
      className="coven-onboarding-step"
      data-state={state}
      aria-current={place.next ? 'step' : undefined}
    >
      <span className="coven-onboarding-mark" aria-hidden="true">
        {state === 'done' ? (
          <Icon name="check-circle-fill" size={24} />
        ) : state === 'problem' ? (
          <Icon name="warning-circle-fill" size={24} />
        ) : (
          place.number
        )}
      </span>
      <section aria-label={title}>
        <h2>
          {title}
          <span className="coven-onboarding-visually-hidden">{done ? ' (done)' : ' (needed)'}</span>
        </h2>
        {children}
      </section>
    </li>
  );
}

function Command({ command, copyLabel = 'Copy command' }: { command: string; copyLabel?: string }) {
  return (
    <div className="coven-onboarding-command">
      {/* A paragraph, not a bare inline element: WebKitGTK gave AT-SPI an inline
          element laid out as a flex item without its text, so on Linux the
          command read as an empty section beside Copy command (#590). The
          chat's error alert had the same fix (#581). */}
      <p className="coven-onboarding-command-text">
        <code>{command}</code>
      </p>
      <CopyButton text={command} label={copyLabel} />
    </div>
  );
}

function percent(run: Run) {
  return run.total ? Math.min(100, Math.floor(((run.received ?? 0) / run.total) * 100)) : 0;
}

function signInProvider(step: SetupRunStep) {
  if (step === 'sign_in_claude') return 'Claude';
  if (step === 'sign_in_chatgpt') return 'ChatGPT';
  return null;
}

function describe(run: Run) {
  const provider = signInProvider(run.step);
  if (provider) {
    return `Finish signing in with ${provider} in your browser, then come back here.`;
  }
  if (run.step === 'install_engine') return run.line ?? 'Installing the engine…';
  if (run.stage === 'download') return `Downloading Coven… ${percent(run)}%`;
  if (run.stage === 'install') return 'Installing Coven…';
  return 'Starting…';
}

/** The button that completes a step, its live progress, and why it stopped. */
function RunControls({
  step,
  label,
  runner,
  lead,
}: {
  step: SetupRunStep;
  label: string;
  runner: Runner;
  /** Whether this is the one thing to do next. */
  lead: boolean;
}) {
  const active = runner.run?.step === step ? runner.run : null;
  const provider = signInProvider(step);
  const failure = runner.failure?.step === step ? runner.failure.message : null;
  if (runner.run?.checking) {
    return active ? <output className="coven-onboarding-run-status">Checking setup…</output> : null;
  }
  if (active) {
    const measured = active.stage === 'download' && active.total;
    // A sign-in waits on the person, in their browser, so it has no progress to draw.
    return (
      <div className="coven-onboarding-run">
        {provider ? (
          <ThinkingIndicator label={describe(active)} />
        ) : (
          <>
            <span className="coven-onboarding-bar">
              <progress
                aria-label={`${label} progress`}
                {...(measured ? { value: active.received ?? 0, max: active.total } : {})}
              />
            </span>
            <output className="coven-onboarding-run-status">{describe(active)}</output>
          </>
        )}
        {runner.stop ? (
          <FamButton
            size="sm"
            aria-disabled={active.cancellation === 'pending' || undefined}
            onClick={runner.stop}
          >
            {active.cancellation === 'pending' ? 'Stopping…' : 'Cancel'}
          </FamButton>
        ) : null}
        {active.cancellation === 'failed' ? (
          <p className="coven-onboarding-failure" role="alert">
            Chat could not stop this step. Try Cancel again or wait for it to finish.
          </p>
        ) : null}
        {active.link ? (
          <div className="coven-onboarding-link">
            <p>If your browser did not open, copy this link into it:</p>
            <Command command={active.link} copyLabel="Copy sign-in link" />
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <>
      {failure === RUN_CANCELLED ? (
        <p role="alert">Stopped. You can start it again.</p>
      ) : failure ? (
        <p className="coven-onboarding-failure" role="alert">
          {failure}
        </p>
      ) : null}
      <FamButton
        variant={lead ? 'primary' : 'secondary'}
        disabled={runner.busy}
        onClick={() => runner.start(step)}
      >
        {failure ? (provider ? `Try again with ${provider}` : 'Try again') : label}
      </FamButton>
    </>
  );
}

type StepProps = { report: SetupReport; runner: Runner; place: Place };

function CovenStep({ report, runner, place }: StepProps) {
  if (!report.platform.ok) {
    return (
      <Step title="Coven" problem place={place}>
        <p>Coven Chat does not support this computer yet.</p>
      </Step>
    );
  }
  const problem = report.coven.databaseProblem ?? report.coven.daemonProblem;
  if (problem) {
    return (
      <Step title="Coven" problem place={place}>
        <p role="alert">{problem}</p>
        <RuntimeDetails />
      </Step>
    );
  }
  if (report.coven.slow) {
    return (
      <Step title="Coven" problem place={place}>
        <p role="alert">
          Coven didn't answer in time. This computer may be busy. Wait a moment, then choose Check
          again.
        </p>
        {runner.available ? (
          <Disclosure
            label="If this keeps happening"
            // A repair that already failed says why in here.
            defaultOpen={runner.failure?.step === 'install_coven'}
          >
            <p>
              Chat can install or repair its own copy. Your terminal installation and conversation
              history stay in place.
            </p>
            <RunControls step="install_coven" label="Repair Coven" runner={runner} lead={false} />
          </Disclosure>
        ) : null}
        <RuntimeDetails />
      </Step>
    );
  }
  const { version, required, path } = report.coven;
  const installCommand =
    required && /^\d+\.\d+\.\d+$/.test(required)
      ? `npm install -g @opencoven/cli@${required}`
      : 'npm install -g @opencoven/cli';
  if (covenOutdated(report)) {
    return (
      <Step title="Coven" problem={failed(runner, 'install_coven')} place={place}>
        <p>
          {version ? `This computer has ${version}.` : 'Chat could not verify the installed Coven.'}
          {required ? ` Chat supports Coven ${required}.` : null}
        </p>
        {path ? (
          <p>
            Found at <code>{path}</code>
          </p>
        ) : null}
        <p>
          Chat can install or repair its own copy. Your terminal installation and conversation
          history stay in place.
        </p>
        <RuntimeDetails />
        {runner.available ? (
          <RunControls
            step="install_coven"
            label="Update Coven"
            runner={runner}
            lead={place.next}
          />
        ) : (
          <>
            <p>
              If you manage Coven with npm, check the version before changing your terminal
              installation.
            </p>
            <Command command={installCommand} />
          </>
        )}
      </Step>
    );
  }
  return (
    <Step
      title="Coven"
      done={report.coven.ok}
      problem={failed(runner, 'install_coven')}
      place={place}
    >
      {report.coven.ok ? (
        <>
          <p>{version ? `Installed: ${version}.` : 'Installed.'}</p>
          {path ? (
            <Disclosure label="Coven executable">
              <code>{path}</code>
            </Disclosure>
          ) : null}
        </>
      ) : runner.available ? (
        <>
          <p>Coven runs your familiars on this computer. Chat installs it, then its engine.</p>
          <RunControls
            step="install_coven"
            label="Install Coven"
            runner={runner}
            lead={place.next}
          />
          <Disclosure label="Install it in a terminal instead">
            <p>This way needs Node.js.</p>
            <Command command={installCommand} />
          </Disclosure>
        </>
      ) : (
        <>
          <p>
            Coven runs your familiars on this computer. Run this in a terminal (it needs Node.js):
          </p>
          <Command command={installCommand} />
        </>
      )}
    </Step>
  );
}

/** What Chat found and what it needs, in the reader's terms. */
function engineVersions({ version, required, override }: SetupReport['engine']) {
  const need = required ? `Chat needs ${required} or newer.` : 'Chat needs a newer one.';
  if (override) {
    const found = version ? `engine ${version}` : 'an engine whose version Chat could not read';
    return `The COVEN_ENGINE_BIN variable points to ${found}. ${need}`;
  }
  const found = version
    ? `This computer has engine ${version}.`
    : 'Chat could not read the version of the engine on this computer.';
  return `${found} ${need}`;
}

function EngineStep({ report, runner, place }: StepProps) {
  const command = report.engine.command ?? 'coven engine install';
  if (engineOutdated(report)) {
    return (
      <Step
        title="Coven engine"
        problem={
          (report.engine.override === true && place.next) || failed(runner, 'install_engine')
        }
        place={place}
      >
        <p>{engineVersions(report.engine)}</p>
        <p>
          Familiars cannot run until the engine is updated. On an older engine, a familiar that is
          signed in with Claude is refused many commands and any folder outside its workspace, and
          security fixes are missing.
        </p>
        {report.engine.override ? (
          <p>
            Update the engine that variable points to, or remove the variable so Coven uses its own
            engine. Then reopen Coven Chat.
          </p>
        ) : runner.available ? (
          <>
            <RunControls
              step="install_engine"
              label="Update the engine"
              runner={runner}
              lead={place.next}
            />
            <Disclosure label="Update it in a terminal instead">
              <Command command={command} />
            </Disclosure>
          </>
        ) : (
          <>
            <p>To update it, run this in a terminal:</p>
            <Command command={command} />
          </>
        )}
      </Step>
    );
  }
  return (
    <Step
      title="Coven engine"
      done={report.engine.ok}
      problem={failed(runner, 'install_engine')}
      place={place}
    >
      {report.engine.ok ? (
        <p>Installed.</p>
      ) : report.coven.ok && runner.available ? (
        <>
          <p>The engine is what answers your messages.</p>
          <RunControls
            step="install_engine"
            label="Install the engine"
            runner={runner}
            lead={place.next}
          />
          <Disclosure label="Install it in a terminal instead">
            <Command command={command} />
          </Disclosure>
        </>
      ) : report.coven.ok ? (
        <>
          <p>The engine is what answers your messages. Run this in a terminal:</p>
          <Command command={command} />
        </>
      ) : (
        <p>{covenOutdated(report) ? 'Update Coven first.' : 'Install Coven first.'}</p>
      )}
    </Step>
  );
}

function SignInStep({ report, runner, place }: StepProps) {
  const { signIn } = report;
  if (signIn.ok) {
    const route =
      signIn.claude === 'signed-in'
        ? 'Signed in with your Claude subscription.'
        : signIn.chatgpt === 'signed-in'
          ? 'Signed in with ChatGPT.'
          : signIn.antigravity === 'signed-in'
            ? 'Signed in with Antigravity.'
            : 'Signed in.';
    return (
      <Step title="Model sign-in" done place={place}>
        <p>{route}</p>
      </Step>
    );
  }
  const shell = report.platform.os === 'windows' ? 'a PowerShell window' : 'a terminal';
  const claude = signIn.claude !== 'missing' && runner.available;
  const chatgpt = report.engine.ok && runner.available;
  return (
    <Step
      title="Model sign-in"
      problem={failed(runner, 'sign_in_claude', 'sign_in_chatgpt')}
      place={place}
    >
      {place.next ? (
        <p>Familiars need a model to answer. Sign in with an account you already have.</p>
      ) : null}
      {claude || chatgpt ? (
        <div className="coven-onboarding-routes">
          {claude ? (
            <RunControls
              step="sign_in_claude"
              label="Sign in with Claude"
              runner={runner}
              lead={place.next}
            />
          ) : null}
          {chatgpt ? (
            <RunControls
              step="sign_in_chatgpt"
              label="Sign in with ChatGPT"
              runner={runner}
              lead={place.next && !claude}
            />
          ) : null}
        </div>
      ) : null}
      {signIn.claude === 'missing' && !chatgpt && !report.engine.ok ? (
        // Not its turn yet, and ChatGPT may need no terminal at all.
        <p>Sign in with Claude or ChatGPT once the engine is ready.</p>
      ) : signIn.claude === 'missing' ? (
        <>
          <p>
            {chatgpt
              ? `Or, to use your Claude subscription, install Claude Code in ${shell}.`
              : `To use your Claude subscription, install Claude Code in ${shell}.`}{' '}
            <span>Then choose Check again.</span>
          </p>
          <Command command={signIn.claudeInstaller} />
        </>
      ) : claude ? (
        <Disclosure label="Sign in in a terminal instead">
          <p>This signs in with Claude.</p>
          <Command command="claude auth login" />
        </Disclosure>
      ) : (
        <>
          <p>Sign in to Claude Code in a terminal:</p>
          <Command command="claude auth login" />
        </>
      )}
      {signIn.antigravity === 'signed-out' ? (
        <>
          <p>
            Or sign in to Google Antigravity in {shell} (Gemini 4 Neon, Gemini 4 Carbon, and
            Orchestrator require an eligible paid or Workspace/Enterprise plan):
          </p>
          <Command command="agy login" />
        </>
      ) : signIn.antigravity === 'missing' ? (
        <p>
          To use Google Antigravity models instead, install the Antigravity CLI, run{' '}
          <code>agy login</code> in {shell}, then choose Check again.
        </p>
      ) : null}
    </Step>
  );
}

function FamiliarStep({
  report,
  create,
  creating,
  setCreating,
  busy,
  place,
  onCreated,
}: {
  report: SetupReport;
  create: Setup['createFamiliar'];
  creating: boolean;
  setCreating: (creating: boolean) => void;
  busy: boolean;
  place: Place;
  onCreated: () => Promise<SetupReport | null>;
}) {
  const { count, ok } = report.familiar;
  const failureId = useId();
  const [name, setName] = useState('');
  const [failure, setFailure] = useState('');
  if (ok) {
    return (
      <Step title="A familiar" done place={place}>
        <p>{count === 1 ? 'One familiar is ready.' : `${count} familiars are ready.`}</p>
      </Step>
    );
  }
  if (!create || !report.coven.ok) {
    return (
      <Step title="A familiar" place={place}>
        <p>
          {report.coven.ok
            ? 'You do not have a familiar yet.'
            : 'Install Coven first, then create your first familiar here.'}
        </p>
      </Step>
    );
  }
  return (
    <Step title="A familiar" place={place}>
      <p>A familiar is who you chat with. Give your first one a name.</p>
      <form
        className="coven-onboarding-familiar"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !name.trim()) return;
          setCreating(true);
          setFailure('');
          create(name)
            .then(onCreated)
            .catch((error: unknown) =>
              setFailure(
                error instanceof Error ? error.message : 'The familiar could not be created.',
              ),
            )
            .finally(() => setCreating(false));
        }}
      >
        <TextInput
          aria-label="Familiar name"
          aria-describedby={failure ? failureId : undefined}
          readOnly={creating}
          autoComplete="off"
          maxLength={64}
          placeholder="Astra"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setFailure('');
          }}
        />
        <FamButton
          variant={place.next ? 'primary' : 'secondary'}
          type="submit"
          busy={creating}
          disabled={busy || !name.trim()}
        >
          {creating ? 'Creating…' : 'Create familiar'}
        </FamButton>
      </form>
      {failure ? (
        <p className="coven-onboarding-failure" id={failureId} role="alert">
          {failure}
        </p>
      ) : null}
    </Step>
  );
}
