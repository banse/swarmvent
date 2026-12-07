import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {activate} from './activate.mjs';
import {createChainCalendar} from '../web/chain.mjs';
import {createMediaResolver} from '../web/media.mjs';
import {parseEther, ZeroHash} from 'ethers';

const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1);
const END = START + 24 * DAY;
const ORDERED = new Set(['funded', 'failed', 'delivered']);
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const PREFIX_BYTES = 512;
const usage = 'node scripts/check-live.mjs [--config FILE] [--rpc URL]';

function isHash(value) {
  return typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) && value.toLowerCase() !== ZeroHash;
}

function fileKind(bytes) {
  const tag = bytes.toString('latin1');
  if (
    tag.startsWith('\x89PNG\r\n\x1a\n') ||
    tag.startsWith('\xff\xd8\xff') ||
    /^GIF8[79]a|^BM|^RIFF....WEBP/s.test(tag) ||
    /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[^]*?-->\s*)*<svg[\s>]/i.test(bytes.toString('utf8'))
  )
    return 'image';
  if (tag.slice(4, 8) === 'ftyp')
    return /^(avif|avis|heic|heix|mif1)$/.test(tag.slice(8, 12)) ? 'image' : 'video';
  if (tag.startsWith('OggS') || tag.startsWith('\x1a\x45\xdf\xa3')) return 'video';
  return null;
}

async function getMedia(url, headers, fetchImpl, signal) {
  let current = new URL(url);
  const seen = new Set();
  // Only follow redirects within the original, resolver-approved origin.
  while (!seen.has(current.href) && seen.size < 5) {
    seen.add(current.href);
    const response = await fetchImpl(current.href, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'manual',
      headers,
      signal
    });
    if (!REDIRECT.has(response.status)) return {response, url: current};
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location) throw Error('Media redirect missing its destination.');
    const next = new URL(location, current);
    if (next.origin !== current.origin || next.username || next.password)
      throw Error('Media redirect leaves the accepted origin.');
    next.hash = '';
    current = next;
  }
  throw Error('Media redirect loop or too many redirects.');
}

async function probe(url, kind, fetchImpl, signal) {
  const accept = {Accept: kind + '/*'};
  let file = await getMedia(url, {...accept, Range: 'bytes=0-' + (PREFIX_BYTES - 1)}, fetchImpl, signal);
  if (file.response.status === 416) {
    await file.response.body?.cancel();
    file = await getMedia(file.url, accept, fetchImpl, signal);
  }
  const {response} = file;
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error('HTTP ' + response.status);
  }
  const reader = response.body.getReader(),
    chunks = [];
  let length = 0;
  try {
    while (length < PREFIX_BYTES) {
      const {value, done} = await reader.read();
      if (done) break;
      const piece = value.subarray(0, PREFIX_BYTES - length);
      chunks.push(piece);
      length += piece.length;
    }
  } finally {
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (fileKind(Buffer.concat(chunks, length)) !== kind)
    throw Error('Expected ' + kind + ' bytes, received ' + (type || 'an unidentified response') + '.');
  // Keep signed URL query parameters out of operator logs.
  return {url: file.url.origin + file.url.pathname, contentType: type || null, prefixBytes: length};
}

async function inspectDelivery(door, resolveArtwork, fetchImpl) {
  const required = door.isVideo ? ['image', 'video'] : ['image'];
  const assets = {image: null, video: null},
    failed = new Set(),
    diagnostics = new Set();
  const signal = AbortSignal.timeout(30_000);
  // The browser gives failed URLs back to the resolver to try the manifest or the accepted API files.
  for (let attempt = 0; attempt < 5 && !signal.aborted; attempt++) {
    let candidates;
    try {
      candidates = await resolveArtwork(door, {failedUrls: [...failed], signal});
    } catch (error) {
      diagnostics.add(error.message);
      break;
    }
    const pending = required.filter(
      (kind) => !assets[kind] && candidates[kind] && !failed.has(candidates[kind])
    );
    if (!pending.length) break;
    await Promise.all(
      pending.map(async (kind) => {
        try {
          assets[kind] = await probe(candidates[kind], kind, fetchImpl, signal);
        } catch (error) {
          failed.add(candidates[kind]);
          diagnostics.add(kind + ' probe: ' + error.message);
        }
      })
    );
    if (required.every((kind) => assets[kind])) break;
  }
  const missing = required.filter((kind) => !assets[kind]);
  if (!missing.length) return {...assets, status: 'available'};
  return {
    ...assets,
    status: missing.length === required.length ? 'unavailable' : 'partial',
    missing,
    diagnostics: [...diagnostics]
  };
}

const iso = (time) => new Date(time).toISOString();

