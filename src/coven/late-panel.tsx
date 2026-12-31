import { type ComponentType, useEffect, useState } from 'react';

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
    const [failure, setFailure] = useState<{ error: unknown }>();
    useEffect(() => {
      if (Panel) return;
      let open = true;
      preload().then(
        (panel) => open && setPanel(() => panel),
        (error: unknown) => open && setFailure({ error }),
      );
      return () => {
        open = false;
      };
    }, [Panel]);
    if (failure) throw failure.error;
    return Panel ? <Panel {...props} /> : null;
  }
  return Object.assign(LatePanel, { preload });
}
