import assert from 'node:assert/strict';
import test from 'node:test';
import { startModelFixture } from './fixture.mjs';
import { fixtureStages } from './observer-stages.mjs';

test('the observer reports only bounded durations and a synthetic ordinal', async (t) => {
  let now = 10;
  const stages = fixtureStages(() => {
    now += 5;
    return now;
  });
  const fixture = await startModelFixture({ onMessage: stages.request });
  t.after(() => fixture.close());
  for (const stream of [true, false]) {
    const send = async (path) => {
      const response = await fetch(`http://127.0.0.1:${fixture.port}/v1/messages${path}`, {
        method: 'POST',
        body: JSON.stringify({
          stream,
          model: 'fixture',
          messages: [{ role: 'user', content: '[[remember]] proof-123abc' }],
        }),
      });
      assert(response.ok);
      await response.text();
    };
    stages.begin(0, now);
    await send('/count_tokens');
    await send('?synthetic=1');
    assert.deepEqual(stages.finish(14), {
      turn: 0,
      sendToFixtureMs: 5,
      fixtureMs: 5,
      emissionToVisibleMs: 4,
    });
  }
});

test('missing, duplicate, incomplete and out-of-order milestones fail', () => {
  const stages = fixtureStages(() => 10);
  stages.begin(0, 0);
  assert.throws(() => stages.finish(12), /one model/);
  stages.begin(1, 0);
  const delayed = stages.request();
  stages.request();
  assert.throws(() => stages.finish(12), /one model/);
  stages.begin(2, 0);
  stages.request();
  delayed();
  assert.throws(() => stages.finish(12), /unordered/);
  stages.begin(3, 0);
  stages.request()();
  assert.throws(() => stages.finish(9), /unordered/);
});
