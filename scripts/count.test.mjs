import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askToCount, countMessage, sendCount, shouldAsk } from '../packages/create-testwhisper/lib/count.mjs';

const quiet = async (fn) => {
  const log = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = log; }
};

test('the count is only asked of a person at a keyboard', () => {
  assert.equal(shouldAsk({ interactive: true, env: {} }), true);
  assert.equal(shouldAsk({ interactive: false, env: {} }), false, '--yes or no terminal');
  assert.equal(shouldAsk({ interactive: true, env: { CI: 'true' } }), false);
  assert.equal(shouldAsk({ interactive: true, env: { GITHUB_ACTIONS: 'true' } }), false);
  assert.equal(shouldAsk({ interactive: true, env: { DO_NOT_TRACK: '1' } }), false);
  assert.equal(shouldAsk({ interactive: true, env: { TESTWHISPER_NO_COUNT: '1' } }), false);
});

test('the message holds only the tool, the version and the kind', () => {
  assert.deepEqual(countMessage('0.9.0', 'new'), { tool: 'testwhisper', version: '0.9.0', kind: 'new' });
  assert.deepEqual(countMessage('0.9.0', 'add'), { tool: 'testwhisper', version: '0.9.0', kind: 'add' });
  assert.equal(countMessage('0.9.0', 'anything').kind, 'new');
});

test('no answer or "n" sends nothing (the default is no)', async () => {
  let sent = 0;
  const send = async () => (sent++, true);
  for (const answer of [false]) {
    const result = await quiet(() => askToCount({ yesNo: async (_q, fallback) => (assert.equal(fallback, false), answer), interactive: true, env: {}, version: '1.0.0', kind: 'new', send }));
    assert.equal(result, false);
  }
  await quiet(() => askToCount({ yesNo: async () => true, interactive: false, env: {}, version: '1.0.0', kind: 'new', send }));
  await quiet(() => askToCount({ yesNo: async () => true, interactive: true, env: { CI: '1' }, version: '1.0.0', kind: 'new', send }));
  assert.equal(sent, 0);
});

test('"y" sends exactly the message, once', async () => {
  const messages = [];
  const result = await quiet(() => askToCount({ yesNo: async () => true, interactive: true, env: {}, version: '1.2.3', kind: 'add', send: async (m) => (messages.push(m), true) }));
  assert.equal(result, true);
  assert.deepEqual(messages, [{ tool: 'testwhisper', version: '1.2.3', kind: 'add' }]);
});

test('a failing or slow counter never breaks the setup', async () => {
  assert.equal(await sendCount({}, { fetchFn: async () => { throw new Error('offline'); } }), false);
  assert.equal(await sendCount({}, { fetchFn: async () => ({ ok: false }) }), false);
  // Like a server that never answers. The timer only keeps the test alive; a real request does that by itself.
  const slow = (_url, { signal }) => new Promise((_resolve, reject) => {
    const keepAlive = setTimeout(() => {}, 5000);
    signal.addEventListener('abort', () => (clearTimeout(keepAlive), reject(new Error('timeout'))));
  });
  const started = Date.now();
  assert.equal(await sendCount({}, { fetchFn: slow, timeoutMs: 200 }), false);
  assert.ok(Date.now() - started < 2000);
});

test('the request is a small JSON POST with nothing personal', async () => {
  let seen;
  await sendCount(countMessage('1.0.0', 'new'), { url: 'https://counter.example.com/api/count', fetchFn: async (url, init) => ((seen = { url, ...init }), { ok: true }) });
  assert.equal(seen.method, 'POST');
  assert.deepEqual(Object.keys(JSON.parse(seen.body)).sort(), ['kind', 'tool', 'version']);
});