export async function inspectCalendar(model, shutters, resolveArtwork, fetchImpl = globalThis.fetch) {
  if (model.scenario !== 'live' || model.wallet !== null)
    throw Error('A read-only live calendar is required.');
  const days = shutters.map((shutter) => shutter.day).sort((a, b) => a - b);
  if (days.length !== 24 || days.some((day, i) => day !== i + 1))
    throw Error('The facade must contain 24 distinct dates.');
  const time = model.nowMs();
  const active = time >= START && time < END ? 1 + Math.floor((time - START) / DAY) : null;
  if (active !== null && model.today() !== active)
    throw Error('The selected calendar day does not match the observed UTC time.');
  const doors = days.map((day) => model.door(day));
  const price = doors[0].orderPriceExact;
  const report = {
    chainId: model.chainId,
    network: model.chainId === 1 ? 'Ethereum mainnet' : 'Local Ethereum rehearsal',
    contractAddress: model.contractAddress,
    deployedAt: iso(model.deployedAt),
    snapshotBlock: model.snapshotBlock,
    observedChainTime: iso(time),
    seasonOpens: iso(START),
    seasonCloses: iso(END),
    stage: time < START ? 'preseason' : active === null ? 'archive' : 'active',
    cardCount: doors.length,
    activeDoor: null,
    orderPriceIMD: price,
    states: {},
    orders: [],
    issues: []
  };
  if (price == null || parseEther(price) <= 0n)
    report.issues.push('The live Intake has no positive order price.');
  else if (parseEther(price) > parseEther('0.5'))
    report.issues.push('The live Intake price exceeds the 0.50 IMD door budget.');

  for (const [index, door] of doors.entries()) {
    const day = index + 1,
      opens = START + index * DAY,
      closes = opens + DAY;
    if (door.day !== day || door.opensAt !== opens || door.closesAt !== closes)
      throw Error('Door ' + day + ' has an inconsistent UTC schedule.');
    if (door.orderPriceExact !== price) throw Error('Doors disagree about the current order price.');
    const ordered = ORDERED.has(door.status);
    const hasAttempts = door.orders > 0;
    const expected =
      time < opens
        ? ['upcoming']
        : time < closes
          ? ['collecting', ...ORDERED]
          : ['closed', 'refundable', ...ORDERED];
    if (!expected.includes(door.status) || ordered !== hasAttempts)
      throw Error('Door ' + day + ' has an inconsistent order or date status.');
    (report.states[door.status] ??= []).push(day);
    if (day === active)
      report.activeDoor = {day, status: door.status, raisedIMD: door.raisedExact, closes: iso(closes)};
    if (!ordered) continue;
    const tx = await door.getOrderingTx?.();
    if (!isHash(door.requestId) || !isHash(tx) || door.orderingTx !== tx)
      throw Error('Door ' + day + ' has an unverified request or ordering transaction.');
    const order = {
      day,
      status: door.status,
      attempts: door.orders,
      requestId: door.requestId,
      orderingTx: tx,
      retryEligible: door.canRetry
    };
    if (door.status === 'failed') order.failureReason = door.failureReason;
    if (door.status === 'delivered') {
      order.media = await inspectDelivery(door, resolveArtwork, fetchImpl);
      if (order.media.status !== 'available')
        report.issues.push(
          'Door ' + day + ' has unverified delivered media: ' + order.media.missing.join(', ') + '.'
        );
    }
    report.orders.push(order);
  }
  return report;
}

export async function checkLive({config, rpc} = {}) {
  const [abi, map] = await Promise.all(
    ['swarmvent-abi.json', 'doors.json'].map(async (name) =>
      JSON.parse(await readFile(new URL('../web/assets/' + name, import.meta.url), 'utf8'))
    )
  );
  let model, settings;
  try {
    // Use the activation check's verified endpoint and the same pinned snapshot for every door.
    const pins = await activate(
      {check: true, config, rpc},
      {
        hydrate: async (verified) => {
          model = await createChainCalendar({config: verified, abi, storage: null, now: () => 0});
          settings = verified;
        }
      }
    );
    const report = await inspectCalendar(model, map.shutters, createMediaResolver(settings));
    return {
      ...report,
      deploymentBlock: pins.deploymentBlock,
      deploymentTx: pins.deploymentTx ?? null,
      runtimeCodeHash: pins.runtimeCodeHash
    };
  } finally {
    model?.destroy();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {values} = parseArgs({
      options: {config: {type: 'string'}, rpc: {type: 'string'}, help: {type: 'boolean', short: 'h'}}
    });
    if (values.help)
      console.log(
        usage + '\nVerifies the activated calendar and its available orders and media using public reads.'
      );
    else {
      const report = await checkLive(values);
      console.log(JSON.stringify(report, null, 2));
      if (report.issues.length) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
