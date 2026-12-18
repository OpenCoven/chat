import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { FamButton, Segmented } from '../design/familiars-ui';
import type RFB from '../vendor/novnc/core/rfb.js';

type DisplayProps = {
  target: HTMLDivElement;
  client: RefObject<RFB | null>;
  name: string;
  viewOnly: boolean;
  setViewOnly: (value: boolean) => void;
  disconnect: () => void;
  visible: boolean;
};

export function ScreenDisplay({
  target,
  client,
  name,
  viewOnly,
  setViewOnly,
  disconnect,
  visible,
}: DisplayProps) {
  const [fit, setFit] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLInputElement>(null);
  const expand = useRef<HTMLButtonElement>(null);

  // Keep noVNC's own canvas, resize observer and pointer coordinates intact.
  // A modal dialog can escape the inspector's clipping and traps focus natively.
  useLayoutEffect(() => {
    if (expanded) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
    frame.current?.append(target);
    return () => target.remove();
  }, [target, expanded]);

  useLayoutEffect(() => {
    if (!visible) setExpanded(false);
  }, [visible]);

  useLayoutEffect(() => {
    const rfb = client.current;
    if (!rfb) return;
    rfb.viewOnly = viewOnly;
    // Some servers send a transparent cursor until the first mouse move.
    rfb.showDotCursor = !viewOnly;
    const canvas = target.querySelector('canvas');
    if (canvas) {
      canvas.setAttribute(
        'aria-label',
        viewOnly ? 'Remote desktop, view only' : 'Remote desktop, Escape returns to controls',
      );
      // A remote Tab stays remote. Give keyboard users a reliable local exit
      // before noVNC consumes the keystroke on its canvas.
      canvas.tabIndex = viewOnly ? -1 : 0;
    }
  }, [client, target, viewOnly]);

  useLayoutEffect(() => {
    if (client.current) client.current.scaleViewport = fit;
  }, [client, fit]);

  const content = (
    <>
      <div className="coven-screen-bar coven-screen-tools">
        {expanded ? <strong>{name}</strong> : null}
        <label className="coven-screen-toggle">
          <input
            ref={toggle}
            type="checkbox"
            checked={viewOnly}
            onChange={(event) => {
              const next = event.target.checked;
              setViewOnly(next);
              if (!next) client.current?.focus?.({ preventScroll: true });
            }}
          />
          View only
        </label>
        <FamButton size="sm" onClick={disconnect}>
          Disconnect
        </FamButton>
        <Segmented
          label="Screen size"
          options={['Fit', 'Actual size'] as const}
          value={fit ? 'Fit' : 'Actual size'}
          getLabel={(label) => label}
          onChange={(label) => setFit(label === 'Fit')}
        />
        {expanded ? (
          <FamButton size="sm" onClick={() => setExpanded(false)}>
            Exit expanded view
          </FamButton>
        ) : (
          <button
            ref={expand}
            type="button"
            className="fr-btn fr-btn--secondary fr-btn--sm"
            onClick={() => setExpanded(true)}
          >
            Expand
          </button>
        )}
        {!viewOnly ? (
          <>
            <FamButton size="sm" onClick={() => client.current?.sendKey(0xff1b, 'Escape')}>
              Send Escape
            </FamButton>
            <span className="coven-screen-hint">
              <strong>Control on.</strong> Escape returns to controls.
            </span>
          </>
        ) : null}
      </div>
      <div
        ref={frame}
        className="coven-screen-surface"
        data-testid="screen-surface"
        data-view-only={viewOnly}
        onKeyDownCapture={(event) => {
          // noVNC releases its keyboard listener in view-only mode. Keep
          // typing on a focused desktop out of Chat's type-to-compose path.
          if (viewOnly || event.key === 'Escape') event.stopPropagation();
          if (event.key === 'Escape') {
            event.preventDefault();
            toggle.current?.focus();
          }
        }}
      />
    </>
  );

  return (
    <>
      {!expanded ? content : null}
      <dialog
        className="coven-screen-expanded"
        aria-label="Expanded screen"
        ref={dialog}
        onClose={() => {
          setExpanded(false);
          requestAnimationFrame(() => expand.current?.focus());
        }}
      >
        {expanded ? content : null}
      </dialog>
    </>
  );
}
