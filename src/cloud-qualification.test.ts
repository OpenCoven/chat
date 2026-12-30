import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, test, vi } from 'vitest';

// The rehearsal entry points start real processes on load. Run just their
// checks in isolation, with synthetic clocks, pixels and Keychain results.
const controller = readFileSync('scripts/cloud-qualification/run.mjs', 'utf8');
const probe = readFileSync('scripts/cloud-qualification/probe.js', 'utf8');
function declaration(source: string, name: string) {
  const start = source.indexOf(`function ${name}(`);
  return source.slice(start, source.indexOf('\n}', start) + 2);
}

async function observeFrames(durationMs: number, pause: number, batch = 1, fold = 0) {
  let time = 0;
  const pixels = new Uint8Array(397 * 4);
  const image = () => {
    const code = Math.floor(time / 100);
    for (let i = 0; i < 12; i++) pixels[36 * i * 4 + 1] = code & (1 << i) ? 255 : 0;
    return { data: pixels };
  };
  const original = vi.fn();
  const context = { drawImage: original, getImageData: image };
  const surface = { getContext: () => context };
  const send = vi.fn();
  let folded = false;
  await runInNewContext(`(async ${declaration(probe, 'soak')})()`, {
    durationMs,
    performance: { now: () => time },
    Date: { now: () => time + 200 },
    wait: () => {
      for (let frame = 0; frame < batch; frame++) {
        time += time === 2000 ? pause : 100;
        if (time < durationMs) context.drawImage();
      }
    },
    phase: () => {},
    send,
    visible: () => !fold || folded || time < 500,
    restoreViewer: () => {
      folded = true;
      time += fold;
    },
    toggle: () => ({ checked: true }),
    canvas: () => surface,
    check: (ok: boolean) => {
      if (!ok) throw Error('gap');
    },
  });
  expect(context.drawImage).toBe(original);
  return send.mock.lastCall;
}

test('rejects an eight-second gap even if the next observation is fresh or the soak ended', async () => {
  await expect(observeFrames(11000, 8000)).rejects.toThrow('gap');
  await expect(observeFrames(9500, 8000)).rejects.toThrow('gap');
  const last = await observeFrames(2500, 500);
  expect(last?.[0]).toBe('finish');
  expect(last?.[1]).toMatchObject({ elapsedMs: 2500, changes: 21, gap: 500 });
  expect(last?.[1].ageBuckets[2]).toBe(21);
  expect(last?.[1].intervalsMs[100]).toBe(20);
  expect(last?.[1].ahead).toBe(0);
});

test('counts real canvas changes when WebKit coalesces the timer to one tick per second', async () => {
  const last = await observeFrames(5000, 100, 10);
  expect(last?.[1]).toMatchObject({ elapsedMs: 5000, changes: 50, gap: 100, timerTicks: 5 });
});

test('controller detects missing samples even if one clock pauses', () => {
  const gap = runInNewContext(`(${declaration(controller, 'sampleGap')})`);
  const initial = { tick: 0, wall: 0 };
  expect(gap(initial, { tick: 4000, wall: 4001 })).toBe(4001);
  expect(() => gap(initial, { tick: 0, wall: 8000 })).toThrow();
  expect(() => gap(initial, { tick: 8000, wall: 0 })).toThrow();
});

test('the disposable service must be present before restart and absent after logout', () => {
  const service = 'ai.opencoven.chat.qa.xfixture';
  const home = resolve('fixture');
  const path = join(home, 'Library', 'Keychains', 'test.keychain-db');
  const spawnSync = vi.fn();
  const check = runInNewContext(`(${declaration(controller, 'checkSession')})`, {
    spawnSync,
    service,
    dirname,
    join,
    resolve,
  });
  expect(() => check(home, '', true)).toThrow();
  expect(() => check(home, join(home, 'other'), false)).toThrow();
  expect(spawnSync).not.toHaveBeenCalled();
  spawnSync.mockReturnValue({ status: 0 });
  check(home, path, true);
  expect(spawnSync).toHaveBeenCalledWith(
    '/usr/bin/security',
    ['find-generic-password', '-s', service, path],
    expect.objectContaining({ env: { HOME: home, CFFIXED_USER_HOME: home }, stdio: 'ignore' }),
  );
  expect(() => check(home, path, false)).toThrow();
  spawnSync.mockReturnValue({ status: 44 });
  check(home, path, false);
  expect(() => check(home, path, true)).toThrow();
  spawnSync.mockReturnValue({ status: 1 });
  expect(() => check(home, path, false)).toThrow();
});

test('excludes inspector recovery time and rejects an eight-second interruption', async () => {
  const last = await observeFrames(2500, 100, 1, 300);
  expect(last?.[1]).toMatchObject({ excludedMs: 400, returns: 1, elapsedMs: 2900 });
  await expect(observeFrames(2500, 100, 1, 7900)).rejects.toThrow('gap');
});

