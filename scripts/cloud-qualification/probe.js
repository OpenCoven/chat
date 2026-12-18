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
const toggle = () => node('.coven-screen-toggle input');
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
    account().includes(role === 'Guest' ? 'bob@example.invalid' : 'alice@example.invalid'),
  );
  await metric('authentication', start);
}
const studio = () =>
  until(() => machine()?.innerText.includes('Studio') && !machine().disabled && machine());
function green(x, y) {
  return canvas()?.getContext('2d').getImageData(x, y, 1, 1).data[1] > 180;
}
const visible = () =>
  canvas()?.width === 1024 &&
  canvas().height === 768 &&
  canvas().getBoundingClientRect().width > 0 &&
  green(33, 25);
async function connect(action = 'Connect') {
  await phase(action);
  const start = performance.now();
  await click(action);
  await until(() => toggle() && canvas());
  await metric('connected', start);
  await until(visible);
  await metric(`${action} visible`, start);
  check(toggle().checked);
}
async function input() {
  const c = canvas();
  const rect = c.getBoundingClientRect();
  c.focus();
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
  await wait(220);
  for (const type of ['keydown', 'keyup'])
    c.dispatchEvent(
      new KeyboardEvent(type, { key: 'k', code: 'KeyK', bubbles: true, cancelable: true }),
    );
  await wait(480);
}
async function soak() {
  await phase('soak');
  await send('start');
  const start = performance.now();
  let last = start,
    prior = -1,
    gap = 0,
    changes = 0;
  const ageBuckets = new Array(12).fill(0);
  // WebKit can coalesce timers while the display sleeps. Observe actual
  // noVNC flips on this synthetic canvas, independent of the watchdog.
  const context = canvas().getContext('2d');
  const draw = context.drawImage;
  let timerTicks = 0;
  function observe() {
    const pixels = context.getImageData(94, 403, 397, 1).data;
    let code = 0;
    for (let i = 0; i < 12; i++) if (pixels[36 * i * 4 + 1] > 180) code |= 1 << i;
    const now = performance.now();
    // A resumed renderer can see a fresh code immediately. Validate the
    // entire unobserved interval before letting that frame reset the clock.
    gap = Math.max(gap, now - last);
    if (code !== prior) {
      last = now;
      prior = code;
      changes++;
      const age = (Math.floor(Date.now() / 100) - code + 4096) % 4096;
      ageBuckets[Math.min(age, 11)]++;
    }
  }
  context.drawImage = function (...args) {
    draw.apply(this, args);
    observe();
  };
  try {
    observe();
    while (performance.now() - start < durationMs) {
      check(visible() && toggle().checked && gap < 8000 && performance.now() - last < 8000);
      timerTicks++;
      await wait(50);
    }
  } finally {
    context.drawImage = draw;
  }
  const end = performance.now();
  const elapsedMs = end - start;
  gap = Math.max(gap, end - last);
  check(changes > elapsedMs / 1000 && gap < 8000);
  await send('finish', { elapsedMs, changes, gap, ageBuckets, timerTicks });
}
async function closed() {
  await until(() => !canvas() && !toggle(), 25000);
  await send('idle');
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
  await phase('machine-states');
  for (const [action, status] of [
    ['sleeping', 'Sleeping'],
    ['headless', 'Headless'],
    ['starting', 'Starting'],
    ['busy', 'Unavailable'],
    ['ready', 'Ready'],
  ]) {
    await command(action);
    await click('Refresh cloud machines');
    await until(() => machine()?.innerText.includes(status));
    check(machine().disabled === (action !== 'ready'));
  }
  (await studio()).click();
  await connect();
  await phase('view-only');
  check(!green(90, 565) && !green(310, 565));
  await input();
  check(!green(90, 565) && !green(310, 565));
  await phase('interactive');
  toggle().click();
  await wait(160);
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
  const original = canvas();
  await click('Overview');
  await click('Screen');
  await until(visible);
  check(canvas() === original && !toggle().checked);
  await phase('interrupted');
  await command('interrupt');
  await closed();
  await connect('Reconnect');
  await click('Disconnect');
  await closed();
  await connect('Reconnect');
  await soak();
  for (const action of ['expire', 'revoke']) {
    await phase(action);
    const start = performance.now();
    await command(action);
    await closed();
    await metric(`closed-${action}`, start);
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
  await signIn('Subscriber', 'Switch account');
  (await studio()).click();
  await connect();
  await click('Disconnect');
  await closed();
  await back();
  await phase('logout');
  await click('Sign out');
  await until(() => button('Sign in with WorkOS'));
  check(!machine() && !account() && !canvas());
  await send('done');
}
exercise().catch(async (error) => {
  await geometry();
  await phase(
    `failed-${error.name}-${error.stack?.match(/probe.js:(\d+)/g)?.join('-') ?? 'unknown'}`,
  );
  await send('failed');
});
