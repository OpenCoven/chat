import { memo, type ReactNode, useId, useState } from 'react';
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
      <pre id={id}>{children}</pre>
    </div>
  );
});
