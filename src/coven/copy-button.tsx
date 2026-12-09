import { useEffect, useState } from 'react';
import { cx } from '../design/familiars-ui';
import { Icon } from '../design/minimal-icons';
import { copyText } from './copy-text';
import './copy-button.css';

type CopyState = 'idle' | 'copied' | 'failed';
/** How long the outcome stays on the button before the icon reverts. */
const SETTLE_MS = 2000;

/**
 * An icon-only copy control that reports what actually happened: "Copied"
 * only after the clipboard accepted the text, "Copy failed" when it did not.
 * The accessible name stays fixed so the control is findable by its purpose;
 * the outcome is announced through a visually hidden live region and shown as
 * the icon and tooltip.
 */
export function CopyButton({
  text,
  label,
  className,
}: {
  text: string;
  label: string;
  className?: string;
}) {
  const [state, setState] = useState<CopyState>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const outcome = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : '';
  return (
    <button
      type="button"
      className={cx('coven-copy', className)}
      data-state={state}
      aria-label={label}
      title={outcome || label}
      onClick={() => {
        void copyText(text).then((ok) => setState(ok ? 'copied' : 'failed'));
      }}
    >
      <Icon
        name={state === 'copied' ? 'check' : state === 'failed' ? 'warning-circle-fill' : 'copy'}
        size={14}
      />
      <span className="coven-sr-only" aria-live="polite">
        {outcome}
      </span>
    </button>
  );
}
