import { type ComponentType, useEffect, useState } from 'react';
import { FamButton } from '../design/familiars-ui';
import { InspectorNotice } from '../design/inspector';

/**
 * A panel whose code loads after the chat has started. React holds a `lazy`
 * panel's empty fallback on screen for 300 ms even when the code is already
 * there; this draws the panel at once when it is, and as soon as it arrives when not.
 */
export function latePanel<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | undefined;
  let pending: Promise<ComponentType<Props>> | undefined;
  const preload = async () => {
    if (loaded) return loaded;
    if (pending) return pending;
    pending = load();
    try {
      loaded = await pending;
      return loaded;
    } finally {
      pending = undefined;
    }
  };
  function LatePanel(props: Props) {
    const [Panel, setPanel] = useState(() => loaded);
    const [slow, setSlow] = useState(false);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (Panel || failed) return;
      let open = true;
      const timer = window.setTimeout(() => setSlow(true), 300);
      preload().then(
        (panel) => open && setPanel(() => panel),
        () => open && setFailed(true),
      );
      return () => {
        open = false;
        window.clearTimeout(timer);
      };
    }, [Panel, failed]);
    if (failed) {
      return (
        <InspectorNotice
          alert
          tone="danger"
          title="This panel couldn’t load"
          action={
            <FamButton
              size="sm"
              onClick={() => {
                setSlow(false);
                setFailed(false);
              }}
            >
              Try again
            </FamButton>
          }
        >
          You can keep writing in this chat. If trying again doesn’t help, save your work before
          restarting Chat.
        </InspectorNotice>
      );
    }
    if (Panel) return <Panel {...props} />;
    return slow ? <output className="coven-panel-note">Loading panel…</output> : null;
  }
  return Object.assign(LatePanel, { preload });
}
