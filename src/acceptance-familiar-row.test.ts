// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';

// A familiar's rail row is named for it plus what it shows (#808), so both
// acceptance harnesses find the row whether it is idle, responding or holding
// a draft, and never a different familiar whose name starts the same way.

const driverPath = '../scripts/native-acceptance/driver.mjs';
const { familiarRow, matches } = await import(driverPath);
const webdriverPath = '../scripts/packaged-acceptance/webdriver.mjs';
const { Session } = await import(webdriverPath);

const NAMES = [
  'Astra',
  'Astra (unsent draft)',
  'Astra (responding)',
  'Astra (responding, unsent draft)',
  'Astra (asks for permission, unsent draft)',
];
const OTHERS = ['Astral', 'Astra Two', 'Astra (responding) (unsent draft)', 'Message Astra'];

describe('native harness: familiarRow', () => {
  test('matches the row in every state and nothing else', () => {
    for (const name of NAMES)
      expect(matches({ role: 'button', name }, 'button', familiarRow('Astra'))).toBe(true);
    for (const name of OTHERS)
      expect(matches({ role: 'button', name }, 'button', familiarRow('Astra'))).toBe(false);
  });

  test('treats the familiar name literally', () => {
    expect(familiarRow('A.b (c)').test('A.b (c) (unsent draft)')).toBe(true);
    expect(familiarRow('A.b').test('Axb')).toBe(false);
  });
});

describe('packaged harness: Session.familiar', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  // Runs each WebDriver script in this document, as the WebView would.
  function session() {
    const s = new Session('http://unused', 'test');
    s.call = async (_method: string, _path: string, body: { script: string; args: unknown[] }) =>
      new Function(body.script)(...body.args);
    return s;
  }

  test('finds the row whatever state its name carries', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 10,
      height: 10,
    } as DOMRect);
    for (const label of [...NAMES, ...OTHERS]) {
      const button = document.createElement('button');
      button.setAttribute('aria-label', label);
      document.body.append(button);
    }
    for (const name of ['Astra', 'Astral', 'Astra Two']) {
      const found = await session().all('button', name, { exact: 'familiar' });
      expect(found.length, name).toBe(name === 'Astra' ? NAMES.length : 1);
    }
  });
});
