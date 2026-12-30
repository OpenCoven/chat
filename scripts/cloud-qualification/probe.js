// Only included in the temporary debug WebView. Interact with Chat via
// rendered controls and observe noVNC output. No direct authentication IPC.
const send = (kind, value, extra) =>
  window.__TAURI_INTERNALS__.invoke('qa_step', { payload: { kind, value, ...extra } });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const phase = (name) => send('phase', name);
const metric = (label, start) => send('metric', { label, ms: performance.now() - start });
const command = (action) => send('command', action);
const node = (selector) => document.querySelector(selector);
const button = (label) =>
  [...document.querySelectorAll('button,[role="radio"]')].find(
    (el) =>
      el.getClientRects().length &&
      (el.getAttribute('aria-label') === label || el.innerText?.trim() === label),
  );
const machine = () => node('section[aria-label="Cloud machines"] li button');
const account = () => node('.coven-screen-account')?.innerText ?? '';
const canvas = () => node('[data-testid="screen-surface"] canvas');
const toggle = () => {
  const element = node('[data-screen-permission]');
  return (
    element && {
      checked: element.dataset.screenPermission === 'view',
      click: () => element.click(),
    }
  );
};
const replaced = [];
async function changePermission() {
  const previous = canvas();
  replaced.push(new WeakRef(previous));
  const view = toggle().checked;
  const started = performance.now();
  toggle().click();
  await until(
    () => canvas() !== previous && visible() && toggle() && toggle().checked !== view,
    8000,
  );
  await metric(view ? 'control visible' : 'view restored', started);
}
function check(value) {
  if (!value) throw Error('check');
}
async function until(test, limit = 15000) {
  const end = performance.now() + limit;
  while (performance.now() < end) {
    const result = test();
    if (result) return result;
    await wait(40);
  }
  throw Error('timeout');
}
async function click(name) {
  await phase(`click ${name}`);
  const control = await until(() => {
    const target = button(name);
    return target && !target.disabled && target;
  });
  control.click();
  await wait(55);
}
async function signIn(role, action = 'Sign in with WorkOS') {
  await phase(role);
  await send('role', role);
  const start = performance.now();
  await click(action);
  if (role === 'Decline') {
    await until(() => document.body.innerText.includes('declined'));
    return;
  }
  await until(() =>
    account().includes(
      { Guest: 'bob', Second: 'cara', Revoked: 'drew', Subscriber: 'alice' }[role] +
        '@example.invalid',
    ),
  );
  await metric('authentication', start);
}
const studio = () =>
  until(() => machine()?.innerText.includes('Studio') && !machine().disabled && machine());
function green(x, y) {
  return canvas()?.getContext('2d').getImageData(x, y, 1, 1).data[1] > 180;
}
let lab = false;
function ownerMarker() {
  const [r, g] = canvas().getContext('2d').getImageData(33, 25, 1, 1).data;
  return lab ? r > 210 && g < 165 : r < 135 && g > 180;
}
const visible = () =>
  !document.hidden &&
  canvas()?.width === 1024 &&
  canvas().height === 768 &&
  canvas().getBoundingClientRect().width > 0 &&
  canvas().getBoundingClientRect().height > 0 &&
  ownerMarker();