test('reopening the inspector requires the same viewer and view-only mode', async () => {
  const original = { getBoundingClientRect: () => ({ width: 0 }) };
  const state = { active: original, checked: true };
  let open = false;
  const restore = runInNewContext(`(async ${declaration(probe, 'restoreViewer')})`, {
    canvas: () => state.active,
    toggle: () => state,
    button: () => true,
    click: () => {
      open = true;
    },
    visible: () => open,
    until: (fn: () => boolean) => expect(fn()).toBe(true),
    check: (ok: boolean) => {
      if (!ok) throw Error('identity');
    },
  });
  await restore(original);
  state.active = { ...original };
  await expect(restore(original)).rejects.toThrow('identity');
  state.active = original;
  state.checked = false;
  await expect(restore(original)).rejects.toThrow('identity');
});

test('a transient observation failure retries once without filling gaps with old data', () => {
  const report = { snapshotRetries: 0 };
  const snapshot = runInNewContext(`(${declaration(controller, 'snapshot')})`, { report });
  const collect = vi.fn(() => {
    throw Error('unavailable');
  });
  const recovered = vi.fn().mockImplementationOnce(collect).mockReturnValue({ at: 8100 });
  const sample = snapshot(recovered);
  expect(sample.at).toBe(8100);
  expect(report.snapshotRetries).toBe(1);
  const gap = runInNewContext(`(${declaration(controller, 'sampleGap')})`);
  expect(() => gap({ tick: 0, wall: 0 }, { tick: sample.at, wall: sample.at })).toThrow();
  collect.mockClear();
  expect(() => snapshot(collect)).toThrow('unavailable');
  expect(collect).toHaveBeenCalledTimes(2);
});

test('interruptions record only the signal and always run cleanup even if saving fails', async () => {
  const handlers = new Map<string, () => void>();
  const finish = vi.fn(async () => {});
  const exit = vi.fn();
  const report = {};
  const save = vi.fn(() => {
    throw Error('disk full');
  });
  runInNewContext(
    controller.slice(controller.indexOf('let interrupted ='), controller.indexOf('// A signal')),
    {
      process: { once: handlers.set.bind(handlers), exit },
      report,
      save,
      console: { error: vi.fn() },
      finish,
    },
  );
  handlers.get('SIGTERM')?.();
  await Promise.resolve();
  expect(report).toEqual({ failure: { source: 'SIGTERM', at: expect.any(Number) } });
  expect(save).toHaveBeenCalledOnce();
  expect(finish).toHaveBeenCalledOnce();
  expect(exit).toHaveBeenCalledWith(1);
});

test('revocation budget includes waiting for zero active streams', async () => {
  for (const ms of [20000, 20001]) {
    let time = 0;
    const send = vi.fn();
    const measure = runInNewContext(`(async ${declaration(probe, 'measureClosure')})`, {
      performance: { now: () => time },
      command: () => {
        time += 100;
      },
      closed: () => {
        time = ms;
      },
      send,
      check: (ok: boolean) => {
        if (!ok) throw Error('late');
      },
    });
    if (ms === 20000) await measure('revoke');
    else await expect(measure('revoke')).rejects.toThrow('late');
    expect(send).toHaveBeenCalledWith('metric', { label: 'closed-revoke', ms });
  }
});

test('hidden canvas draws cannot reset continuity or increase visible frame counts', async () => {
  const last = await observeFrames(2500, 100, 1, 300);
  expect(last?.[1]).toMatchObject({ gap: 500, changes: 21 });
});

test('visible reconnect timing excludes reporting and distinguishes measured cycles', async () => {
  let time = 0;
  const send = vi.fn(() => {
    time += 800;
  });
  const connect = runInNewContext(`(async ${declaration(probe, 'connect')})`, {
    phase: vi.fn(),
    performance: { now: () => time },
    send,
    button: () => ({
      click: () => {
        time += 200;
      },
    }),
    until: (fn: () => unknown) => fn(),
    canvas: () => true,
    toggle: () => ({ checked: true }),
    visible: () => {
      time += 300;
      return true;
    },
    check: (ok: boolean) => expect(ok).toBe(true),
  });
  await connect('Reconnect', 17);
  expect(send).toHaveBeenCalledWith('metric', { label: 'connected', ms: 200, cycle: 17 });
  expect(send).toHaveBeenCalledWith('metric', { label: 'Reconnect visible', ms: 500, cycle: 17 });
});

test('renewal proof excludes prior activity and rejects stalls including the trailing interval', () => {
  const progress = runInNewContext(`(${declaration(controller, 'renewalProgress')})`);
  const at = (seconds: number, renewals: number, refreshes = renewals) => ({
    at: seconds * 1000,
    gateway: { renewals, refreshes },
  });
  expect(progress([at(0, 10), at(150, 11), at(300, 12), at(490, 12)])).toEqual({
    renewals: { delta: 2, maxGapMs: 190000 },
    refreshes: { delta: 2, maxGapMs: 190000 },
  });
  expect(() => progress([at(0, 10), at(150, 11, 10)])).toThrow();
  expect(() => progress([at(0, 10), at(150, 11), at(1050, 11)])).toThrow();
  expect(() => progress([at(0, 10), at(150, 9)])).toThrow();
});
