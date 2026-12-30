import type { CovenSetupStep } from '../lib/coven-runtime';
import { CopyButton } from './copy-button';
import './setup-step.css';

/**
 * What gets Coven past the step it reported: usually one command. Chat
 * never runs it: installing software is the user's call, made in their own
 * terminal, and **Check again** below picks up the result.
 */
const STEPS: Readonly<Record<CovenSetupStep, { title: string; text: string; command?: string }>> = {
  'install-cli': {
    title: 'Install the Coven CLI',
    text: 'Run this in a terminal, then choose Check again. It needs Node.js.',
    command: 'npm install -g @opencoven/cli',
  },
  'install-engine': {
    title: 'Install the Coven engine',
    text: 'Coven is installed, but its engine is not. Run this in a terminal, then choose Check again.',
    command: 'coven engine install',
  },
  'check-again': {
    title: "Coven didn't answer in time",
    text: 'This computer may be busy. Wait a moment, then choose Check again.',
  },
};

export function SetupStep({ step }: { step: CovenSetupStep }) {
  const { title, text, command } = STEPS[step];
  return (
    <section className="fr-card coven-setup-step" aria-label={title}>
      <p className="coven-setup-step-title">{title}</p>
      <p>{text}</p>
      {command ? (
        <div className="coven-setup-step-command">
          <code>{command}</code>
          <CopyButton text={command} label="Copy command" />
        </div>
      ) : null}
    </section>
  );
}
