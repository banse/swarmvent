import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkLive, inspectCalendar} from '../scripts/check-live.mjs';
import {createMediaResolver} from '../web/media.mjs';

const start = Date.UTC(2026, 11, 1),
  dayMs = 86_400_000;
const map = JSON.parse(await readFile(new URL('../web/assets/doors.json', import.meta.url)));
const tx = '0x' + '31'.repeat(32),
  id = '0x' + '1a'.repeat(32);
function calendar(at, updates = {}) {
  return {
    scenario: 'live',
    wallet: null,
    chainId: 31337,
    snapshotBlock: {number: 12, hash: '0x' + 'ab'.repeat(32)},
    deployedAt: start - 600_000,
    contractAddress: '0x' + '1'.repeat(40),
    nowMs: () => at,
    today: () => Math.max(1, Math.min(24, Math.floor((at - start) / dayMs) + 1)),
    door(day) {
      const opensAt = start + (day - 1) * dayMs,
        closesAt = opensAt + dayMs;
      return {
        day,
        opensAt,
        closesAt,
        status: at < opensAt ? 'upcoming' : at >= closesAt ? 'closed' : 'collecting',
        orders: 0,
        orderPriceExact: '0.5',
        raisedExact: '0',
        isVideo: day === 6 || day === 24,
        ...updates[day]
      };
    },
    connect() {
      throw Error('Wallet access is forbidden in a smoke check.');
    }
  };
}
const resolver = createMediaResolver();
const noFetch = () => {
  throw Error('There is no delivered artwork to fetch.');
};

test('before day one, 24 actual facade days and a price are checked without fabricating a request', async () => {
  const report = await inspectCalendar(calendar(start - 1), map.shutters, resolver, noFetch);
  assert.equal(report.stage, 'preseason');
  assert.equal(report.activeDoor, null);
  assert.equal(report.cardCount, 24);
  assert.equal(report.orderPriceIMD, '0.5');
  assert.equal(report.states.upcoming.length, 24);
  assert.deepEqual(report.orders, []);
  assert.deepEqual(report.issues, []);
  await assert.rejects(
    inspectCalendar(calendar(start - 1), [...map.shutters.slice(1), map.shutters[1]], resolver, noFetch),
    /24|distinct/
  );
});

test('active and archive UTC boundaries, closed-day prices and malformed public states are distinguished', async () => {
  const active = await inspectCalendar(calendar(start), map.shutters, resolver, noFetch);
  assert.equal(active.stage, 'active');
  assert.equal(active.activeDoor.day, 1);
  assert.equal(active.activeDoor.status, 'collecting');
  const archive = await inspectCalendar(calendar(start + 24 * dayMs), map.shutters, resolver, noFetch);
  assert.equal(archive.stage, 'archive');
  assert.equal(archive.activeDoor, null);
  assert.equal(archive.states.closed.length, 24);
  const expensive = calendar(
    start,
    Object.fromEntries(map.shutters.map(({day}) => [day, {orderPriceExact: '0.55'}]))
  );
  assert.match(
    (await inspectCalendar(expensive, map.shutters, resolver, noFetch)).issues.join(' '),
    /price|budget/i
  );
  await assert.rejects(
    inspectCalendar(calendar(start, {3: {opensAt: start}}), map.shutters, resolver, noFetch),
    /03|3|schedule/
  );
  await assert.rejects(
    inspectCalendar(calendar(start, {5: {status: 'funded', orders: 1}}), map.shutters, resolver, noFetch),
    /05|5|status/
  );
});