async function connect(action = 'Connect', cycle = 0) {
  await phase(action);
  const control = await until(() => {
    const target = button(action);
    return target && !target.disabled && target;
  });
  const start = performance.now();
  control.click();
  await until(() => toggle() && canvas());
  const connected = performance.now() - start;
  await until(visible);
  const ms = performance.now() - start;
  check(toggle().checked);
  // Keep disk writes and IPC off the path to the first visible framebuffer.
  await send('metric', { label: 'connected', ms: connected, cycle });
  await send('metric', { label: `${action} visible`, ms, cycle });
}
async function input(verify = false) {
  const pointer = green(90, 565),
    keyboard = green(310, 565);
  const c = canvas();
  const rect = c.getBoundingClientRect();
  c.focus();
  const pointerStart = performance.now();
  for (const x of [130, 740])
    for (const type of ['mousedown', 'mouseup']) {
      c.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          view: window,
          button: 0,
          buttons: type === 'mousedown' ? 1 : 0,
          clientX: rect.left + (rect.width * x) / 1024,
          clientY: rect.top + (rect.height * 500) / 768,
        }),
      );
    }
  if (verify) {
    await until(() => green(90, 565) !== pointer, 4000);
    await metric('pointer response', pointerStart);
  }
  await wait(220);
  const keyStart = performance.now();
  for (const type of ['keydown', 'keyup'])
    c.dispatchEvent(
      new KeyboardEvent(type, { key: 'k', code: 'KeyK', bubbles: true, cancelable: true }),
    );
  if (verify) {
    await until(() => green(310, 565) !== keyboard, 4000);
    await metric('key response', keyStart);
  }
  await wait(480);
}
async function activity(repetitions = 1) {
  await phase('active interval');
  const original = canvas();
  await click('Overview');
  await restoreViewer(original);
  for (const compact of [true, false]) {
    await send('resize', null, { compact });
    await until(() => (compact ? innerWidth <= 530 : innerWidth > 530));
    await wait(450);
    if (!button('Expand') && button('Show inspector')) await click('Show inspector');
    if (!button('Expand') && button('Screen')) await click('Screen');
    await until(fitted);
  }
  check(canvas() === original && toggle().checked);
  await changePermission();
  for (let i = 0; i < repetitions; i++) await input(true);
  await changePermission();
}

