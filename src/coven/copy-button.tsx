import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cx, FamIconButton } from '../design/familiars-ui';
import { copyText } from './copy-text';
import './copy-button.css';

type Feedback = { state: 'copied' | 'failed' };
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
  const [feedback, setFeedback] = useState<Feedback>();
  const state = feedback?.state ?? 'idle';
  const attempt = useRef(0);
  const source = useRef({ text, label });
  // Changing the source ends the previous operation without remounting the
  // focused button. A reply still being written only adds to its text, so what
  // was copied from it still gets its outcome.
  useLayoutEffect(() => {
    const previous = source.current;
    source.current = { text, label };
    if (previous.label === label && text.startsWith(previous.text)) return;
    attempt.current += 1;
    setFeedback(undefined);
  }, [text, label]);
  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(undefined), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [feedback]);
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
        setFeedback(undefined);
        const current = () => id === attempt.current;
        void copyText(text, current).then((ok) => {
          if (current()) setFeedback({ state: ok ? 'copied' : 'failed' });
        });
      }}
    >
      <span className="coven-sr-only" aria-live="polite">
        {outcome}
      </span>
    </FamIconButton>
  );
}
