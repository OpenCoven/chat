import assert from 'node:assert/strict';

// One active synthetic turn per fixture. The closure retains only two
// monotonic readings, even when a provider retries a request unexpectedly.
export function fixtureStages(clock = () => performance.now()) {
  let active;
  return {
    begin(turn, start) {
      assert(!active && Number.isSafeInteger(turn) && turn >= 0, 'Invalid observer turn');
      active = { turn, start, requests: 0 };
    },
    request() {
      const current = active;
      if (!current) return;
      current.requests++;
      if (current.requests !== 1) return;
      current.received = clock();
      return () => {
        current.emitted ??= clock();
      };
    },
    finish(visibleMs) {
      const current = active;
      active = undefined;
      assert(current?.requests === 1, 'Expected one model fixture request');
      const { turn, start, received, emitted } = current;
      assert(
        start <= received && received <= emitted && emitted <= start + visibleMs,
        'Missing or unordered fixture milestone',
      );
      return {
        turn,
        sendToFixtureMs: received - start,
        fixtureMs: emitted - received,
        emissionToVisibleMs: start + visibleMs - emitted,
      };
    },
  };
}
