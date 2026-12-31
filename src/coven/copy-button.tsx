import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cx, FamIconButton } from '../design/familiars-ui';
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
  const attempt = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Changing the source invalidates the previous operation without remounting the focused button.
  useLayoutEffect(() => {
    setState('idle');
    return () => {
      attempt.current += 1;
    };
  }, [text, label]);
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const outcome = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : '';
  return (
    <FamIconButton
      size="xs"
      icon={state === 'copied' ? 'check' : state === 'failed' ? 'warning-circle-fill' : 'copy'}
      label={label}
      title={outcome || label}
      className={cx('coven-copy', className)}
      data-state={state}
      onClick={() => {
        const id = ++attempt.current;
        const current = () => id === attempt.current;
        void copyText(text, current).then((ok) => {
          if (current()) setState(ok ? 'copied' : 'failed');
        });
      }}
    >
      <span className="coven-sr-only" aria-live="polite">
        {outcome}
      </span>
    </FamIconButton>
  );
}