// The inspector may fold when the shell changes size. A hidden but still
// mounted viewer can return only with the same canvas, owner and permission.
async function restoreViewer(original) {
  check(canvas() === original && original.getBoundingClientRect().width === 0 && toggle()?.checked);
  if (button('Show inspector')) await click('Show inspector');
  if (!visible() && button('Screen')) await click('Screen');
  await until(visible, 4000);
  check(canvas() === original && toggle()?.checked);
}
async function soak() {
  await phase('soak');
  await send('start');
  const start = performance.now();
  let last = start,
    prior = -1,
    gap = 0,
    changes = 0;
  // The VM clock can lead the host. Use monotonic flip intervals for
  // responsiveness and keep signed clock skew separate from stalls.
  const ageBuckets = new Array(12).fill(0);
  const intervalsMs = new Array(1001).fill(0);
  let ahead = 0;
  // WebKit can coalesce timers while the display sleeps. Observe actual
  // noVNC flips on this synthetic canvas, independent of the watchdog.
  let original = canvas();
  let context = original.getContext('2d');
  const draw = context.drawImage;
  let timerTicks = 0,
    excludedMs = 0,
    returns = 0;
  let lastVisible = start;
  function observe() {
    // noVNC may still draw on an outgoing or folded canvas. Keep the gap
    // clock running until a visible frame belongs to the attached viewer.
    if (canvas() !== original || !visible()) return;
    const pixels = context.getImageData(94, 403, 397, 1).data;
    let code = 0;
    for (let i = 0; i < 12; i++) if (pixels[36 * i * 4 + 1] > 180) code |= 1 << i;
    const now = performance.now();
    // A resumed renderer can see a fresh code immediately. Validate the
    // entire unobserved interval before letting that frame reset the clock.
    gap = Math.max(gap, now - last);
    if (code !== prior) {
      if (prior !== -1) intervalsMs[Math.min(1000, Math.ceil(now - last))]++;
      last = now;
      prior = code;
      changes++;
      const age = (Math.floor(Date.now() / 100) - code + 4096) % 4096;
      if (age > 2048) ahead++;
      else ageBuckets[Math.min(age, 11)]++;
    }
  }
  const measure = function (...args) {
    draw.apply(this, args);
    observe();
  };
  context.drawImage = measure;
  try {
    observe();
    let nextActivity = 900000;
    while (performance.now() - start - excludedMs < durationMs) {
      if (!visible()) {
        await restoreViewer(original);
        const missing = performance.now() - lastVisible;
        check(missing < 8000);
        excludedMs += missing;
        returns++;
        await send('metric', { label: 'inspector recovery', ms: missing });
      }
      if (performance.now() - start - excludedMs >= nextActivity) {
        nextActivity += 900000;
        const activityStart = performance.now();
        const watch = setInterval(() => {
          if (!visible() || canvas() === original) return;
          context.drawImage = draw;
          original = canvas();
          context = original.getContext('2d');
          context.drawImage = measure;
          observe();
        }, 40);
        try {
          await activity(12);
          // Separate interactive measurements from sustained viewing,
          // including BOTH permission handshakes. Neither watchdog pauses.
          excludedMs += performance.now() - activityStart;
        } finally {
          clearInterval(watch);
        }
        if (canvas() !== original) {
          context.drawImage = draw;
          original = canvas();
          context = original.getContext('2d');
          context.drawImage = measure;
          observe();
        }
      }
      check(visible() && toggle().checked && gap < 8000 && performance.now() - last < 8000);
      lastVisible = performance.now();
      timerTicks++;
      await wait(50);
    }
  } catch (error) {
    await send('metric', {
      label: 'frame gap at failure',
      ms: Math.max(gap, performance.now() - last),
    });
    throw error;
  } finally {
    context.drawImage = draw;
  }
  const end = performance.now();
  const elapsedMs = end - start;
  gap = Math.max(gap, end - last);
  check(visible() && toggle().checked && changes > elapsedMs / 1000 && gap < 8000);
  await send('finish', {
    elapsedMs,
    excludedMs,
    returns,
    changes,
    gap,
    ageBuckets,
    ahead,
    intervalsMs,
    timerTicks,
  });
}
// Check the actual server state on each side of an upstream interruption.
// No synthetic keyup or mouseup is sent by this client before the cut.
async function holdInput() {
  const surface = canvas();
  const rect = surface.getBoundingClientRect();
  surface.focus();
  surface.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Shift',
      code: 'ShiftLeft',
      location: 1,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  surface.dispatchEvent(
    new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      view: window,
      shiftKey: true,
      button: 0,
      buttons: 1,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    }),
  );
  await send('inputState', 'held');
}
async function closed() {
  await until(() => !canvas() && !toggle(), 25000);
  await send('idle');
}
async function measureClosure(action) {
  const start = performance.now();
  await command(action);
  await closed();
  const ms = performance.now() - start;
  await send('metric', { label: `closed-${action}`, ms });
  check(ms <= 20000);
}
async function back() {
  if (button('Back to screens')) await click('Back to screens');
  await until(() => node('section[aria-label="Cloud machines"]'));
}
function fitted() {
  const frame = node('.coven-screen-surface');
  if (!visible() || !frame || button('Fit')?.getAttribute('aria-pressed') !== 'true') return false;
  const width = Math.min(frame.clientWidth, (frame.clientHeight * 4) / 3);
  const rect = canvas().getBoundingClientRect();
  return Math.abs(rect.width - width) <= 2 && Math.abs(rect.height - (width * 3) / 4) <= 2;
}
async function geometry() {
  const frame = node('.coven-screen-surface');
  await phase(
    [
      'geometry',
      innerWidth,
      innerHeight,
      frame?.clientWidth,
      frame?.clientHeight,
      canvas()?.clientWidth,
      canvas()?.clientHeight,
      !!node('.coven-screen-expanded[open]'),
      button('Fit')?.getAttribute('aria-pressed'),
      !!visible(),
    ].join('-'),
  );
}
async function exercise() {
  const state = await send('process');
  await phase(`opening-${state}`);
  await until(() => {
    button('Continue to Chat')?.click();
    return button('Show inspector') || button('Screen');
  }, 30000);
  // Don't open a provisional inspector during the switch to Finch.
  await until(
    () => node('[role="log"][aria-busy="false"]') && document.body.innerText.includes('Finch'),
  );
  await wait(500);
  if (button('Show inspector')) await click('Show inspector');
  await click('Screen');
  if (state === 'new') {
    await phase('interrupt login');
    await send('role', 'Interrupt');
    await click('Sign in with WorkOS');
    await send('browserClosed');
    await click('Cancel sign-in');
    await until(() => button('Sign in with WorkOS'));
    check(!account());
    await signIn('Decline');
    await signIn('Subscriber');
    await studio();
    await phase('relaunch');
    await send('restart');
    return;
  }
  await studio();
  check(account().includes('alice@example.invalid'));
  await send('observation', 'ordinary');
  await phase('machine-states');
  for (const [action, status] of [
    ['sleeping', 'Sleeping'],
    ['headless', 'No display'],
    ['starting', 'Starting'],
    ['busy', 'Unavailable'],
    ['ready', 'Ready'],
  ]) {
    await command(action);
    const started = performance.now();
    await click('Refresh cloud machines');
    await until(() => machine()?.innerText.includes(status));
    await metric('discovery', started);
    check(machine().disabled === (action !== 'ready'));
  }
  (await studio()).click();
  await connect();
  await phase('view-only');
  check(!green(90, 565) && !green(310, 565));
  await input();
  check(!green(90, 565) && !green(310, 565));
  await phase('server view-only');
  canvas().qaView(false);
  try {
    await input();
    await wait(1000);
    check(visible() && !green(90, 565) && !green(310, 565));
  } finally {
    canvas().qaView(true);
  }
  await phase('interactive');
  await changePermission();
  await input();
  await phase('pointer');
  await until(() => green(90, 565));
  await phase('keyboard');
  await until(() => green(310, 565));
  await send('screenshot', canvas().toDataURL().split(',')[1]);
  await phase('resize');
  await click('Expand');
  await click('Actual size');
  await until(() => {
    const rect = canvas().getBoundingClientRect();
    return rect.width === 1024 && rect.height === 768;
  });
  await geometry();
  await click('Fit');
  await until(fitted);
  await click('Exit expanded view');
  await until(() => button('Expand') && fitted());
  for (const compact of [true, false]) {
    await send('resize', null, { compact });
    await until(() => (compact ? innerWidth <= 530 : innerWidth > 530));
    await wait(500);
    if (!button('Expand') && button('Show inspector')) await click('Show inspector');
    if (!button('Expand') && button('Screen')) await click('Screen');
    await until(() => button('Expand') && fitted());
    await geometry();
    await click('Expand');
    await until(
      () =>
        node('.coven-screen-expanded[open]') &&
        fitted() &&
        (compact
          ? canvas().getBoundingClientRect().width < 530
          : canvas().getBoundingClientRect().width > 530),
    );
    await geometry();
    await click('Exit expanded view');
    await until(() => button('Expand') && fitted());
  }
  await phase('preserve session across inspector tabs');
  let original = canvas();
  await click('Overview');
  await click('Screen');
  await until(visible);
  check(canvas() === original && !toggle().checked);
  replaced.push(new WeakRef(original));
  original = null;
  await phase('interrupted');
  await holdInput();
  await command('interrupt');
  await closed();
  await send('inputState', 'clean');
  await connect('Reconnect');
  await changePermission();
  await send('inputState', 'clean');
  await changePermission();
  replaced.push(new WeakRef(canvas()));
  await click('Disconnect');
  await closed();
  await connect('Reconnect');
  await activity();
  await soak();
  await phase('matched reconnects');
  const released = [],
    controls = [];
  const orig = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const ids = new Set();
  let requested = 0,
    cancelled = 0,
    other = 0;
  window.requestAnimationFrame = (fn) => {
    const id = orig(fn);
    if (String(fn).includes('_saveExpectedClientSize')) {
      ids.add(id);
      requested++;
    } else {
      other++;
    }
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    if (ids.delete(id)) cancelled++;
    return cancel(id);
  };
  const live = (arr) => arr.map((v) => (v.deref() ? 1 : 0)).join('');
  const reportReachability = () => ({
    remaining: live(released),
    replaced: live(replaced),
    controls: live(controls),
    ticks: [requested, cancelled, other],
  });
  function makeControl() {
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 768;
    const ctx = c.getContext('2d');
    ctx.fillRect(0, 0, c.width, c.height);
    const observer = new ResizeObserver(() => c.width);
    c.hidden = true;
    document.body.append(c);
    observer.observe(c);
    return { c, observer };
  }
  function dropControl(holder) {
    holder.observer.disconnect();
    holder.c.remove();
    controls.push(new WeakRef(holder.c));
  }
  async function cycle(index) {
    released.push(new WeakRef(canvas()));
    let holder = makeControl();
    await click('Disconnect');
    await closed();
    await wait(350);
    dropControl(holder);
    holder = null;
    await send('observation', 'disconnected', reportReachability());
    await connect('Reconnect', index);
    await wait(480);
    check(visible() && toggle().checked);
    await send('observation', 'connected', reportReachability());
  }
  for (let i = 1; i <= 30; i++) await cycle(i);
  // Exercise normal JS allocation with disposable synthetic objects in
  // separate WebKit tasks. This is a diagnostic, not the timed run.
  async function collect(state) {
    for (let round = 0; round < 48; round++) {
      const block = Array.from({ length: 360000 }, (_, i) => ({ x: i, y: round }));
      check(block[round].y === round);
      await wait(250);
      if (round % 8 === 7) await send('observation', state, reportReachability());
    }
  }
  await collect('connected');
  window.requestAnimationFrame = orig;
  window.cancelAnimationFrame = cancel;
  const collected = () =>
    !live(replaced).includes('1') && !live(released).includes('1') && !live(controls).includes('1');

  check(collected());
  for (const [action, recover] of [
    ['generation', 'ready'],
    ['outage', 'recover'],
  ]) {
    await phase(action);
    replaced.push(new WeakRef(canvas()));
    await measureClosure(action);
    await command(recover);
    await back();
    await click('Refresh cloud machines');
    (await studio()).click();
    await connect();
  }
  for (const action of ['expire', 'revoke']) {
    if (action === 'revoke') await changePermission();
    await phase(action);
    replaced.push(new WeakRef(canvas()));
    await measureClosure(action);
    await back();
    await click('Refresh cloud machines');
    if (action === 'expire') {
      await until(() => account().includes('Subscription required'));
      check(!machine());
      await command('restore');
      await click('Refresh cloud machines');
      (await studio()).click();
      await connect();
    }
  }
  await until(() => button('Sign in with WorkOS'));
  await signIn('Subscriber');
  await studio();
  await signIn('Guest', 'Switch account');
  check(
    !machine() &&
      !canvas() &&
      account().includes('Subscription required') &&
      !document.body.innerText.includes('alice@example.invalid'),
  );
  await signIn('Revoked', 'Switch account');
  check(!machine() && !canvas() && account().includes('Subscription required'));
  await signIn('Second', 'Switch account');
  lab = true;
  await until(() => machine()?.innerText.includes('Lab') && !machine().disabled);
  check(
    document.querySelectorAll('section[aria-label="Cloud machines"] li').length === 1 && !canvas(),
  );
  machine().click();
  await connect();
  check(!green(90, 565) && !green(310, 565));
  await changePermission();
  await input();
  await until(() => green(90, 565) && green(310, 565));
  await send('screenshot', canvas().toDataURL().split(',')[1]);
  replaced.push(new WeakRef(canvas()));
  await signIn('Subscriber', 'Switch account');
  await closed();
  lab = false;
  check(!canvas() && !document.body.innerText.includes('cara@example.invalid'));
  check(document.querySelectorAll('section[aria-label="Cloud machines"] li').length === 1);
  (await studio()).click();
  await connect();
  replaced.push(new WeakRef(canvas()));
  await phase('logout');
  await click('Sign out');
  await closed();
  await until(() => button('Sign in with WorkOS'));
  check(!machine() && !account() && !canvas());
  const logout = performance.now();
  await send('observation', 'signed-out', reportReachability());

  if (durationMs >= 180000) {
    for (const seconds of [5, 15, 30, 60, 120]) {
      await wait(Math.max(0, logout + seconds * 1000 - performance.now()));
      await send('recovery', seconds, {
        ...reportReachability(),
        elapsedMs: performance.now() - logout,
      });
    }
  }
  // Only apply extra allocation pressure after ordinary recovery measurements.
  await collect('signed-out-collection');
  check(collected());
  await send('done');
}
exercise().catch(async (error) => {
  await geometry();
  await phase(
    `failed-${error.name}-${error.stack?.match(/probe.js:(\d+)/g)?.join('-') ?? 'unknown'}`,
  );
  await send('failed');
});
