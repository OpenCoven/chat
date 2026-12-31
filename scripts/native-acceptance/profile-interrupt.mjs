// Keep ownership with the observer until its normal finally blocks have reaped
// the app and closed the helper. Never target a process by executable name.
export function watchProfile(child, signals = process) {
  const controller = new AbortController();
  let timer;
  function interrupt() {
    if (controller.signal.aborted) return;
    controller.abort(new Error('Profile interrupted'));
    const app = child();
    if (!app || app.exitCode !== null || app.signalCode) return;
    app.kill();
    timer = setTimeout(() => app.kill('SIGKILL'), 5000);
    timer.unref();
  }
  signals.on('SIGINT', interrupt);
  signals.on('SIGTERM', interrupt);
  return {
    signal: controller.signal,
    close() {
      clearTimeout(timer);
      signals.off('SIGINT', interrupt);
      signals.off('SIGTERM', interrupt);
    },
  };
}
