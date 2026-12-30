import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { FamButton, Segmented } from '../design/familiars-ui';
import type RFB from '../vendor/novnc/core/rfb.js';
import { releaseCapture } from '../vendor/novnc/core/util/events.js';

// The pinned noVNC client releases its tracked keys only on window blur or
// after setting viewOnly (when sendKey already ignores the releases). Use
// that same per-client routine while it can still send, without dispatching
// a synthetic window event or keeping a second copy of keyboard input.
function releaseKeys(rfb: RFB) {
  if (rfb.viewOnly || !('_keyboard' in rfb)) return;
  const keyboard = rfb._keyboard as { _allKeysUp(): void };
  keyboard._allKeysUp();
}

type DisplayProps = {
  layout: RefObject<{ expanded: boolean; fit: boolean }>;
  releaseInput: RefObject<() => void>;
  cloud: boolean;
  canControl: boolean;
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
  layout,
  releaseInput,
  cloud,
  canControl,
  client,
  name,
  viewOnly,
  setViewOnly,
  disconnect,
  visible,
}: DisplayProps) {
  const [fit, setFit] = useState(layout.current.fit);
  const [expanded, setExpanded] = useState(layout.current.expanded);
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const permission = useRef<HTMLButtonElement>(null);
  const toggle = useRef<HTMLInputElement>(null);
  const expand = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    layout.current = { expanded, fit };
  }, [expanded, fit, layout]);
  useLayoutEffect(() => {
    const canvas = target.querySelector('canvas');
    const rfb = client.current;
    if (!canvas || !rfb) return;
    // noVNC remembers a pressed button across mouse moves. End any drag
    // at its last location through its own coordinate conversion, before
    // changing modes. The event stays on this canvas.
    let held: MouseEventInit | undefined;
    const releasePointer = () => {
      if (held) canvas.dispatchEvent(new MouseEvent('mouseup', held));
      // noVNC's overlay normally receives the physical release. A canvas
      // event alone would leave it covering the rest of the application.
      if ('captureElement' in document && document.captureElement === canvas) releaseCapture();
    };
    function track(event: MouseEvent) {
      if (event.type === 'mousemove') {
        if (!held) return;
        if (!event.buttons) {
          releasePointer();
          return;
        }
      }
      held = event.buttons ? { clientX: event.clientX, clientY: event.clientY } : undefined;
    }
    const release = () => {
      releasePointer();
      releaseKeys(rfb);
    };
    releaseInput.current = release;
    const events = ['mousedown', 'mousemove', 'mouseup'] as const;
    for (const type of events) canvas.addEventListener(type, track, true);
    canvas.addEventListener('blur', release);
    window.addEventListener('blur', release);
    return () => {
      release();
      releaseInput.current = () => {};
      for (const type of events) canvas.removeEventListener(type, track, true);
      canvas.removeEventListener('blur', release);
      window.removeEventListener('blur', release);
    };
  }, [client, target, releaseInput]);

  // Keep noVNC's own canvas, resize observer and pointer coordinates intact.
  // A modal dialog can escape the inspector's clipping and traps focus natively.
  useLayoutEffect(() => {
    if (expanded) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
    frame.current?.append(target);
    return () => {
      releaseInput.current();
      target.remove();
    };
  }, [target, expanded, releaseInput]);

  useLayoutEffect(() => {
    if (!visible) {
      releaseInput.current();
      setExpanded(false);
    }
  }, [visible, releaseInput]);

  useLayoutEffect(() => {
    const rfb = client.current;
    if (!rfb) return;
    releaseInput.current();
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
  }, [client, target, viewOnly, releaseInput]);
  const previousMode = useRef(true);
  useLayoutEffect(() => {
    if (cloud && visible && previousMode.current && !viewOnly)
      client.current?.focus?.({ preventScroll: true });
    previousMode.current = viewOnly;
  }, [client, cloud, viewOnly, visible]);

  useLayoutEffect(() => {
    // Moving the canvas can leave noVNC waiting for a deferred resize
    // callback. Recompute in the attached surface before the next paint.
    const rfb = client.current;
    if (!visible || !rfb || (expanded && !dialog.current?.open)) return;
    rfb.scaleViewport = fit;
    if (!fit) return;
    // WebKit can defer noVNC's animation frame after a drawer change.
    // Check the rendered canvas, even when the inspector returned to
    // its previous size between checks. Only noVNC should rescale it.
    const surface = frame.current;
    const canvas = target.querySelector('canvas');
    if (!surface || !canvas) return;
    const checkSize = () => {
      if (client.current !== rfb || !canvas.width || !canvas.height) return;
      const scale = Math.min(
        surface.clientWidth / canvas.width,
        surface.clientHeight / canvas.height,
      );
      if (
        scale > 0 &&
        (Math.abs(canvas.clientWidth - canvas.width * scale) > 1 ||
          Math.abs(canvas.clientHeight - canvas.height * scale) > 1)
      )
        rfb.scaleViewport = true;
    };
    const timer = window.setInterval(checkSize, 1000);
    document.addEventListener('visibilitychange', checkSize);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', checkSize);
    };
  }, [client, expanded, fit, target, visible]);

  const content = (
    <>
      <div className="coven-screen-bar coven-screen-tools">
        {expanded ? <strong>{name}</strong> : null}
        {cloud && viewOnly && !canControl ? (
          <span className="coven-screen-hint">View only · Control unavailable</span>
        ) : cloud ? (
          <button
            type="button"
            className="fr-btn fr-btn--secondary fr-btn--sm"
            ref={permission}
            data-screen-permission={viewOnly ? 'view' : 'control'}
            onClick={() => setViewOnly(!viewOnly)}
          >
            {viewOnly ? 'Request control' : 'Return to view only'}
          </button>
        ) : (
          <label className="coven-screen-toggle">
            <input
              ref={toggle}
              type="checkbox"
              checked={viewOnly}
              onChange={(event) => {
                const next = event.target.checked;
                setViewOnly(next);
                if (!cloud && !next) client.current?.focus?.({ preventScroll: true });
              }}
            />
            View only
          </label>
        )}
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
            <span className="coven-screen-hint" aria-live="polite">
              <strong>Control on.</strong> Press Escape to return to the controls.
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
            releaseInput.current();
            (
              (cloud ? permission : toggle).current ??
              frame.current?.previousElementSibling?.querySelector<HTMLButtonElement>(
                'button:enabled',
              )
            )?.focus();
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
