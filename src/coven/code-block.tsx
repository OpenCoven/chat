import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { FamButton } from '../design/familiars-ui';
import { CopyButton } from './copy-button';

// WebKit can focus the pane without scrolling it on a horizontal arrow.
// Leave editing, selection and assistive shortcuts to the browser.
function panCode(event: KeyboardEvent<HTMLElement>) {
  const pane = event.currentTarget;
  if (
    (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') ||
    event.target !== pane ||
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    pane.ownerDocument.getSelection()?.isCollapsed === false ||
    pane.scrollWidth <= pane.clientWidth
  )
    return;
  event.preventDefault();
  pane.scrollLeft += event.key === 'ArrowRight' ? 40 : -40;
}

export const CodeBlock = memo(function CodeBlock({
  language,
  text,
  children,
}: {
  language: string | undefined;
  text: string;
  children: ReactNode;
}) {
  const id = useId();
  const languageId = useId();
  const [wrap, setWrap] = useState(false);
  const viewport = useRef<HTMLElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  // A quick Tab from Copy can beat the first ResizeObserver delivery.
  // Check just this block as the reader reaches the toolbar.
  const measure = useCallback(() => {
    const pane = viewport.current;
    if (pane) setOverflowing(pane.scrollWidth > pane.clientWidth);
  }, []);
  useEffect(() => {
    const pane = viewport.current;
    if (!pane || typeof ResizeObserver === 'undefined') return;
    // The pane can resize without new text. The widest line can also grow
    // during a stream without changing the pane's size.
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    if (pane.firstElementChild) observer.observe(pane.firstElementChild);
    return () => observer.disconnect();
  }, [measure]);
  const scrollable = overflowing && !wrap;
  return (
    <div className="coven-code" data-language={language} data-wrap={wrap}>
      <div className="coven-code-bar" onFocusCapture={measure}>
        <span id={languageId} className="coven-code-lang" title={language}>
          {language ?? 'code'}
        </span>
        <FamButton
          variant="ghost"
          size="sm"
          className="coven-code-wrap"
          aria-controls={id}
          aria-describedby={languageId}
          aria-pressed={wrap}
          onClick={() => setWrap((value) => !value)}
        >
          Wrap lines
        </FamButton>
        <CopyButton text={text} label={language ? `Copy ${language} code` : 'Copy code'} />
      </div>
      <section
        className="coven-code-viewport"
        ref={viewport}
        onKeyDown={scrollable ? panCode : undefined}
        aria-label={scrollable ? (language ? `${language} code` : 'Code block') : undefined}
        tabIndex={scrollable ? 0 : undefined}
      >
        <pre id={id}>{children}</pre>
      </section>
    </div>
  );
});
