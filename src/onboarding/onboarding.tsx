import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import chatIconUrl from '../../assets/brand/chat-app-icon-rounded.svg';
import { CopyButton } from '../coven/copy-button';
import { RuntimeDetails } from '../coven/runtime-details';
import { Disclosure, FamButton } from '../design/familiars-ui';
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
  stop: () => void;
  available: boolean;
};

/** The native message for a stopped run. */
const RUN_CANCELLED = 'Coven run cancelled.';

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
  const [run, setRun] = useState<Run | null>(null);
  const [failure, setFailure] = useState<Runner['failure']>(null);
  const latest = useRef(0);
  const running = useRef(false);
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
        // Installing Coven continues straight on to its engine.
        if (current === 'install_coven' && report?.coven.ok && !report.engine.ok) {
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
    stop: () => {
      if (run && setup.cancel) void setup.cancel(run.id).catch(() => undefined);
    },
    available: Boolean(setup.run),
  };

  if (phase.kind === 'chat') return children;
  return (
    <main className="fr-shell coven-onboarding" aria-busy={rechecking}>
      <div className="coven-onboarding-card">
        <header className="coven-onboarding-header">
          <img src={chatIconUrl} alt="" width={56} height={56} />
          <h1>Set up Coven Chat</h1>
          <p>
            Coven Chat talks to familiars that run on this computer. Here is what it still needs.
          </p>
        </header>
        {phase.kind === 'checking' ? (
          <output className="coven-onboarding-status">Checking your setup…</output>
        ) : phase.kind === 'failed' ? (
          <p className="coven-onboarding-status" role="alert">
            Chat could not check your setup: {phase.message}
          </p>
        ) : (
          <ol className="coven-onboarding-steps">
            <CovenStep report={phase.report} runner={runner} />
            {!phase.report.coven.databaseProblem && !phase.report.coven.daemonProblem && (
              <>
                <EngineStep report={phase.report} runner={runner} />
                <SignInStep report={phase.report} runner={runner} />
                <FamiliarStep report={phase.report} setup={setup} onCreated={() => void check()} />
              </>
            )}
          </ol>
        )}
        {phase.kind === 'checking' ? null : (
          <footer className="coven-onboarding-actions">
            <FamButton
              variant="primary"
              disabled={run !== null}
              aria-disabled={rechecking || undefined}
              onClick={() => {
                // Native disabling drops keyboard focus during a manual recheck.
                if (!rechecking) void check();
              }}
            >
              {rechecking ? 'Checking…' : 'Check again'}
            </FamButton>
            {run === null && (phase.kind === 'failed' || chatReachable(phase.report)) ? (
              <FamButton onClick={() => setPhase({ kind: 'chat' })}>Continue to Chat</FamButton>
            ) : null}
          </footer>
        )}
      </div>
    </main>
  );
}

