import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMockArgs, applyMockAction } from '../scripts/mock-server.mjs';

test('the mock binds a loopback port and defaults to the first open door', () => {
  assert.deepEqual(parseMockArgs([]), { port: 4175, day: 1, help: false });
  assert.deepEqual(parseMockArgs(['--port', '0', '--day', '0']), { port: 0, day: 0, help: false });
  for (const args of [
    ['--host', '0.0.0.0'],
    ['--rpc', 'https://example.com'],
    ['--port', '99999'],
    ['--day', '26']
  ]) {
    assert.throws(() => parseMockArgs(args));
  }
});

test('manual controls only complete an outstanding request and never move the local clock backwards', async () => {
  const calls = [];
  const ledger = {
    provider: { getBlock: async () => ({ timestamp: 4500 }) },
    calendar: { doorInfo: async () => ({ status: 1n, requestId: 'current' }) },
    intake: { requests: async () => ({ completed: false }) },
    at: async (time) => calls.push(time),
    setPrice: async (value) => calls.push(value),
    deliver: async (day, site) => calls.push([day, site]),
    fail: async (...args) => calls.push(args)
  };
  await applyMockAction(ledger, 'fixture media', { action: 'advance', hours: 48 });
  await applyMockAction(ledger, 'fixture media', { action: 'price', imd: '0.65' });
  await applyMockAction(ledger, 'fixture media', { action: 'deliver', day: 1 });
  await applyMockAction(ledger, 'fixture media', { action: 'refuse', day: 6 });
  assert.deepEqual(calls, [4500 + 48 * 3600, '0.65', [1, 'fixture media'], [6, 1, 'refused']]);
  for (const action of [
    { action: 'advance', hours: -1 },
    { action: 'advance', hours: 0 },
    { action: 'deliver', day: 25 },
    { action: 'price', imd: '1e2' },
    { action: 'other' }
  ]) {
    await assert.rejects(applyMockAction(ledger, null, action), { status: 400 });
  }
  ledger.intake.requests = async () => ({ completed: true });
  await assert.rejects(applyMockAction(ledger, null, { action: 'deliver', day: 1 }), { status: 409 });
  ledger.calendar.doorInfo = async () => ({ status: 3n });
  await assert.rejects(applyMockAction(ledger, null, { action: 'refuse', day: 1 }), { status: 409 });
  assert.equal(calls.length, 4);
  ledger.calendar.reopenDoor = async (day) => ({ wait: async () => calls.push(['reopen', day]) });
  await applyMockAction(ledger, null, { action: 'reopen', day: 1 });
  assert.deepEqual(calls.at(-1), ['reopen', 1]);
});