test('only delivered doors probe media, check response bytes and follow the actual resolver fallback', async () => {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(input);
    calls.push(url.pathname);
    assert.equal(init.method || 'GET', 'GET');
    if (url.pathname.endsWith('/artifacts/print.png'))
      return new Response('<html>missing</html>', {headers: {'Content-Type': 'text/html'}});
    if (url.pathname.endsWith('/result.json'))
      return Response.json({files: [{path: 'custom.png', mediaType: 'image/png'}]});
    if (url.pathname.endsWith('/custom.png'))
      return new Response(Buffer.from('89504e470d0a1a0a', 'hex'), {
        status: 206,
        headers: {'Content-Type': 'image/png'}
      });
    throw Error('Unexpected ' + url.pathname);
  };
  const media = createMediaResolver({fetchImpl});
  const model = calendar(start + dayMs, {
    1: {
      status: 'delivered',
      orders: 1,
      raisedExact: '0.5',
      requestId: id,
      resultUri: 'ipfs://fakecid/result.json',
      orderingTx: tx,
      getOrderingTx: async () => tx
    },
    2: {
      status: 'funded',
      orders: 1,
      raisedExact: '0.5',
      requestId: tx,
      orderingTx: id,
      getOrderingTx: async () => id
    }
  });
  const report = await inspectCalendar(model, map.shutters, media, fetchImpl);
  assert.equal(report.orders.length, 2);
  assert.equal(report.orders[0].requestId, id);
  assert.equal(report.orders[0].media.image.url, 'https://imd-ipfs.xyz/ipfs/fakecid/custom.png');
  assert.equal(report.orders[0].media.status, 'available');
  assert.equal(report.orders[1].media, undefined);
  assert.deepEqual(report.issues, []);
  assert.ok(calls.some((path) => path.endsWith('artifacts/print.png')));
  assert.ok(calls.some((path) => path.endsWith('result.json')));
});

test('unavailable delivered media is explicit and fails the check; absent deployment never runs a preview', async (t) => {
  const day = 6,
    url = 'https://api.imd.fun/poster.png';
  const model = calendar(start + (day - 1) * dayMs, {
    [day]: {
      status: 'delivered',
      orders: 1,
      requestId: id,
      orderingTx: tx,
      getOrderingTx: async () => tx,
      raisedExact: '0.5',
      ownerMedia: {image: url, animation: 'https://api.imd.fun/film.mp4'}
    }
  });
  const report = await inspectCalendar(model, map.shutters, resolver, async (input) =>
    String(input) === url
      ? new Response(Buffer.from('89504e470d0a1a0a', 'hex'), {headers: {'content-type': 'image/png'}})
      : new Response('missing', {status: 404})
  );
  assert.equal(report.orders[0].media.status, 'partial');
  assert.equal(report.orders[0].media.video, null);
  assert.ok(report.issues.length);
  const source = JSON.parse(await readFile(new URL('../web/deployment.json', import.meta.url)));
  const dir = await mkdtemp(join(tmpdir(), 'swarmvent-blank-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const config = join(dir, 'deployment.json');
  const body = JSON.stringify({
    ...source,
    contractAddress: null,
    deploymentBlock: null,
    runtimeCodeHash: null,
    deploymentTx: null
  });
  await writeFile(config, body);
  await assert.rejects(checkLive({config}), /not yet activated|deploy/i);
  assert.equal(await readFile(config, 'utf8'), body);
});

test('media follows a same-origin redirect, rejects an off-origin or looping target, and checks file signatures', async () => {
  const first = 'https://api.imd.fun/download';
  const model = calendar(start, {
    1: {
      status: 'delivered',
      orders: 1,
      requestId: id,
      orderingTx: tx,
      getOrderingTx: async () => tx,
      ownerMedia: {image: first}
    }
  });
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  for (const [location, finalBody, expected] of [
    ['/reveal.png', png, 'available'],
    ['/reveal.png', '{"message":"missing"}', 'unavailable'],
    ['http://127.0.0.1/private', png, 'unavailable'],
    ['/download', png, 'unavailable']
  ]) {
    const calls = [];
    const fetchImpl = async (input, options) => {
      const url = new URL(input);
      calls.push(url.href);
      assert.equal(url.origin, 'https://api.imd.fun');
      assert.equal(options.redirect, 'manual');
      return url.href === first
        ? new Response(null, {status: 302, headers: {location}})
        : new Response(finalBody, {headers: {'Content-Type': 'image/png'}});
    };
    const report = await inspectCalendar(model, map.shutters, resolver, fetchImpl);
    assert.equal(report.orders[0].media.status, expected);
    assert.ok(calls.length <= 5, 'bounded redirect chain');
    if (expected === 'available')
      assert.equal(report.orders[0].media.image.url, 'https://api.imd.fun/reveal.png');
  }
});