function Step({ title, done, children }: { title: string; done: boolean; children: ReactNode }) {
  return (
    <li className="coven-onboarding-step" data-done={done}>
      <Icon name={done ? 'check-circle-fill' : 'warning-circle-fill'} size={18} />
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

function Command({ command }: { command: string }) {
  return (
    <div className="coven-onboarding-command">
      {/* A paragraph, not a bare inline element: WebKitGTK gave AT-SPI an inline
          element laid out as a flex item without its text, so on Linux the
          command read as an empty section beside Copy command (#590). The
          chat's error alert had the same fix (#581). */}
      <p className="coven-onboarding-command-text">
        <code>{command}</code>
      </p>
      <CopyButton text={command} label="Copy command" />
    </div>
  );
}

function percent(run: Run) {
  return run.total ? Math.min(100, Math.floor(((run.received ?? 0) / run.total) * 100)) : 0;
}

function describe(run: Run) {
  if (run.step === 'sign_in_claude' || run.step === 'sign_in_chatgpt') {
    return 'Finish signing in in your browser, then come back here.';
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
}: {
  step: SetupRunStep;
  label: string;
  runner: Runner;
}) {
  const active = runner.run?.step === step ? runner.run : null;
  const failure = runner.failure?.step === step ? runner.failure.message : null;
  if (runner.run?.checking) {
    return active ? <output className="coven-onboarding-run-status">Checking setup…</output> : null;
  }
  if (active) {
    const measured = active.stage === 'download' && active.total;
    return (
      <div className="coven-onboarding-run">
        <progress
          aria-label={`${label} progress`}
          {...(measured ? { value: active.received ?? 0, max: active.total } : {})}
        />
        <output className="coven-onboarding-run-status">{describe(active)}</output>
        {active.link ? (
          <div className="coven-onboarding-link">
            <p>If your browser did not open, copy this link into it:</p>
            <Command command={active.link} />
          </div>
        ) : null}
        <FamButton size="sm" onClick={runner.stop}>
          Cancel
        </FamButton>
      </div>
    );
  }
  return (
    <>
      <span>
        <FamButton
          variant="primary"
          size="sm"
          disabled={runner.run !== null}
          onClick={() => runner.start(step)}
        >
          {failure ? 'Try again' : label}
        </FamButton>
      </span>
      {failure ? (
        <p className="coven-onboarding-failure" role="alert">
          {failure === RUN_CANCELLED ? 'Stopped. You can start it again.' : failure}
        </p>
      ) : null}
    </>
  );
}

function CovenStep({ report, runner }: { report: SetupReport; runner: Runner }) {
  if (!report.platform.ok) {
    return (
      <Step title="Coven" done={false}>
        <p>Coven Chat does not support this computer yet.</p>
      </Step>
    );
  }
  const problem = report.coven.databaseProblem ?? report.coven.daemonProblem;
  if (problem) {
    return (
      <Step title="Coven" done={false}>
        <p role="alert">{problem}</p>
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
      <Step title="Coven" done={false}>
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
          <RunControls step="install_coven" label="Update Coven" runner={runner} />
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
    <Step title="Coven" done={report.coven.ok}>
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
          <RunControls step="install_coven" label="Install Coven" runner={runner} />
          <Disclosure className="coven-onboarding-manual" label="Install it in a terminal instead">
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

function EngineStep({ report, runner }: { report: SetupReport; runner: Runner }) {
  const command = report.engine.command ?? 'coven engine install';
  if (engineOutdated(report)) {
    return (
      <Step title="Coven engine" done={false}>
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
            <RunControls step="install_engine" label="Update the engine" runner={runner} />
            <Disclosure className="coven-onboarding-manual" label="Update it in a terminal instead">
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
    <Step title="Coven engine" done={report.engine.ok}>
      {report.engine.ok ? (
        <p>Installed.</p>
      ) : report.coven.ok && runner.available ? (
        <>
          <p>The engine is what answers your messages.</p>
          <RunControls step="install_engine" label="Install the engine" runner={runner} />
          <Disclosure className="coven-onboarding-manual" label="Install it in a terminal instead">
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

function SignInStep({ report, runner }: { report: SetupReport; runner: Runner }) {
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
      <Step title="Model sign-in" done>
        <p>{route}</p>
      </Step>
    );
  }
  const shell = report.platform.os === 'windows' ? 'a PowerShell window' : 'a terminal';
  return (
    <Step title="Model sign-in" done={false}>
      <p>Familiars need a model to answer. Sign in with an account you already have.</p>
      {signIn.claude === 'missing' ? (
        <>
          <p>To use your Claude subscription, first install Claude Code in {shell}:</p>
          <Command command={signIn.claudeInstaller} />
          <p>Then choose Check again.</p>
        </>
      ) : runner.available ? (
        <>
          <RunControls step="sign_in_claude" label="Sign in with Claude" runner={runner} />
          <Disclosure className="coven-onboarding-manual" label="Sign in in a terminal instead">
            <Command command="claude auth login" />
          </Disclosure>
        </>
      ) : (
        <>
          <p>Sign in to Claude Code in a terminal:</p>
          <Command command="claude auth login" />
        </>
      )}
      {report.engine.ok && runner.available ? (
        <RunControls step="sign_in_chatgpt" label="Sign in with ChatGPT" runner={runner} />
      ) : null}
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
  setup,
  onCreated,
}: {
  report: SetupReport;
  setup: Setup;
  onCreated: () => void;
}) {
  const { count, ok } = report.familiar;
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState('');
  if (ok) {
    return (
      <Step title="A familiar" done>
        <p>{count === 1 ? 'One familiar is ready.' : `${count} familiars are ready.`}</p>
      </Step>
    );
  }
  if (!setup.createFamiliar || !report.coven.ok) {
    return (
      <Step title="A familiar" done={false}>
        <p>
          {report.coven.ok
            ? 'You do not have a familiar yet.'
            : 'Install Coven first, then create your first familiar here.'}
        </p>
      </Step>
    );
  }
  const create = setup.createFamiliar;
  return (
    <Step title="A familiar" done={false}>
      <p>A familiar is who you chat with. Give your first one a name.</p>
      <form
        className="coven-onboarding-familiar"
        onSubmit={(event) => {
          event.preventDefault();
          if (creating) return;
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
        <input
          aria-label="Familiar name"
          autoComplete="off"
          className="coven-onboarding-input"
          maxLength={64}
          placeholder="Astra"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <FamButton variant="primary" size="sm" type="submit" disabled={creating || !name.trim()}>
          {creating ? 'Creating…' : 'Create familiar'}
        </FamButton>
      </form>
      {failure ? (
        <p className="coven-onboarding-failure" role="alert">
          {failure}
        </p>
      ) : null}
    </Step>
  );
}
