import { type KeyboardEvent, type PointerEvent, useId, useLayoutEffect, useRef } from 'react';
import {
  INSPECTOR_MAX_WIDTH,
  INSPECTOR_MIN_WIDTH,
  keyboardInspectorWidth,
  preferredInspectorWidth,
  settleInspectorWidth,
} from './inspector-width';

type Drag = Readonly<{
  pointerId: number;
  startX: number;
  startWidth: number;
  width: number;
  direction: 'ltr' | 'rtl';
}>;

const KEYS = 'Arrow keys resize it, Home and End reach the limits.';

/**
 * True where the screen reader speaks a focused separator's value text:
 * VoiceOver on macOS and NVDA on Windows. Orca on Linux speaks only its role,
 * name and description (#545), so there, and on any platform not named here,
 * the description carries the width.
 */
function readerSpeaksSeparatorValue(): boolean {
  const nav = typeof navigator === 'undefined' ? undefined : navigator;
  // Only the platform string: a user agent can say "darwin", which holds "win".
  return /^(Mac|Win)/.test(nav?.platform ?? '');
}

/**
 * The inspector's draggable inner edge, beside the conversation: a focusable separator that reports the
 * rail's current width. Dragging holds pointer capture, so the edge follows
 * the pointer wherever it goes and lets go on release, cancel or lost capture.
 * Arrow keys move the edge a step, Home and End to the ends of the room.
 */
export function InspectorResizer({
  width,
  room,
  direction,
  onPreview,
  onCommit,
}: Readonly<{
  /** The width the inspector has now. */
  width: number;
  /** How wide it may be in this window. */
  room: number;
  direction: 'ltr' | 'rtl' | (() => 'ltr' | 'rtl');
  /** A width to show while a drag is under way, or null when it ends. */
  onPreview: (width: number | null) => void;
  /** A width to keep as the preference. */
  onCommit: (width: number) => void;
}>) {
  const drag = useRef<Drag | null>(null);
  // If the grid becomes a drawer during capture, there is no handle
  // left to receive pointerup. Discard the preview in the surviving shell.
  useLayoutEffect(
    () => () => {
      if (!drag.current) return;
      drag.current = null;
      onPreview(null);
    },
    [onPreview],
  );
  const describedBy = useId();
  const speaksValue = readerSpeaksSeparatorValue();
  const widest = settleInspectorWidth(INSPECTOR_MAX_WIDTH, room);

  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    const node = event.currentTarget;
    if (
      typeof node.releasePointerCapture === 'function' &&
      node.hasPointerCapture?.(event.pointerId)
    )
      node.releasePointerCapture(event.pointerId);
    onPreview(null);
    if (current.width !== current.startWidth) onCommit(current.width);
  };

  const resolveDirection = () => (typeof direction === 'function' ? direction() : direction);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // A dialog takes its own keys; the rail behind it stays put.
    if (document.querySelector('dialog[open]')) return;
    const next = keyboardInspectorWidth(event.key, width, room, resolveDirection());
    if (next === null) return;
    event.preventDefault();
    if (next !== width) onCommit(next);
  };

  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable separator with a value is the ARIA widget for a draggable edge; <hr> is a rule. */}
      <div
        role="separator"
        tabIndex={0}
        className="coven-inspector-resizer"
        aria-label="Resize inspector"
        aria-orientation="vertical"
        aria-controls="coven-familiar-inspector"
        aria-valuenow={width}
        aria-valuemin={INSPECTOR_MIN_WIDTH}
        aria-valuemax={widest}
        // Without it VoiceOver names the focused handle but not its width, and
        // on a change speaks a percentage of the range; Settings shows pixels.
        aria-valuetext={`${width} pixels`}
        // Orca speaks a focused splitter's role and name, but neither its value
        // nor its value text; it does speak a description, so on Linux the width
        // is there too. VoiceOver and NVDA speak the value text and the
        // description, so on macOS and Windows it is not: they say it once (#579).
        aria-describedby={describedBy}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          event.preventDefault();
          const node = event.currentTarget;
          if (typeof node.setPointerCapture === 'function') node.setPointerCapture(event.pointerId);
          drag.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startWidth: width,
            width,
            direction: resolveDirection(),
          };
          onPreview(width);
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current || current.pointerId !== event.pointerId) return;
          const travel = (current.startX - event.clientX) * (current.direction === 'rtl' ? -1 : 1);
          const next = preferredInspectorWidth(current.startWidth + travel);
          drag.current = { ...current, width: next };
          onPreview(next);
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={(event) => {
          // Capture can go without an up or cancel (a modal took the window,
          // say): whatever pointer held it, the drag ends where it was.
          const current = drag.current;
          if (!current || (event.pointerId != null && event.pointerId !== current.pointerId))
            return;
          drag.current = null;
          onPreview(null);
          if (current.width !== current.startWidth) onCommit(current.width);
        }}
      />
      {/* WebKitGTK needs a rendered target to expose the relation when Orca first focuses the edge. */}
      <span
        id={describedBy}
        hidden={speaksValue}
        className={speaksValue ? undefined : 'coven-sr-only'}
      >
        {speaksValue ? KEYS : `${width} pixels wide. ${KEYS}`}
      </span>
    </>
  );
}
