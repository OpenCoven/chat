import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Setup, SetupReport } from '../lib/setup';
import { Onboarding } from './onboarding';

const CURL = 'curl -fsSL https://claude.ai/install.sh | bash';
const IRM = 'irm https://claude.ai/install.ps1 | iex';

function report(overrides: Partial<SetupReport> = {}): SetupReport {
  return {
    platform: { ok: true, os: 'macos' },
    coven: { ok: true, version: 'coven 0.4.9' },
    engine: { ok: true },
    signIn: {
      ok: true,
      engine: 'signed-out',
      claude: 'signed-in',
      chatgpt: 'signed-out',
      claudeInstaller: CURL,
    },
    familiar: { ok: true, count: 2 },
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setupReturning(...results: (SetupReport | null | Error)[]): Setup & { calls: number } {
  const queue = [...results];
  const setup = {
    calls: 0,
    async check() {
      setup.calls++;
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next instanceof Error) throw next;
      return next ?? null;
    },
  };
  return setup;
}

async function renderWith(setup: Setup) {
  await act(async () => {
    render(
      <Onboarding setup={setup}>
        <p>The chat</p>
      </Onboarding>,
    );
  });
}

const step = (title: string) => screen.getByRole('region', { name: title });

describe('first-run setup', () => {
  it('shows the chat straight away when every step is done', async () => {
    await renderWith(setupReturning(report()));
    expect(screen.getByText('The chat')).toBeInTheDocument();
    expect(screen.queryByText('Set up Coven Chat')).not.toBeInTheDocument();
  });

  it('shows the chat outside the desktop app, where there is nothing to set up', async () => {
    await renderWith(setupReturning(null));
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('holds the chat back while Coven is missing and names the command', async () => {
    await renderWith(
      setupReturning(
        report({
          coven: { ok: false },
          engine: { ok: false },
          signIn: {
            ok: false,
            engine: 'missing',
            claude: 'missing',
            chatgpt: 'missing',
            claudeInstaller: CURL,
          },
          familiar: { ok: false, count: 0 },
        }),
      ),
    );
    expect(screen.queryByText('The chat')).not.toBeInTheDocument();
    expect(within(step('Coven')).getByText('npm install -g @opencoven/cli')).toBeInTheDocument();
    expect(within(step('Coven engine')).getByText('Install Coven first.')).toBeInTheDocument();
    // Not its turn: installing Claude Code now could be for nothing if ChatGPT is the account.
    expect(within(step('Model sign-in')).queryByText(CURL)).not.toBeInTheDocument();
    expect(
      within(step('Model sign-in')).getByText(
        'Sign in with Claude or ChatGPT once the engine is ready.',
      ),
    ).toBeInTheDocument();
    // Coven is required: there is no way past this step yet.
    expect(screen.queryByRole('button', { name: 'Continue to Chat' })).not.toBeInTheDocument();
  });

  it('puts each setup command in its own paragraph so Linux screen readers get its text (#590)', async () => {
    const missing = (ready: boolean) =>
      setupReturning(
        report({
          coven: { ok: ready },
          engine: { ok: ready },
          signIn: {
            ok: false,
            engine: 'missing',
            claude: 'missing',
            chatgpt: 'missing',
            claudeInstaller: CURL,
          },
          familiar: { ok: false, count: 0 },
        }),
      );
    // WebKitGTK gave AT-SPI an inline element laid out as a flex item without
    // its text, so on Linux the command read as an empty section next to Copy
    // command. A paragraph holding only the command keeps its text.
    for (const [title, command] of [
      ['Coven', 'npm install -g @opencoven/cli'],
      // Shown once its step can be acted on.
      ['Model sign-in', CURL],
    ] as const) {
      await renderWith(missing(title === 'Model sign-in'));
      const paragraph = within(step(title)).getByText(command).closest('p');
      expect(paragraph, title).not.toBeNull();
      expect(paragraph?.textContent).toBe(command);
      expect(paragraph?.parentElement?.querySelector('button')).toHaveAccessibleName(
        'Copy command',
      );
      cleanup();
    }
  });

  it('names the engine command once Coven is installed', async () => {
    await renderWith(setupReturning(report({ engine: { ok: false } })));
    const current = screen
      .getAllByRole('listitem')
      .filter((item) => item.getAttribute('aria-current') === 'step');
    expect(current.map((item) => item.querySelector('h2')?.textContent)).toEqual([
      'Coven engine (needed)',
    ]);
    expect(within(step('Coven')).getByText('Installed: coven 0.4.9.')).toBeInTheDocument();
    expect(within(step('Coven engine')).getByText('coven engine install')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue to Chat' })).not.toBeInTheDocument();
  });

  it('names the command the check reports for a missing engine', async () => {
    const command = `coven engine install --version 0.9.1 --sha256 ${'b'.repeat(64)}`;
    await renderWith(setupReturning(report({ engine: { ok: false, installed: false, command } })));
    expect(within(step('Coven engine')).getByText(command)).toBeInTheDocument();
    expect(within(step('Coven engine')).queryByText(/older engine/)).not.toBeInTheDocument();
  });

  it('asks for an older engine to be updated, says why, and holds the chat back until then', async () => {
    const command = `coven engine install --version 0.9.1 --sha256 ${'c'.repeat(64)}`;
    const outdated = report({
      engine: { ok: false, installed: true, version: '0.9.0', required: '0.9.1', command },
    });
    const run = vi.fn(async () => {});
    const setup = { ...setupReturning(outdated, report()), run };
    await renderWith(setup);
    const engine = step('Coven engine');
    expect(within(engine).getByRole('heading')).toHaveTextContent('Coven engine (needed)');
    expect(engine).toHaveTextContent('This computer has engine 0.9.0. Chat needs 0.9.1 or newer.');
    expect(engine).toHaveTextContent('Familiars cannot run until the engine is updated.');
    expect(engine).toHaveTextContent(/signed in with Claude is refused many commands/);
    expect(within(engine).getByText(command)).toBeInTheDocument();
    expect(within(engine).queryByRole('button', { name: 'Install the engine' })).toBeNull();
    // No chat runs on an older engine: the only way on is the update.
    expect(screen.queryByRole('button', { name: 'Continue to Chat' })).toBeNull();
    expect(screen.queryByText('The chat')).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(engine).getByRole('button', { name: 'Update the engine' }));
    });
    expect(run).toHaveBeenCalledWith(expect.any(String), 'install_engine', expect.any(Function));
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('keeps an unknown database out of the installer and conversation', async () => {
    const databaseProblem = 'Keep your data in place. Support code WARD_SCHEMA_UNKNOWN.';
    await renderWith(
      setupReturning(report({ coven: { ok: false, databaseProblem }, engine: { ok: false } })),
    );
    expect(step('Coven')).toHaveTextContent(databaseProblem);
    expect(screen.queryByText(/Install Coven first/)).toBeNull();
    expect(screen.queryByRole('heading', { name: /Model sign-in/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: /A familiar/ })).toBeNull();
    expect(
      screen.queryByRole('button', {
        name: /Install Coven|Update Coven|Continue to Chat|Create familiar/,
      }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled();
  });

  it('holds setup without offering to reinstall over an incompatible daemon', async () => {
    await renderWith(
      setupReturning(
        report({
          coven: { ok: false, daemonProblem: 'Finish active sessions first.' },
          engine: { ok: false },
        }),
      ),
    );
    expect(step('Coven')).toHaveTextContent('Finish active sessions first.');
    expect(screen.queryByText(/Install Coven first/)).toBeNull();
    expect(screen.queryByRole('heading', { name: /Model sign-in/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: /A familiar/ })).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Install Coven|Update Coven|Continue to Chat/ }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled();
  });

  it('asks to check again when Coven is slow, and keeps repairing it as a last resort (#1141)', async () => {
    const slow = report({
      coven: { ok: false, installed: true, slow: true, required: '0.5.3', path: '/bin/coven' },
      engine: { ok: false },
    });
    const run = vi.fn(async () => {});
    await renderWith({ ...setupReturning(slow, report()), run });
    const coven = step('Coven');
    expect(coven).toHaveTextContent("Coven didn't answer in time.");
    expect(coven).not.toHaveTextContent('Chat could not verify the installed Coven');
    expect(screen.queryByText(/(Install|Update) Coven first/)).toBeNull();
    expect(screen.queryByRole('heading', { name: /Model sign-in/ })).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Install Coven|Update Coven|Continue to Chat/ }),
    ).toBeNull();
    fireEvent.click(within(coven).getByText('If this keeps happening'));
    expect(within(coven).getByRole('button', { name: 'Repair Coven' })).toBeEnabled();
    expect(run).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    });
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('keeps showing why an update failed when Coven is then slow (#1141)', async () => {
    const coven = { ok: false, installed: true, required: '0.5.3' };
    const run = vi.fn(async () => {
      throw new Error('Coven could not be downloaded.');
    });
    await renderWith({
      ...setupReturning(report({ coven }), report({ coven: { ...coven, slow: true } })),
      run,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update Coven' }));
    });
    if (!screen.queryByText(/didn't answer in time/))
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      });
    expect(step('Coven')).toHaveTextContent("Coven didn't answer in time.");
    expect(screen.getByText('Coven could not be downloaded.')).toBeVisible();
  });

  it('updates a Coven too old for run budgets, as Chat v0.1.3 left it, and holds the chat back until then', async () => {
    const outdated = report({
      coven: { ok: false, installed: true, version: 'coven v0.4.10', required: '0.5.3' },
    });
    const run = vi.fn(async () => {});
    const setup = { ...setupReturning(outdated, report()), run };
    await renderWith(setup);
    const coven = step('Coven');
    expect(coven).toHaveTextContent('This computer has coven v0.4.10. Chat supports Coven 0.5.3.');
    expect(coven).toHaveTextContent('Chat can install or repair its own copy');
    expect(within(coven).queryByRole('button', { name: 'Install Coven' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue to Chat' })).toBeNull();
    expect(screen.queryByText('The chat')).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(coven).getByRole('button', { name: 'Update Coven' }));
    });
    expect(run).toHaveBeenCalledWith(expect.any(String), 'install_coven', expect.any(Function));
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('keeps the automatic Coven-to-engine handoff busy until the engine runs', async () => {
    const checked = deferred<SetupReport>();
    const engine = deferred<void>();
    const setup = {
      check: vi
        .fn()
        .mockResolvedValueOnce(
          report({
            coven: { ok: false, installed: true, version: '0.4.10', required: '0.5.3' },
          }),
        )
        .mockReturnValueOnce(checked.promise)
        .mockResolvedValue(report()),
      run: vi.fn().mockResolvedValueOnce(undefined).mockReturnValueOnce(engine.promise),
    };
    await renderWith(setup);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update Coven' }));
    });
    expect(
      screen.queryByRole('button', { name: /Update Coven|Update the engine|Cancel/ }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
    await act(async () =>
      checked.resolve(
        report({
          engine: { ok: false, installed: true, version: '0.9.0', required: '0.9.4' },
        }),
      ),
    );
    expect(setup.run.mock.calls.map((call) => call[1])).toEqual([
      'install_coven',
      'install_engine',
    ]);
    expect(
      screen.getByRole('progressbar', { name: 'Update the engine progress' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update the engine' })).toBeNull();
    await act(async () => engine.resolve());
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('offers a separate managed runtime when a terminal installation is incompatible', async () => {
    const path = '/Users/val/.local/lib/node_modules/@opencoven/cli/bin/coven';
    const run = vi.fn(async () => {});
    await renderWith({
      ...setupReturning(
        report({
          coven: { ok: false, installed: true, version: 'coven v0.5.2', required: '0.5.3', path },
          engine: { ok: false, installed: false },
        }),
      ),
      run,
    });
    const coven = step('Coven');
    expect(within(coven).getByText(path)).toBeInTheDocument();
    expect(coven).toHaveTextContent('Chat supports Coven 0.5.3.');
    expect(coven).toHaveTextContent(
      'Your terminal installation and conversation history stay in place.',
    );
    expect(within(coven).getByRole('button', { name: 'Update Coven' })).toBeInTheDocument();
    expect(step('Coven engine')).toHaveTextContent('Update Coven first.');
  });

  it('shows the update command when Chat cannot run the step itself', async () => {
    const command = `coven engine install --version 0.9.1 --sha256 ${'d'.repeat(64)}`;
    await renderWith(
      setupReturning(
        report({ engine: { ok: false, installed: true, required: '0.9.1', command } }),
      ),
    );
    const engine = step('Coven engine');
    expect(engine).toHaveTextContent(
      'Chat could not read the version of the engine on this computer. Chat needs 0.9.1 or newer.',
    );
    expect(engine).toHaveTextContent('To update it, run this in a terminal:');
    expect(within(engine).getByText(command)).toBeInTheDocument();
    expect(within(engine).queryByRole('button', { name: 'Update the engine' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue to Chat' })).toBeNull();
  });

  it('offers no install when a variable chose the older engine, and says how to fix it', async () => {
    const run = vi.fn(async () => {});
    const setup = {
      ...setupReturning(
        report({
          engine: {
            ok: false,
            installed: true,
            version: '0.9.0',
            required: '0.9.1',
            override: true,
          },
        }),
      ),
      run,
    };
    await renderWith(setup);
    const engine = step('Coven engine');
    expect(engine).toHaveTextContent(
      'The COVEN_ENGINE_BIN variable points to engine 0.9.0. Chat needs 0.9.1 or newer.',
    );
    expect(engine).toHaveTextContent(
      'Update the engine that variable points to, or remove the variable so Coven uses its own engine. Then reopen Coven Chat.',
    );
    // Whatever Chat installed would not be the engine Coven starts.
    expect(within(engine).queryByRole('button')).toBeNull();
    expect(within(engine).queryByText(/coven engine install/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue to Chat' })).toBeNull();
  });

  it('offers the Windows installer for Claude Code on Windows', async () => {
    await renderWith(
      setupReturning(
        report({
          platform: { ok: true, os: 'windows' },
          signIn: {
            ok: false,
            engine: 'signed-out',
            claude: 'missing',
            chatgpt: 'signed-out',
            claudeInstaller: IRM,
          },
        }),
      ),
    );
    expect(within(step('Model sign-in')).getByText(IRM)).toBeInTheDocument();
  });

  it('lets a person continue when only sign-in or a familiar is missing', async () => {
    await renderWith(
      setupReturning(
        report({
          signIn: {
            ok: false,
            engine: 'unknown',
            claude: 'signed-out',
            chatgpt: 'signed-out',
            claudeInstaller: CURL,
          },
          familiar: { ok: false, count: 0 },
        }),
      ),
    );
    expect(within(step('Model sign-in')).getByText('claude auth login')).toBeInTheDocument();
    expect(within(step('A familiar')).getByText(/do not have a familiar yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Chat' }));
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('re-checks on demand and opens the chat once everything is in place', async () => {
    const setup = setupReturning(report({ engine: { ok: false } }), report());
    await renderWith(setup);
    expect(screen.queryByText('The chat')).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    });
    expect(setup.calls).toBe(2);
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('reports a failed check and still lets a person continue', async () => {
    await renderWith(setupReturning(new Error('Local Coven is busy. Retry shortly.')));
    expect(screen.getByRole('alert')).toHaveTextContent('Local Coven is busy. Retry shortly.');
    // Nothing is listed, so nothing may introduce a list.
    expect(screen.queryByText(/Here is what it still needs/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Chat' }));
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('names the route a person is signed in with', async () => {
    const check = vi.fn().mockResolvedValue(
      report({
        familiar: { ok: false, count: 0 },
        signIn: {
          ok: true,
          engine: 'signed-out',
          claude: 'signed-out',
          chatgpt: 'signed-in',
          claudeInstaller: CURL,
        },
      }),
    );
    await renderWith({ check });
    expect(within(step('Model sign-in')).getByText('Signed in with ChatGPT.')).toBeInTheDocument();
  });

  it('installs Coven, then its engine, with live progress, and opens the chat', async () => {
    const missing = report({
      coven: { ok: false },
      engine: { ok: false },
      familiar: { ok: true, count: 1 },
    });
    const covenOnly = report({ engine: { ok: false } });
    const checks = [missing, covenOnly, report()];
    const steps: string[] = [];
    let finish: () => void = () => {};
    let emit: (event: import('../lib/setup').SetupRunEvent) => void = () => {};
    const setup: Setup = {
      check: vi.fn(async () => checks.shift() ?? report()),
      run: vi.fn((_id, step, onEvent) => {
        steps.push(step);
        emit = onEvent;
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      }),
      cancel: vi.fn(async () => {}),
    };
    await renderWith(setup);
    expect(
      within(step('Coven')).getByText(/Chat installs it, then its engine/),
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Install Coven' }));
    });
    await act(async () => {
      emit({ type: 'progress', stage: 'download', received: 6, total: 12 });
    });
    expect(screen.getByText('Downloading Coven… 50%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled();
    await act(async () => {
      emit({ type: 'progress', stage: 'install' });
    });
    expect(screen.getByText('Installing Coven…')).toBeInTheDocument();
    await act(async () => {
      finish();
    });
    // Coven is in; the engine starts on its own.
    expect(steps).toEqual(['install_coven', 'install_engine']);
    await act(async () => {
      emit({ type: 'line', text: 'Downloading coven-code 0.8.0' });
    });
    expect(
      within(step('Coven engine')).getByText('Downloading coven-code 0.8.0'),
    ).toBeInTheDocument();
    await act(async () => {
      finish();
    });
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('reports a failed install and offers to try again', async () => {
    const setup: Setup = {
      check: vi.fn(async () => report({ coven: { ok: false }, engine: { ok: false } })),
      run: vi.fn(async () => {
        throw new Error(
          'Coven could not be downloaded. Check your internet connection, then try again.',
        );
      }),
    };
    await renderWith(setup);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Install Coven' }));
    });
    expect(within(step('Coven')).getByRole('alert')).toHaveTextContent(
      'Coven could not be downloaded.',
    );
    expect(within(step('Coven')).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('stops a running install with Cancel', async () => {
    let reject: (error: Error) => void = () => {};
    const cancel = vi.fn(async () => {
      reject(new Error('You stopped this run.'));
    });
    const setup: Setup = {
      check: vi.fn(async () => report({ coven: { ok: false }, engine: { ok: false } })),
      run: vi.fn(
        () =>
          new Promise<void>((_, fail) => {
            reject = fail;
          }),
      ),
      cancel,
    };
    await renderWith(setup);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Install Coven' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    expect(cancel).toHaveBeenCalledWith(expect.stringMatching(/^setup-/));
    expect(within(step('Coven')).getByRole('alert')).toHaveTextContent(
      'Stopped. You can start it again.',
    );
  });

  it('signs in with Claude from the setup screen and shows the fallback link', async () => {
    const signedOut = report({
      signIn: {
        ok: false,
        engine: 'signed-out',
        claude: 'signed-out',
        chatgpt: 'signed-out',
        claudeInstaller: CURL,
      },
    });
    const checks = [signedOut, report()];
    let emit: (event: import('../lib/setup').SetupRunEvent) => void = () => {};
    let finish: () => void = () => {};
    const run = vi.fn((_id: string, _step: string, onEvent: typeof emit) => {
      emit = onEvent;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    await renderWith({ check: vi.fn(async () => checks.shift() ?? report()), run });
    expect(
      within(step('Model sign-in')).getByRole('button', { name: 'Sign in with ChatGPT' }),
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in with Claude' }));
    });
    expect(run).toHaveBeenCalledWith(expect.any(String), 'sign_in_claude', expect.any(Function));
    expect(screen.getByText(/Finish signing in with Claude in your browser/)).toBeInTheDocument();
    // Chat is waiting on the browser and can't measure it, so it draws no bar.
    expect(screen.queryByRole('progressbar')).toBeNull();
    await act(async () => {
      emit({ type: 'link', url: 'https://claude.ai/oauth/authorize?code=abc' });
    });
    expect(
      within(step('Model sign-in')).getByText('https://claude.ai/oauth/authorize?code=abc'),
    ).toBeInTheDocument();
    await act(async () => {
      finish();
    });
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it.each([
    ['Claude', 'sign_in_claude'],
    ['ChatGPT', 'sign_in_chatgpt'],
  ] as const)('identifies %s while waiting for browser sign-in', async (provider, route) => {
    const pending = deferred<void>();
    const run = vi.fn(() => pending.promise);
    await renderWith({
      ...setupReturning(
        report({ signIn: { ...report().signIn, ok: false, claude: 'signed-out' } }),
        report(),
      ),
      run,
    });
    const signIn = within(step('Model sign-in'));
    fireEvent.click(signIn.getByRole('button', { name: `Sign in with ${provider}` }));
    expect(run).toHaveBeenCalledWith(expect.any(String), route, expect.any(Function));
    expect(signIn.getByRole('status')).toHaveTextContent(
      `Finish signing in with ${provider} in your browser`,
    );
    await act(async () => pending.resolve());
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('keeps a fallback browser link distinct from the terminal command', async () => {
    const pending = deferred<void>();
    const url = 'https://example.org/sign-in';
    await renderWith({
      ...setupReturning(
        report({ signIn: { ...report().signIn, ok: false, claude: 'signed-out' } }),
        report(),
      ),
      run: (_id, _step, emit) => {
        emit({ type: 'link', url });
        return pending.promise;
      },
    });
    const signIn = within(step('Model sign-in'));
    fireEvent.click(signIn.getByRole('button', { name: 'Sign in with ChatGPT' }));
    fireEvent.click(signIn.getByRole('button', { name: 'Sign in in a terminal instead' }));
    expect(
      signIn.getByText(url).closest('p')?.parentElement?.querySelector('button'),
    ).toHaveAccessibleName('Copy sign-in link');
    expect(
      signIn.getByText('claude auth login').closest('p')?.parentElement?.querySelector('button'),
    ).toHaveAccessibleName('Copy command');
    await act(async () => pending.resolve());
    expect(screen.queryByText(url)).toBeNull();
  });

  it.each([
    ['Claude', 'sign_in_claude', 'You stopped this run.'],
    ['ChatGPT', 'sign_in_chatgpt', 'Sign-in was interrupted.'],
  ] as const)(
    'retries the named %s sign-in without switching routes',
    async (provider, route, message) => {
      const run = vi
        .fn()
        .mockRejectedValueOnce(new Error(message))
        .mockResolvedValueOnce(undefined);
      await renderWith({
        ...setupReturning(
          report({ signIn: { ...report().signIn, ok: false, claude: 'signed-out' } }),
          report(),
        ),
        run,
      });
      const signIn = within(step('Model sign-in'));
      await act(async () => {
        fireEvent.click(signIn.getByRole('button', { name: `Sign in with ${provider}` }));
      });
      expect(signIn.getByRole('alert')).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(signIn.getByRole('button', { name: `Try again with ${provider}` }));
      });
      expect(run.mock.calls.map(([, step]) => step)).toEqual([route, route]);
      expect(screen.getByText('The chat')).toBeInTheDocument();
    },
  );

  it('offers ChatGPT sign-in only once the engine is installed', async () => {
    const run = vi.fn(async () => {});
    await renderWith({
      check: vi.fn(async () =>
        report({
          engine: { ok: false },
          signIn: {
            ok: false,
            engine: 'missing',
            claude: 'missing',
            chatgpt: 'missing',
            claudeInstaller: CURL,
          },
        }),
      ),
      run,
    });
    expect(
      within(step('Model sign-in')).queryByRole('button', { name: 'Sign in with ChatGPT' }),
    ).not.toBeInTheDocument();
    expect(
      within(step('Model sign-in')).queryByRole('button', { name: 'Sign in with Claude' }),
    ).not.toBeInTheDocument();
    expect(within(step('Model sign-in')).queryByText(CURL)).not.toBeInTheDocument();
  });

  it('creates the first familiar by name and opens the chat', async () => {
    const noFamiliar = report({ familiar: { ok: false, count: 0 } });
    const checks = [noFamiliar, report()];
    const createFamiliar = vi.fn(async (name: string) => ({ id: 'astra', displayName: name }));
    await renderWith({ check: vi.fn(async () => checks.shift() ?? report()), createFamiliar });
    const familiar = step('A familiar');
    const button = within(familiar).getByRole('button', { name: 'Create familiar' });
    expect(button).toBeDisabled();
    fireEvent.change(within(familiar).getByRole('textbox', { name: 'Familiar name' }), {
      target: { value: 'Astra' },
    });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(createFamiliar).toHaveBeenCalledWith('Astra');
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('says why a familiar was not created and keeps the name', async () => {
    const createFamiliar = vi.fn(async () => {
      throw new Error('You already have a familiar with that name. Choose another name.');
    });
    await renderWith({
      check: vi.fn(async () => report({ familiar: { ok: false, count: 0 } })),
      createFamiliar,
    });
    const familiar = step('A familiar');
    const input = within(familiar).getByRole('textbox', { name: 'Familiar name' });
    fireEvent.change(input, { target: { value: 'Astra' } });
    await act(async () => {
      fireEvent.click(within(familiar).getByRole('button', { name: 'Create familiar' }));
    });
    expect(within(familiar).getByRole('alert')).toHaveTextContent('already have a familiar');
    expect(input).toHaveValue('Astra');
  });

  it('recognizes Antigravity sign-in and guides signed-out users without consumer-only links', async () => {
    await renderWith(
      setupReturning(
        report({
          familiar: { ok: false, count: 0 },
          signIn: {
            ok: true,
            engine: 'signed-out',
            claude: 'missing',
            chatgpt: 'signed-out',
            antigravity: 'signed-in',
            claudeInstaller: CURL,
          },
        }),
      ),
    );
    expect(
      within(step('Model sign-in')).getByText('Signed in with Antigravity.'),
    ).toBeInTheDocument();

    await renderWith(
      setupReturning(
        report({
          signIn: {
            ok: false,
            engine: 'signed-out',
            claude: 'signed-out',
            chatgpt: 'signed-out',
            antigravity: 'signed-out',
            claudeInstaller: CURL,
          },
        }),
      ),
    );
    const signedOutStep = screen.getAllByRole('region', { name: 'Model sign-in' }).at(-1);
    if (!signedOutStep) throw new Error('Expected signed-out Model sign-in region');
    expect(within(signedOutStep).getByText('agy login')).toBeInTheDocument();
    expect(signedOutStep).toHaveTextContent(/Gemini 4 Neon, Gemini 4 Carbon, and Orchestrator/);
    expect(signedOutStep.textContent).not.toContain('one.google.com');
  });

  it('does not start an unused engine install when the Coven check finds an override', async () => {
    const run = vi.fn(async () => {});
    await renderWith({
      ...setupReturning(
        report({ coven: { ok: false }, engine: { ok: false } }),
        report({ engine: { ok: false, installed: true, override: true } }),
      ),
      run,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Install Coven' }));
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(step('Coven engine')).toHaveTextContent('COVEN_ENGINE_BIN');
    expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled();
  });

  it('keeps Chat open when a manual check returns after Continue to Chat', async () => {
    const missing = report({ familiar: { ok: false, count: 0 } });
    const pending = deferred<SetupReport>();
    const check = vi.fn().mockResolvedValueOnce(missing).mockReturnValueOnce(pending.promise);
    await renderWith({ check });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Chat' }));
    const chat = screen.getByText('The chat');
    await act(async () => pending.resolve(missing));
    expect(chat).toBeInTheDocument();
  });

  it('does not launch an install or create a familiar from a report being refreshed', async () => {
    const missing = report({ engine: { ok: false }, familiar: { ok: false, count: 0 } });
    const pending = deferred<SetupReport>();
    const run = vi.fn();
    const createFamiliar = vi.fn();
    await renderWith({
      check: vi.fn().mockResolvedValueOnce(missing).mockReturnValueOnce(pending.promise),
      run,
      createFamiliar,
    });
    const input = screen.getByRole('textbox', { name: 'Familiar name' });
    fireEvent.change(input, { target: { value: 'Astra' } });
    const install = screen.getByRole('button', { name: 'Install the engine' });
    const create = screen.getByRole('button', { name: 'Create familiar' });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(install).toBeDisabled();
    expect(create).toBeDisabled();
    fireEvent.submit(create.closest('form') as HTMLFormElement);
    expect(createFamiliar).not.toHaveBeenCalled();
    await act(async () => pending.resolve(missing));
    expect(install).toBeEnabled();
    expect(create).toBeEnabled();
    expect(input).toHaveValue('Astra');
  });

  it('keeps creation exclusive until the new familiar has been checked', async () => {
    const missing = report({
      familiar: { ok: false, count: 0 },
      signIn: { ...report().signIn, ok: false, claude: 'signed-out' },
    });
    const created = deferred<{ id: string; displayName: string }>();
    const checked = deferred<SetupReport>();
    const createFamiliar = vi.fn(() => created.promise);
    await renderWith({
      check: vi.fn().mockResolvedValueOnce(missing).mockReturnValueOnce(checked.promise),
      run: vi.fn(),
      createFamiliar,
    });
    const input = screen.getByRole('textbox', { name: 'Familiar name' });
    fireEvent.change(input, { target: { value: 'Astra' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create familiar' }));
    expect(input).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Sign in with Claude' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Continue to Chat' })).toBeNull();
    await act(async () => created.resolve({ id: 'astra', displayName: 'Astra' }));
    expect(screen.getByRole('button', { name: 'Creating…' })).toBeDisabled();
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(createFamiliar).toHaveBeenCalledTimes(1);
    await act(async () => checked.resolve(report()));
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('lets a failed cancellation be retried without starting another install', async () => {
    const install = deferred<void>();
    const run = vi.fn(() => install.promise);
    const cancel = vi
      .fn()
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValue(undefined);
    await renderWith({
      ...setupReturning(report({ engine: { ok: false } }), report()),
      run,
      cancel,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Install the engine' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Try Cancel again');
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alert')).toBeNull();
    const stopping = screen.getByRole('button', { name: 'Stopping…' });
    expect(stopping).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(stopping);
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(cancel.mock.calls[1]).toEqual(cancel.mock.calls[0]);
    expect(run).toHaveBeenCalledTimes(1);
    await act(async () => install.resolve());
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });

  it('does not start the engine if Coven finishes as the user cancels', async () => {
    const install = deferred<void>();
    const run = vi.fn(() => install.promise);
    await renderWith({
      ...setupReturning(
        report({ coven: { ok: false }, engine: { ok: false } }),
        report({ engine: { ok: false } }),
      ),
      run,
      cancel: vi.fn(async () => {}),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Install Coven' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => install.resolve());
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Install the engine' })).toBeEnabled();
  });

  it('describes the submitted name error only until the name is edited', async () => {
    const reason = 'You already have a familiar with that name. Choose another name.';
    const createFamiliar = vi
      .fn()
      .mockRejectedValueOnce(new Error(reason))
      .mockResolvedValue({ id: 'ivy', displayName: 'Ivy' });
    await renderWith({
      ...setupReturning(report({ familiar: { ok: false, count: 0 } }), report()),
      createFamiliar,
    });
    const input = screen.getByRole('textbox', { name: 'Familiar name' });
    fireEvent.change(input, { target: { value: 'Astra' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create familiar' }));
    });
    expect(input).toHaveAccessibleDescription(reason);
    expect(input).not.toHaveAttribute('readonly');
    fireEvent.change(input, { target: { value: 'Ivy' } });
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create familiar' }));
    });
    expect(createFamiliar).toHaveBeenLastCalledWith('Ivy');
    expect(screen.getByText('The chat')).toBeInTheDocument();
  });
});
