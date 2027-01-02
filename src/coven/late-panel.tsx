import { type ComponentType, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FamButton } from '../design/familiars-ui';
import { InspectorNotice } from '../design/inspector';

// One initial import (possibly in the background) and at most three new
// module identities per panel for the lifetime of this window.
const ATTEMPTS = 4;

export function latePanel<Props extends object>(
  load: (attempt: number) => Promise<ComponentType<Props>>,
) {
  let loaded: ComponentType<Props> | undefined;
  let pending: Promise<ComponentType<Props>> | undefined;
  let failures = 0;
  const request = async () => {
    if (loaded) return loaded;
    if (pending) return pending;
    if (failures >= ATTEMPTS) throw new Error('Panel attempts exhausted');
    try {
      // A truncated or stale asset can still be valid JavaScript. Validate
      // the named function before any subscriber hands it to React.
      pending = load(failures).then((panel) => {
        if (typeof panel !== 'function') throw new Error('Missing panel export');
        return panel;
      });
      loaded = await pending;
      return loaded;
    } catch (error) {
      failures++;
      throw error;
    } finally {
      pending = undefined;
    }
  };

  function LatePanel(props: Props & { panelOpen?: boolean }) {
    const [Panel, setPanel] = useState(() => (props.panelOpen === false ? undefined : loaded));
    // Closing the inspector leaves its subtree inert. Preserve an established
    // panel's state, but withdraw a pending mount and its announcements.
    if (Panel) return <Panel {...props} />;
    if (props.panelOpen === false) return null;
    return <Loading onReady={setPanel} />;
  }

  function Loading({ onReady }: { onReady: (update: () => ComponentType<Props>) => void }) {
    const [failed, setFailed] = useState(failures >= ATTEMPTS);
    const [slow, setSlow] = useState(false);
    const retry = useRef<HTMLButtonElement>(null);
    const region = useRef<HTMLElement | null>(null);
    useEffect(() => {
      if (failed) return;
      let open = true;
      const timer = window.setTimeout(() => setSlow(true), 300);
      request().then(
        (panel) => open && onReady(() => panel),
        () => open && setFailed(true),
      );
      return () => {
        open = false;
        window.clearTimeout(timer);
      };
    }, [failed, onReady]);

    useLayoutEffect(() => {
      if (failed && region.current === document.activeElement) retry.current?.focus();
    }, [failed]);

    if (!failed) return slow ? <output className="coven-panel-note">Loading panel…</output> : null;
    const exhausted = failures >= ATTEMPTS;
    return (
      <div className="fr-stack">
        <InspectorNotice
          alert
          tone="danger"
          title="This panel couldn’t load"
          action={
            exhausted ? undefined : (
              <FamButton
                size="sm"
                ref={retry}
                onClick={(event) => {
                  // Keep keyboard focus in the named panel while the button is gone.
                  if (document.activeElement === event.currentTarget) {
                    region.current =
                      event.currentTarget.closest<HTMLElement>('.fr-inspector-panel');
                    region.current?.focus();
                  }
                  setSlow(false);
                  setFailed(false);
                }}
              >
                Try again
              </FamButton>
            )
          }
        >
          {exhausted
            ? 'You can keep chatting. Copy unsent drafts and let replies finish before reopening Chat. Select your files again after reopening. If this continues, check for an update.'
            : 'You can keep writing here. Trying again won’t send your draft or interrupt a reply.'}
        </InspectorNotice>
      </div>
    );
  }
  // A late background timer must never spend a retry behind an error notice.
  return Object.assign(LatePanel, {
    preload: () => (failures && !pending ? Promise.resolve(loaded) : request()),
  });
}
