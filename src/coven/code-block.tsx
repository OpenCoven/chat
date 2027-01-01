import { memo, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { FamButton } from '../design/familiars-ui';
import { CopyButton } from './copy-button';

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
  useEffect(() => {
    const pane = viewport.current;
    if (!pane || typeof ResizeObserver === 'undefined') return;
    // The pane can resize without new text. The widest line can also grow
    // during a stream without changing the pane's size.
    const observer = new ResizeObserver(() => setOverflowing(pane.scrollWidth > pane.clientWidth));
    observer.observe(pane);
    if (pane.firstElementChild) observer.observe(pane.firstElementChild);
    return () => observer.disconnect();
  }, []);
  const scrollable = overflowing && !wrap;
  return (
    <div className="coven-code" data-language={language} data-wrap={wrap}>
      <div className="coven-code-bar">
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
        aria-label={scrollable ? (language ? `${language} code` : 'Code block') : undefined}
        tabIndex={scrollable ? 0 : undefined}
      >
        <pre id={id}>{children}</pre>
      </section>
    </div>
  );
});
