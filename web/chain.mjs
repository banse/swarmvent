// Public Ethereum reads and deliberately separate, user-initiated wallet writes.
import {
  Interface,
  ZeroAddress,
  ZeroHash,
  encodeBytes32String,
  formatEther,
  getAddress,
  getBytes,
  keccak256,
  parseEther,
  toQuantity,
  toUtf8String
} from './assets/ethers.mjs';
import {quoteAmount} from './calendar.mjs';

const TOKEN = new Interface([
  'function decimals() view returns (uint8)',
  'function allowance(address,address) view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)'
]);
const MULTI = new Interface([
  'function aggregate3((address target,bool allowFailure,bytes callData)[] calls) payable returns ((bool success,bytes returnData)[])'
]);
const MAINNET_IMD = '0xd34a99bc0f67ae1bbd63c660e6d0b0dd03e263b7';
const MAINNET_INTAKE = '0xa43e6f75ee006411f79ac1c84120606c2330de82';
const MAINNET_MULTICALL = '0xca11bde05977b3631167028862be2a173976ca11';
const START = Date.UTC(2026, 11, 1);
const DAY = 86_400_000;
const RETRY_DELAY = 2 * DAY;
// Event history (2026-12-17 performance round): ranges start at config.logSpan and up to LOG_LANES run at once, each on its
// own endpoint first; a log read that hangs moves on after LOG_TIMEOUT (MEV Blocker stalled 12-15 s on 12-16/17).
const LOG_LANES = 4;
const LOG_TIMEOUT = 8000;
const CALL_TIMEOUT = 12000;
const HISTORY_VERSION = 2;   // 2 (2026-12-18): adds the free mints (Taken events)
// On an Ethereum fork at block 26,530,611, 7,000-byte prompts used up to 963,096 gas.
// A 196,192-gas partial quote could become a 906,709-gas fill before mining.
const ELF_ORDER_GAS = 1_150_000n;
const TARGET = parseEther('0.5');
const isHash = (value) => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value);
const ACTIONS = new Set(['approve', 'contribute', 'mint', 'reclaim', 'approveRetry', 'retry']);
const activeWalletActions = new Set();
const decimal = (wei) => formatEther(wei).replace(/\.0$/, '');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const asDate = (seconds) => Number(seconds) * 1000;

function checkedAddress(value, label) {
  try {
    const address = getAddress(value);
    if (address !== ZeroAddress) return address;
  } catch {}
  throw Error('Invalid ' + label + ' address.');
}

function checkConfig(config) {
  if (!config || ![1, 31337].includes(config.chainId))
    throw Error('Use Ethereum mainnet or a local rehearsal chain.');
  if (!Number.isSafeInteger(config.deploymentBlock) || config.deploymentBlock < 0)
    throw Error('Set the contract deployment block.');
  if (!Array.isArray(config.rpcUrls) || !config.rpcUrls.length) throw Error('Set a public read RPC.');
  if (config.logRpcUrls != null && (!Array.isArray(config.logRpcUrls) || !config.logRpcUrls.length))
    throw Error('Set at least one event history RPC or leave logRpcUrls out.');
  if (config.logSpan != null && (!Number.isSafeInteger(config.logSpan) || config.logSpan < 1))
    throw Error('Set the event history span as a whole number of blocks.');
  if (config.seasonStartBlock != null &&
      (!Number.isSafeInteger(config.seasonStartBlock) || config.seasonStartBlock < config.deploymentBlock))
    throw Error('Set the season start block at or after the deployment block.');
  for (const value of [...config.rpcUrls, ...(config.logRpcUrls || [])]) {
    const url = new URL(value);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.username || url.password || (url.protocol !== 'https:' && !(local && url.protocol === 'http:')))
      throw Error('Use HTTPS or a loopback RPC.');
    if (config.chainId === 31337 && !local) throw Error('Local rehearsal RPCs must use loopback.');
  }
  if (config.runtimeCodeHash && !isHash(config.runtimeCodeHash))
    throw Error('Invalid calendar runtime hash.');
  if (
    config.chainId === 1 &&
    checkedAddress(config.multicallAddress, 'Multicall3').toLowerCase() !== MAINNET_MULTICALL
  ) {
    throw Error('Unexpected Ethereum mainnet Multicall3 address.');
  }
  return {
    ...config,
    contractAddress: checkedAddress(config.contractAddress, 'calendar'),
    multicallAddress: checkedAddress(config.multicallAddress, 'Multicall3')
  };
}

// A log read refused for its block span or result size names that limit, and only that refusal
// splits a range. A rate limit can use the same words ("exceeded"), and must never split one.
// A size limit names what it limits (blocks, a range, results, logs, the response); a bare "exceeded" is not one
// ("daily request limit exceeded" split ranges into 32 reads: review of job 177d135c, 2026-12-17).
const RATE_LIMIT = /rate.?limit|too many requests|throttl|credits|quota|daily|request limit|limit (?:reached|exceeded)/i;
const SIZE_LIMIT =
  /block range|range (?:is|too|limit)|\brange\b[^.]*(?:exceed|limit)|too many (?:results|logs|blocks)|too large|more than \d|(?:limit|max)[^.]*(?:block|result|log)|(?:block|result|log)s?[^.]*(?:limit|max)|response size/i;

function classified(e, method, text, status) {
  if (method === 'eth_getLogs') {
    e.archive = /archive/i.test(text);
    // HTTP 429 is a rate limit whatever its words ("daily request quota exceeded" once split ranges down to one block).
    e.sizeLimit = !e.archive && status !== 429 && !RATE_LIMIT.test(text) && SIZE_LIMIT.test(text);
  }
  return e;
}

function createRpc(config, fetchImpl) {
  let id = 0;
  // Current-state reads and event-history reads each start at the endpoint that last served them.
  const preferred = {calls: 0, logs: 0};
  const verified = new Set();
  // Keyless endpoints such as PublicNode refuse older event history as an archive request (HTTP 403).
  // Such an endpoint sits out every later log read of this session and keeps serving all other reads.
  const noHistory = new Set();
  async function post(url, method, params) {
    const requestId = ++id;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: AbortSignal.timeout(method === 'eth_getLogs' ? LOG_TIMEOUT : CALL_TIMEOUT),
      body: JSON.stringify({jsonrpc: '2.0', id: requestId, method, params})
    });
    if (!response.ok) {
      let detail = '';
      try {
        detail = String((await response.json())?.error?.message || '');
      } catch {}
      const e = Error('Ethereum RPC returned HTTP ' + response.status + (detail ? ': ' + detail : '.'));
      throw classified(e, method, detail, response.status);
    }
    const body = await response.json();
    if (body.id !== requestId || body.jsonrpc !== '2.0') throw Error('Invalid Ethereum RPC response.');
    if (body.error) {
      const e = Error(body.error.message || 'Ethereum RPC call failed.');
      e.code = body.error.code;
      e.data = body.error.data;
      throw classified(e, method, body.error.message || '');
    }
    if (!Object.hasOwn(body, 'result')) throw Error('Incomplete Ethereum RPC response.');
    return body.result;
  }
  const lists = {calls: config.rpcUrls, logs: config.logRpcUrls || config.rpcUrls};
  async function rpc(method, params = [], lane = 0) {
    const kind = method === 'eth_getLogs' ? 'logs' : 'calls',
      urls = lists[kind],
      initial = preferred[kind] + lane;
    let failure, sizeLimit;
    const errors = [];
    for (let offset = 0; offset < urls.length; offset++) {
      const index = (initial + offset) % urls.length,
        url = urls[index];
      if (kind === 'logs' && noHistory.has(url)) continue;
      try {
        if (!verified.has(url)) {
          if (Number(BigInt(await post(url, 'eth_chainId', []))) !== config.chainId)
            throw Error('Read RPC is on the wrong chain.');
          verified.add(url);
        }
        const result = await post(url, method, params);
        if (method === 'eth_chainId' && Number(BigInt(result)) !== config.chainId) {
          verified.delete(url);
          throw Error('Read RPC changed to a different chain.');
        }
        preferred[kind] = index;
        return result;
      } catch (e) {
        failure = e;
        if (/revert/i.test(e.message)) throw e;
        if (e.archive) noHistory.add(url);
        if (e.sizeLimit) sizeLimit ??= e;
        errors.push(new URL(url).host + ': ' + (e.name === 'TimeoutError' ? 'no answer in time' : e.message));
      }
    }
    // Another endpoint's outage or archive refusal must not hide a size limit: a smaller range
    // lets the capped endpoint serve what the others could not.
    if (sizeLimit) throw Object.assign(sizeLimit, {endpoints: errors});
    // Every endpoint's own answer, not only the last one (12-07 review: the last error alone hid the others).
    if (errors.length > 1) throw Object.assign(Error('Every Ethereum RPC failed. ' + errors.join('; ')), {endpoints: errors});
    throw failure || Error('No configured Ethereum RPC serves older event history.');
  }
  rpc.logSpan = config.logSpan;
  // At most LOG_LANES log reads of this page run at once, whichever history they serve (both histories read in parallel
  // and each ran four lanes: eight at once, review of job 177d135c).
  let free = LOG_LANES;
  const waiting = [];
  rpc.slot = async (run) => {
    if (free > 0) free--;
    else await new Promise((resolve) => waiting.push(resolve));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
  return rpc;
}

function call(target, iface, name, args = [], optional = false) {
  return {target, iface, name, optional, data: iface.encodeFunctionData(name, args)};
}

function oneOrTuple(values) {
  return values.length === 1 ? values[0] : values;
}

function multiRead(rpc, config) {
  return async function read(calls, block) {
    async function batchRead(batch) {
      const data = MULTI.encodeFunctionData('aggregate3', [batch.map((c) => [c.target, c.optional, c.data])]);
      const result = await rpc('eth_call', [{to: config.multicallAddress, data}, toQuantity(block)]);
      const [output] = MULTI.decodeFunctionResult('aggregate3', result);
      if (output.length !== batch.length) throw Error('Incomplete Multicall3 result.');
      return output.map(([ok, bytes], i) => {
        const c = batch[i];
        if (!ok && c.optional) return null;
        if (!ok) throw Error('Ethereum read failed for ' + c.name + '.');
        return oneOrTuple(c.iface.decodeFunctionResult(c.name, bytes));
      });
    }
    const result = [];
    // An account may own thousands of transferred editions. Keep public RPC concurrency bounded.
    for (let start = 0; start < calls.length; start += 128) {
      const group = [];
      for (let i = start; i < Math.min(start + 128, calls.length); i += 32)
        group.push(batchRead(calls.slice(i, i + 32)));
      result.push(...(await Promise.all(group)).flat());
    }
    return result;
  };
}

function checkedBlock(raw) {
  if (!raw || !isHash(raw.hash) || raw.number == null || raw.timestamp == null)
    throw Error('Read RPC could not identify the requested block.');
  return {
    number: Number(BigInt(raw.number)),
    time: Number(BigInt(raw.timestamp)),
    hash: raw.hash.toLowerCase()
  };
}

async function identity(config, iface, rpc, read, block) {
  const c = config.contractAddress,
    tag = toQuantity(block);
  if (block < config.deploymentBlock) throw Error('Read RPC is behind the configured deployment block.');
  const [code, multiCode] = await Promise.all(
    [c, config.multicallAddress].map((a) => rpc('eth_getCode', [a, tag]))
  );
  if (!code || code === '0x' || !multiCode || multiCode === '0x')
    throw Error('Calendar or Multicall3 bytecode is missing on the configured chain.');
  if (config.runtimeCodeHash && keccak256(code) !== config.runtimeCodeHash.toLowerCase())
    throw Error('Calendar bytecode differs from the configured deployment.');
  const names = [
    'name',
    'symbol',
    'DOORS',
    'START',
    'DOOR_LENGTH',
    'THRESHOLD',
    'MIN_PAYMENT',
    'RETRY_AFTER',
    'imd',
    'intake',
    'action'
  ];
  const values = await read(
    [...names.map((name) => call(c, iface, name)), call(c, iface, 'supportsInterface', ['0x80ac58cd'])],
    block
  );
  const [name, symbol, days, start, length, target, min, retry, imd, intake, action, erc721] = values;
  if (
    name !== 'Swarmvent Calendar' ||
    symbol !== 'SWARMVENT' ||
    days !== 24n ||
    asDate(start) !== START ||
    asDate(length) !== DAY ||
    target !== TARGET ||
    min !== parseEther('0.1') ||
    asDate(retry) !== RETRY_DELAY ||
    action !== encodeBytes32String('job.open@job-1') ||
    !erc721
  ) {
    throw Error('The configured contract does not match the Swarmvent season and ERC-721 interface.');
  }
  const expectedToken = config.chainId === 1 ? MAINNET_IMD : config.imdAddress;
  const expectedIntake = config.chainId === 1 ? MAINNET_INTAKE : config.intakeAddress;
  if (
    [expectedToken, config.imdAddress].some((a) => a && getAddress(a) !== imd) ||
    [expectedIntake, config.intakeAddress].some((a) => a && getAddress(a) !== intake)
  ) {
    throw Error('Calendar IMD or Intake differs from the configured deployment.');
  }
  const [decimals] = await read([call(imd, TOKEN, 'decimals')], block);
  if (decimals !== 18n) throw Error('The IMD token must have 18 decimals.');
  return {imd, intake};
}

// Ranges of rpc.logSpan blocks (the whole range when unset), up to LOG_LANES at once, each lane starting at its own
// endpoint; results keep block order.
async function readLogs(rpc, address, topics, start, end) {
  if (end < start) return [];
  const span = Math.min(end - start + 1, rpc.logSpan || Infinity);
  const ranges = [];
  for (let from = start; from <= end; from += span) ranges.push([from, Math.min(from + span - 1, end)]);
  const parts = new Array(ranges.length);
  let next = 0;
  const lane = async (index) => {
    while (next < ranges.length) {
      const i = next++;
      parts[i] = await (rpc.slot || ((run) => run()))(() => readRange(rpc, address, topics, ranges[i][0], ranges[i][1], index));
    }
  };
  await Promise.all(Array.from({length: Math.min(LOG_LANES, ranges.length)}, (_, i) => lane(i)));
  return parts.flat();
}

// Range-limited RPCs can still serve the calendar. Shrink only on an explicit log range/size error.
async function readRange(rpc, address, topics, start, end, lane) {
  const all = [];
  let span = end - start + 1;
  for (let from = start; from <= end;) {
    const to = Math.min(from + span - 1, end);
    try {
      const logs = await rpc('eth_getLogs', [
        {address, topics, fromBlock: toQuantity(from), toBlock: toQuantity(to)}
      ], lane);
      if (!Array.isArray(logs)) throw Error('Incomplete event history from read RPC.');
      for (const l of logs) {
        if (!l.removed && getAddress(l.address) === address) all.push(l);
      }
      from = to + 1;
    } catch (e) {
      // A "size limit" even one block cannot meet is no size limit: report every endpoint's answer.
      if (span <= 1 && e.sizeLimit && e.endpoints?.length > 1)
        throw Object.assign(Error('Every Ethereum RPC failed. ' + e.endpoints.join('; ')), {endpoints: e.endpoints});
      if (span <= 1 || !e.sizeLimit) throw e;
      span = Math.max(1, Math.floor((to - from + 1) / 2));
    }
  }
  return all;
}

async function firstBlockAt(rpc, deployment, head, seconds) {
  if (seconds > head.time) return head.number + 1;
  let low = deployment,
    high = head.number;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    const block = checkedBlock(await rpc('eth_getBlockByNumber', [toQuantity(mid), false]));
    if (block.time < seconds) low = mid + 1;
    else high = mid;
  }
  return low;
}

// The season's last block never changes once found (one search per page, not per read).
const seasonEnds = new WeakMap();

async function seasonLogs(rpc, config, topics, head, prior) {
  let from = prior ? prior.head.number + 1 : config.deploymentBlock,
    to = head.number;
  // 1 December's first block is a constant (deployment.json seasonStartBlock); without it, search for it.
  if (!prior && config.seasonStartBlock != null) from = Math.max(from, config.seasonStartBlock);
  // All contributions and free mints are confined to the season, including for a visitor years later.
  if (to - from > 8000) {
    if (!prior && config.seasonStartBlock == null) from = await firstBlockAt(rpc, from, head, START / 1000);
    if (asDate(head.time) > START + 24 * DAY) {
      if (!seasonEnds.has(config))
        seasonEnds.set(config, (await firstBlockAt(rpc, config.deploymentBlock, head, (START + 24 * DAY) / 1000)) - 1);
      to = Math.min(to, seasonEnds.get(config));
    }
  }
  return readLogs(rpc, config.contractAddress, topics, from, to);
}

// A history that disagrees with the contract's own counts. A snapshot that fails this is dropped and history reread.
const mismatch = (message) => Object.assign(Error(message), {mismatch: true});

async function elfHistory(rpc, config, iface, rows, head, prior) {
  let entries = prior?.elves || [];
  const expected = rows.reduce((sum, d) => sum + Number(d.wordCount), 0);
  if (entries.length !== expected) {
    const logs = await seasonLogs(rpc, config, iface.encodeFilterTopics('Elfed', []), head, prior);
    entries = [
      ...entries,
      ...logs.map((log) => {
        const {day, slot, wallet, tokenId, word, paid} = iface.parseLog(log).args;
        return {day: Number(day), slot: Number(slot), payer: wallet, tokenId: String(tokenId), word, paid};
      })
    ];
  }
  const slots = new Set(entries.map((r) => r.day + '-' + r.slot));
  if (
    entries.length !== expected ||
    slots.size !== expected ||
    entries.some((r) => rows[r.day - 1]?.words[r.slot - 1] !== r.word)
  ) {
    throw mismatch(
      'The RPC returned incomplete contribution history. Check the deployment block or retry another RPC.'
    );
  }
  return entries;
}

// Every free mint (Taken event) of the calendar, whoever made it. The contract fixes their number: token ids are 1 to
// totalSupply and every token is either a word (Elfed) or a free mint, so the history must hold totalSupply minus the
// words. A wallet's own mints are a filter over it: connecting reads no event history (2026-12-18: an account-wide log scan
// kept the Approve / Add word button dimmed for ~34 s after connecting).
async function takeHistory(rpc, config, iface, supply, rows, head, prior) {
  let entries = prior?.takes || [];
  const expected = Number(supply) - rows.reduce((sum, d) => sum + Number(d.wordCount), 0);
  if (expected < 0) throw Error('The RPC returned fewer NFTs than contributed words.');
  if (entries.length !== expected) {
    const logs = await seasonLogs(rpc, config, iface.encodeFilterTopics('Taken', []), head, prior);
    entries = [
      ...entries,
      ...logs.map((log) => {
        const {day, wallet, tokenId} = iface.parseLog(log).args;
        return {day: Number(day), wallet, tokenId: String(tokenId)};
      })
    ];
  }
  if (entries.length !== expected || new Set(entries.map((t) => t.tokenId)).size !== expected)
    throw mismatch('The RPC returned incomplete free mint history. Retry or change RPC.');
  return entries;
}

function failureText(value) {
  const bytes = getBytes(value);
  const end = bytes.findLastIndex((byte) => byte !== 0) + 1;
  if (end === 0) return '';
  try {
    const reason = toUtf8String(bytes.subarray(0, end));
    // Joiners belong to visible emoji and scripts. Control and bidi override bytes stay hexadecimal.
    return /^[\p{L}\p{M}\p{N}\p{P}\p{S}\p{Zs}\u200C\u200D]+$/u.test(reason) &&
      /[\p{L}\p{N}\p{P}\p{S}\p{Zs}]/u.test(reason)
      ? reason
      : value;
  } catch {
    return value;
  }
}

async function orderHistory(rpc, config, iface, rows, policy, head, prior) {
  const previous =
    prior?.operations || rows.map(() => ({orders: new Map(), mask: 0, refusedMask: null, media: null}));
  if (!rows.some((row) => row.orders > 0n) && previous.every((d) => !d.orders.size)) return previous;
  const topics = ['DoorOrdered', 'DoorFailed', 'WordSkipped', 'DoorMediaSet'].map(
    (name) => iface.getEvent(name).topicHash
  );
  const from = prior ? prior.head.number + 1 : config.deploymentBlock;
  // Retries, exclusions and media corrections can happen after the entire Advent season.
  const logs = await readLogs(rpc, config.contractAddress, [topics], from, head.number);
  const days = logs.length ? previous.map((d) => ({...d, orders: new Map(d.orders)})) : previous;
  logs.sort(
    (a, b) =>
      Number(BigInt(a.blockNumber) - BigInt(b.blockNumber)) || Number(BigInt(a.logIndex) - BigInt(b.logIndex))
  );
  for (const log of logs) {
    const {name, args} = iface.parseLog(log);
    const entry = days[Number(args.day) - 1];
    if (!entry) throw Error('Invalid calendar event day.');
    if (name === 'DoorOrdered') {
      if (!isHash(log.transactionHash)) throw Error('Missing ordering transaction hash.');
      entry.orders.set(args.requestId, {hash: log.transactionHash, mask: entry.mask});
    } else if (name === 'DoorFailed' && args.status === 1n) {
      entry.refusedMask = entry.orders.get(args.requestId)?.mask;
      if (entry.refusedMask == null) throw mismatch('The refused order is missing from the RPC event history.');
    } else if (name === 'WordSkipped') {
      const slot = Number(args.slot);
      if (slot < 1 || slot > 5) throw Error('Invalid skipped word slot.');
      entry.mask |= 1 << (slot - 1);
    } else if (name === 'DoorMediaSet') {
      entry.media = {image: args.image, animation: args.animation};
    }
  }
  for (const [i, d] of days.entries()) {
    if (
      BigInt(d.orders.size) !== rows[i].orders ||
      (rows[i].orders > 0n && !d.orders.has(rows[i].requestId)) ||
      d.mask !== policy[i].mask
    )
      throw mismatch(
        'The RPC returned incomplete order or word history. Check the deployment block or refresh.'
      );
  }
  return days;
}

function localStorageFor(input) {
  try {
    return input === undefined ? globalThis.localStorage : input;
  } catch {
    return null;
  }
}

export async function createChainCalendar({
  config: input,
  abi,
  ethereum,
  artworkFor,
  onChange,
  fetchImpl = globalThis.fetch,
  storage: storageInput,
  history = null,
  now = Date.now
}) {
  const config = checkConfig(input);
  const iface = new Interface(abi);
  const rpc = createRpc(config, fetchImpl);
  const read = multiRead(rpc, config);
  const c = config.contractAddress;
  const cc = (name, args = [], optional = false) => call(c, iface, name, args, optional);
  const chain = config.chainId;
  const initial = checkedBlock(await rpc('eth_getBlockByNumber', ['latest', false]));
  const [{imd}, creation] = await Promise.all([
    identity(config, iface, rpc, read, initial.number),
    config.deploymentBlock === initial.number
      ? initial
      : rpc('eth_getBlockByNumber', [toQuantity(config.deploymentBlock), false]).then(checkedBlock)
  ]);
  if (creation.number !== config.deploymentBlock)
    throw Error('Read RPC returned a different deployment block.');
  const tc = (name, args = []) => call(imd, TOKEN, name, args);
  const storage = localStorageFor(storageInput);
  const pendingKey = 'swarmvent:transaction:' + chain + ':' + c;
  const receiptKey = 'swarmvent:receipt:' + chain + ':' + c;
  // Event history up to a known block: only the snapshot shipped with the site (assets/history.json, as trusted as this
  // code). Its block must still be canonical; only later blocks are read. Nothing read is kept in the browser: owner media
  // and contributor fields cannot be checked against the contract, so a stored copy would keep a dishonest endpoint's
  // answer for every later visit (security review of b32b07b).
  let seeds = [history].map(reviveHistory).filter(Boolean);
  const checkedSeeds = new Map();
  let provider = null,
    wallet = null,
    walletChainId = null,
    generation = 0,
    current = null,
    flight = null;
  let ready = false,
    alive = true,
    busy = false,
    pending = null,
    lastTransaction = null,
    lastError = '';
  let unseen = null;
  let rememberedSignature = '',
    clockAnchor = now(),
    clockBlock = initial;
  const notify = (reason, extra = {}) => {
    if (ready && alive) onChange?.({reason, ...extra});
  };

  function stored(key) {
    try {
      return JSON.parse(storage?.getItem(key) || 'null');
    } catch {
      return null;
    }
  }

  function transactionFields(item) {
    if (
      !item ||
      !isHash(item.hash) ||
      item.hash.toLowerCase() === ZeroHash ||
      !Number.isInteger(item.day) ||
      item.day < 1 ||
      item.day > 24 ||
      !ACTIONS.has(item.action)
    )
      return null;
    try {
      const account = checkedAddress(item.account, 'wallet');
      return {action: item.action, day: item.day, hash: item.hash.toLowerCase(), account};
    } catch {
      return null;
    }
  }

  function readPending() {
    const item = stored(pendingKey),
      fields = transactionFields(item);
    if (!fields || item.stage !== 'confirming') return null;
    const nonce = typeof item.nonce === 'string' && /^0x[\da-f]+$/i.test(item.nonce) ? item.nonce : undefined;
    return {...fields, stage: 'confirming', nonce};
  }

  function finalRecord(item) {
    const fields = transactionFields(item);
    if (!fields || !['confirmed', 'reverted', 'replaced'].includes(item.status)) return null;
    if (item.block !== undefined && (!Number.isSafeInteger(item.block) || item.block < 0)) return null;
    return {...fields, status: item.status, ...(item.block === undefined ? {} : {block: item.block})};
  }

  function setPending(value) {
    const old = pending;
    pending = value;
    if (old?.hash !== value?.hash) unseen = null;
    try {
      if (value?.hash) storage?.setItem(pendingKey, JSON.stringify(value));
      else if (!value && old?.hash && readPending()?.hash === old.hash) storage?.removeItem(pendingKey);
    } catch {}
    notify('pending');
  }
  pending = readPending();
  lastTransaction = finalRecord(stored(receiptKey));

  function clearWallet() {
    wallet = null;
    walletChainId = null;
    generation++;
  }
  function handleAccounts(accounts) {
    if (!provider) return;
    let next = null;
    if (accounts?.length) {
      try {
        next = checkedAddress(accounts[0], 'wallet');
      } catch {}
    }
    if (next === wallet) return;
    wallet = next;
    generation++;
    notify('wallet');
    refresh().catch((e) => notify('error', {error: e.message}));
  }
  function handleChain(value) {
    let next = null;
    try {
      next = Number(BigInt(value));
    } catch {}
    if (next === walletChainId) return;
    walletChainId = next;
    generation++;
    notify('wallet');
    refresh().catch((e) => notify('error', {error: e.message}));
  }
  function detach() {
    if (!provider) return;
    provider.removeListener?.('accountsChanged', handleAccounts);
    provider.removeListener?.('chainChanged', handleChain);
    provider.removeListener?.('disconnect', handleDisconnect);
    provider = null;
  }
  function handleDisconnect() {
    detach();
    clearWallet();
    notify('wallet');
  }

  // A wallet's NFTs: ownerOf of every token id (1 to totalSupply; the contract never burns), batched through Multicall3.
  // Current ownership is current state, not event history (ethskills indexing); the count must match its balanceOf.
  async function getAccountNFTs(account, balance, supply, head, elves) {
    if (!balance) return [];
    const candidates = Array.from({length: Number(supply)}, (_, i) => String(i + 1));
    const owners = await read(
      candidates.map((id) => cc('ownerOf', [id])),
      head.number
    );
    const ids = candidates.filter((_, i) => owners[i] === account);
    if (BigInt(ids.length) !== balance)
      throw Error('The RPC returned inconsistent NFT ownership. Retry or change RPC.');
    const traits = await read(
      ids.map((id) => cc('tokenDoor', [id])),
      head.number
    );
    const mintedById = new Map(elves.map((e) => [e.tokenId, e]));
    return ids
      .map((tokenId, i) => {
        const [day, slot] = traits[i],
          elf = mintedById.get(tokenId);
        return {
          day: Number(day),
          kind: slot ? 'elfed' : 'minted',
          owned: true,
          tokenId,
          word: elf?.word || '',
          amountExact: decimal(elf?.paid || 0n),
          amount: Number(decimal(elf?.paid || 0n)),
          payer: elf?.payer || null
        };
      })
      .sort((a, b) => a.day - b.day || (BigInt(a.tokenId) < BigInt(b.tokenId) ? -1 : 1));
  }

  async function snapshot(account, head, prior) {
    const calls = Array.from({length: 24}, (_, i) => cc('doorInfo', [i + 1]));
    calls.push(cc('retryPrice', [], true), cc('totalSupply'));
    if (account) {
      calls.push(
        tc('allowance', [account, c]),
        tc('balanceOf', [account]),
        cc('balanceOf', [account])
      );
      for (let d = 1; d <= 24; d++)
        calls.push(
          cc('paidBy', [d, account]),
          cc('hasTaken', [d, account]),
          cc('hasReclaimed', [d, account])
        );
    }
    const policyStart = calls.length;
    for (let d = 1; d <= 24; d++)
      calls.push(cc('canRetry', [d]), cc('reopened', [d]), cc('skippedWords', [d]));
    const values = await read(calls, head.number);
    const rows = values.slice(0, 24);
    const policy = rows.map((row, i) => {
      const retryable = values[policyStart + i * 3];
      const timeout = row.requestedAt ? asDate(row.requestedAt) + RETRY_DELAY : null;
      let retryAt = row.status === 1n ? timeout : null;
      if (retryable) {
        const sameRequest = prior?.rows[i].requestId === row.requestId && prior.policy[i].retryable;
        retryAt = sameRequest ? prior.policy[i].retryAt : Math.min(asDate(head.time), timeout ?? Infinity);
      }
      return {
        retryable,
        retryAt,
        reopened: values[policyStart + i * 3 + 1],
        mask: Number(values[policyStart + i * 3 + 2])
      };
    });
    const base = prior || (await seedFor(head));
    const supply = values[25];
    const histories = (from) =>
      Promise.all([
        elfHistory(rpc, config, iface, rows, head, from),
        orderHistory(rpc, config, iface, rows, policy, head, from),
        takeHistory(rpc, config, iface, supply, rows, head, from)
      ]);
    let elves, operations, takes;
    try {
      [elves, operations, takes] = await histories(base);
    } catch (e) {
      // A snapshot that disagrees with the contract's counts is dropped and the whole history read once.
      if (prior || !base || !e.mismatch) throw e;
      seeds = [];
      [elves, operations, takes] = await histories(null);
    }
    const byDay = rows.map((_, i) => ({
      paid: account ? values[29 + i * 3] : 0n,
      minted: account ? values[30 + i * 3] : false,
      reclaimed: account ? values[31 + i * 3] : false
    }));
    // The wallet's own free mints, from the shared history; hasTaken says which days, so a missing one fails closed.
    function accountMints() {
      if (!account) return [];
      const mints = takes.filter((t) => t.wallet === account).map((t) => ({day: t.day, tokenId: t.tokenId}));
      const days = new Set(mints.map((m) => m.day));
      if (mints.length !== days.size || byDay.some((d, i) => d.minted !== days.has(i + 1)))
        throw Error('The RPC returned incomplete mint history.');
      return mints;
    }
    async function confirmedRefunds() {
      const known = new Set(prior?.refunds);
      const unpaid = elves.filter(
        (e) => !known.has(e.tokenId) && statusOf(rows[e.day - 1], e.day, asDate(head.time)) === 'refundable'
      );
      const flags = await read(
        unpaid.map((e) => cc('hasReclaimed', [e.day, e.payer])),
        head.number
      );
      unpaid.forEach((e, i) => {
        if (flags[i]) known.add(e.tokenId);
      });
      return known;
    }
    const mints = accountMints();
    const [nfts, refunds] = await Promise.all([
      account ? getAccountNFTs(account, values[28], supply, head, elves) : [],
      confirmedRefunds()
    ]);
    return {
      head,
      account,
      rows,
      elves,
      takes,
      nfts,
      mints,
      refunds,
      byDay,
      policy,
      operations,
      price: values[24],
      allowance: values[26] || 0n,
      balance: values[27] || 0n
    };
  }

  function receiptOutcome(item, receipt) {
    if (!receipt || receipt.blockNumber == null) return null;
    const block = Number(BigInt(receipt.blockNumber));
    if (
      !Number.isSafeInteger(block) ||
      block < 0 ||
      receipt.transactionHash?.toLowerCase() !== item.hash.toLowerCase() ||
      !['0x0', '0x1'].includes(receipt.status)
    )
      throw Error('Invalid transaction receipt.');
    return {status: receipt.status === '0x1' ? 'confirmed' : 'reverted', block};
  }

  async function sourceWalletRecord(item) {
    const p = provider;
    if (!p || wallet !== item.account || walletChainId !== chain) return null;
    try {
      await assertWallet(p, item.account);
      const [transaction, receipt] = await Promise.allSettled(
        ['eth_getTransactionByHash', 'eth_getTransactionReceipt'].map((method) =>
          p.request({method, params: [item.hash]})
        )
      );
      if (p !== provider || wallet !== item.account || walletChainId !== chain) return null;
      return {
        transaction: transaction.status === 'fulfilled' ? transaction.value : undefined,
        receipt: receipt.status === 'fulfilled' ? receipt.value : undefined
      };
    } catch {
      return null;
    }
  }

  function markUnseen(item, value) {
    if (pending?.hash !== item.hash) return;
    const next = value ? {hash: item.hash, epoch: generation} : null;
    if (unseen?.hash === next?.hash && unseen?.epoch === next?.epoch) return;
    unseen = next;
    notify('pending');
  }
  function canDismiss() {
    return (
      !busy &&
      !!unseen &&
      pending?.hash === unseen.hash &&
      generation === unseen.epoch &&
      wallet === pending.account &&
      walletChainId === chain
    );
  }

  async function minedNonce(item) {
    // A consumed nonce alone cannot distinguish a replacement from a delayed original receipt.
    const head = checkedBlock(await rpc('eth_getBlockByNumber', ['latest', false]));
    let low = config.deploymentBlock,
      high = head.number;
    while (low < high) {
      const mid = low + Math.floor((high - low) / 2);
      const count = await rpc('eth_getTransactionCount', [item.account, toQuantity(mid)]);
      if (BigInt(count) > BigInt(item.nonce)) high = mid;
      else low = mid + 1;
    }
    const tag = toQuantity(low);
    const block = await rpc('eth_getBlockByNumber', [tag, true]);
    const tx = block?.transactions?.find(
      (t) =>
        isHash(t?.hash) &&
        t.from?.toLowerCase() === item.account.toLowerCase() &&
        BigInt(t.nonce) === BigInt(item.nonce)
    );
    if (!tx) return null;
    const check = await rpc('eth_getBlockByNumber', [tag, false]);
    return check?.hash === block.hash ? {hash: tx.hash.toLowerCase(), block: low} : null;
  }

  async function transactionOutcome(item) {
    const mined = receiptOutcome(item, await rpc('eth_getTransactionReceipt', [item.hash]));
    if (mined) return mined;
    const publicTx = await rpc('eth_getTransactionByHash', [item.hash]);
    const source = publicTx === null ? await sourceWalletRecord(item) : null;
    // A wallet-only receipt must be anchored to an independently read block containing this hash.
    if (source?.receipt) {
      const receipt = source.receipt,
        outcome = receiptOutcome(item, receipt);
      if (outcome && isHash(receipt.blockHash)) {
        const block = await rpc('eth_getBlockByNumber', [toQuantity(outcome.block), false]);
        if (
          block?.hash?.toLowerCase() === receipt.blockHash.toLowerCase() &&
          block.transactions?.some((h) => h.toLowerCase() === item.hash.toLowerCase())
        )
          return outcome;
      }
    }
    const tx = publicTx || source?.transaction;
    if (
      tx &&
      (tx.hash?.toLowerCase() !== item.hash.toLowerCase() ||
        getAddress(tx.from) !== item.account ||
        !/^0x[\da-f]+$/i.test(tx.nonce))
    )
      throw Error('Invalid pending wallet transaction.');
    if (tx && item.nonce !== tx.nonce) {
      item.nonce = tx.nonce;
      if (pending?.hash === item.hash) setPending(item);
    }
    if (
      item.nonce != null &&
      !source?.receipt &&
      BigInt(await rpc('eth_getTransactionCount', [item.account, 'latest'])) > BigInt(item.nonce)
    ) {
      // Receipts and latest can propagate at different speeds. Check the original hash again.
      const again = receiptOutcome(item, await rpc('eth_getTransactionReceipt', [item.hash]));
      if (again) return again;
      // Some public endpoints prune historic nonce snapshots. A tracking reset still requires both
      // the submitting wallet and public RPC to report the original transaction absent.
      const canonical = await minedNonce(item).catch(() => null);
      if (canonical?.hash === item.hash.toLowerCase()) {
        markUnseen(item, false);
        return null;
      }
      if (canonical) return {status: 'replaced', block: canonical.block};
    }
    markUnseen(item, publicTx === null && source?.transaction === null && source?.receipt === null);
    return null;
  }

  function finish(item, outcome) {
    const receipt = finalRecord({...item, ...outcome});
    if (!receipt) throw Error('Invalid transaction receipt.');
    lastTransaction = receipt;
    try {
      storage?.setItem(receiptKey, JSON.stringify(receipt));
    } catch {}
    if (pending?.hash === item.hash) setPending(null);
  }

  function reviveHistory(raw) {
    try {
      if (!raw || raw.version !== HISTORY_VERSION || raw.chainId !== chain || String(raw.contract).toLowerCase() !== c.toLowerCase())
        return null;
      const {number, hash, time} = raw.head || {};
      if (!Number.isSafeInteger(number) || number < config.deploymentBlock || !isHash(hash) || !Number.isSafeInteger(time)) return null;
      const int = (v, low, high) => {
        if (!Number.isSafeInteger(v) || v < low || v > high) throw Error();
        return v;
      };
      const digits = (v) => {
        if (typeof v !== 'string' || !/^\d{1,78}$/.test(v)) throw Error();
        return v;
      };
      const elves = raw.elves.map((e) => {
        if (typeof e.word !== 'string') throw Error();
        return {day: int(e.day, 1, 24), slot: int(e.slot, 1, 5), payer: getAddress(e.payer), tokenId: digits(e.tokenId),
          word: e.word, paid: BigInt(digits(e.paid))};
      });
      const takes = raw.takes.map((t) => ({day: int(t.day, 1, 24), wallet: getAddress(t.wallet), tokenId: digits(t.tokenId)}));
      if (!Array.isArray(raw.operations) || raw.operations.length !== 24) return null;
      const operations = raw.operations.map((d) => {
        const orders = new Map(d.orders.map(([id, o]) => {
          if (!isHash(id) || !isHash(o.hash)) throw Error();
          return [id, {hash: o.hash, mask: int(o.mask, 0, 31)}];
        }));
        const media = d.media === null ? null : {image: String(d.media.image), animation: String(d.media.animation)};
        return {orders, mask: int(d.mask, 0, 31), refusedMask: d.refusedMask === null ? null : int(d.refusedMask, 0, 31), media};
      });
      return {head: {number, hash: hash.toLowerCase(), time}, elves, takes, operations};
    } catch {
      return null;
    }
  }
  // The newest seed at or below the read block whose block hash the chain still has (one read per seed and page).
  async function seedFor(head) {
    for (const seed of seeds) {
      if (seed.head.number > head.number) continue;
      if (!checkedSeeds.has(seed)) {
        const block = await rpc('eth_getBlockByNumber', [toQuantity(seed.head.number), false]).catch(() => null);
        checkedSeeds.set(seed, block?.hash?.toLowerCase() === seed.head.hash);
      }
      if (checkedSeeds.get(seed)) return seed;
    }
    return null;
  }
  // The read history of the last verified load, as JSON (scripts/history-snapshot.mjs writes it to assets/history.json).
  function historySnapshot() {
    if (!current) return null;
    const {head, elves, takes, operations} = current;
    return {
      version: HISTORY_VERSION,
      chainId: chain,
      contract: c.toLowerCase(),
      head: {number: head.number, hash: head.hash, time: head.time},
      elves: elves.map((e) => ({day: e.day, slot: e.slot, payer: e.payer, tokenId: e.tokenId, word: e.word, paid: String(e.paid)})),
      takes: takes.map((t) => ({day: t.day, wallet: t.wallet, tokenId: t.tokenId})),
      operations: operations.map((d) => ({
        orders: [...d.orders].map(([id, o]) => [id, {hash: o.hash, mask: o.mask}]),
        mask: d.mask,
        refusedMask: d.refusedMask ?? null,
        media: d.media ? {image: d.media.image, animation: d.media.animation} : null
      }))
    };
  }

  async function load(epoch, account, minBlock) {
    if (!busy) {
      if (!pending) {
        const shared = readPending();
        if (shared) {
          pending = shared;
          notify('pending');
        }
      }
      if (pending?.hash) {
        const item = pending;
        try {
          const outcome = await transactionOutcome(item);
          if (outcome) {
            finish(item, outcome);
            minBlock = Math.max(minBlock || 0, outcome.block || 0);
          }
        } catch (error) {
          markUnseen(item, false);
          // Wallet receipt endpoints can lag while the public calendar continues serving reads.
          if (item.confirmationError !== error.message) {
            item.confirmationError = error.message;
            notify('pending');
          }
        }
      }
    }
    let head = checkedBlock(await rpc('eth_getBlockByNumber', ['latest', false]));
    if (minBlock != null && head.number < minBlock)
      head = checkedBlock(await rpc('eth_getBlockByNumber', [toQuantity(minBlock), false]));
    if (current && head.number < current.head.number)
      throw Error('Read RPC is behind the last verified calendar block.');
    let prior = current;
    if (prior && prior.head.hash !== head.hash) {
      const old = await rpc('eth_getBlockByNumber', [toQuantity(prior.head.number), false]);
      if (old?.hash?.toLowerCase() !== prior.head.hash) {
        prior = null;
      }
    }
    if (prior?.head.hash === head.hash && prior.account === account && !lastError) return;
    const next = await snapshot(account, head, prior);
    const check = await rpc('eth_getBlockByNumber', [toQuantity(head.number), false]);
    if (check?.hash?.toLowerCase() !== head.hash)
      throw Error('The read block changed. Refresh the calendar.');
    if (epoch !== generation || !alive) return;
    const oldError = lastError;
    lastError = '';
    current = next;
    if (clockBlock.hash !== head.hash || !ready) {
      clockBlock = head;
      clockAnchor = now();
    }
    const states = next.rows.map((d, i) => statusOf(d, i + 1, asDate(head.time)));
    const signature = JSON.stringify(
      [
        states,
        next.policy,
        next.operations.map((entry, i) => [
          entry.media,
          entry.refusedMask,
          entry.orders.get(next.rows[i].requestId)
        ]),
        next.rows,
        next.byDay,
        next.nfts,
        [...next.refunds],
        account,
        next.allowance,
        next.balance,
        next.price
      ],
      (_, v) => (typeof v === 'bigint' ? v.toString() : v)
    );
    if (signature !== rememberedSignature || oldError) {
      rememberedSignature = signature;
      notify('data');
    }
  }
  function refresh({force = false, minBlock} = {}) {
    if (!alive) return Promise.reject(Error('The calendar session has ended.'));
    if (flight?.epoch === generation) {
      if (force || (minBlock != null && (flight.minBlock == null || flight.minBlock < minBlock))) {
        return flight.promise.catch(() => {}).then(() => refresh({minBlock}));
      }
      return flight.promise;
    }
    const epoch = generation;
    const entry = {epoch, minBlock, promise: null};
    entry.promise = load(epoch, wallet, minBlock)
      .catch((e) => {
        if (epoch === generation) {
          lastError = e.message;
          notify('error', {error: lastError});
        }
        throw e;
      })
      .finally(() => {
        if (flight === entry) flight = null;
      });
    flight = entry;
    return entry.promise;
  }

  function nowMs() {
    return asDate(clockBlock.time) + Math.max(0, now() - clockAnchor);
  }
  function today() {
    return Math.min(24, Math.max(1, Math.floor((nowMs() - START) / DAY) + 1));
  }
  function statusOf(row, day, at) {
    if (row.status === 3n) return 'delivered';
    if (row.status === 2n) return 'failed';
    if (row.status === 1n) return 'funded';
    const opens = START + (day - 1) * DAY;
    if (at < opens) return 'upcoming';
    if (at >= opens + DAY) return row.raised ? 'refundable' : 'closed';
    return 'collecting';
  }

  function door(day) {
    if (!Number.isInteger(day) || day < 1 || day > 24) throw RangeError('Choose a door from 1 to 24.');
    const row = current.rows[day - 1],
      own =
        current.account === wallet && wallet
          ? current.byDay[day - 1]
          : {paid: 0n, minted: false, reclaimed: false};
    const at = nowMs(),
      opensAt = START + (day - 1) * DAY,
      closesAt = opensAt + DAY,
      status = statusOf(row, day, at);
    const elves = current.elves.filter((e) => e.day === day);
    const personal = elves.find((e) => e.payer === wallet);
    const taken = current.account === wallet ? current.mints.find((m) => m.day === day) : null;
    const refunded = elves.reduce((sum, e) => (current.refunds.has(e.tokenId) ? sum + e.paid : sum), 0n);
    const owns = (id) => !!id && current.account === wallet && current.nfts.some((n) => n.tokenId === id);
    const {requestId, resultHash} = row;
    const policy = current.policy[day - 1],
      history = current.operations[day - 1];
    const order = history.orders.get(requestId);
    const orderingTx = order?.hash || null;
    const getOrderingTx = async () => orderingTx;
    const words = Array.from(row.words).slice(0, Number(row.wordCount));
    const skippedSlots = words.map((_, i) => i + 1).filter((slot) => policy.mask & (1 << (slot - 1)));
    const validPrice = current.price != null && current.price > 0n;
    const record = {
      day,
      status,
      opensAt,
      closesAt,
      deliveredAt: row.deliveredAt ? asDate(row.deliveredAt) : null,
      isVideo: day === 6 || day === 24,
      raised: Number(decimal(row.raised)),
      raisedExact: decimal(row.raised),
      remaining: Number(decimal(TARGET - row.raised)),
      remainingExact: decimal(TARGET - row.raised),
      amountPaid: Number(decimal(own.paid)),
      amountPaidExact: decimal(own.paid),
      contributed: own.paid > 0n,
      myWord: personal?.word || '',
      words,
      usedWords: order ? words.filter((_, i) => !(order.mask & (1 << i))) : null,
      retryWords: words.filter((_, i) => !skippedSlots.includes(i + 1)),
      skippedSlots,
      skippedWordMask: policy.mask,
      reopened: policy.reopened,
      unchangedRefusal: row.failureStatus === 1n && history.refusedMask === policy.mask,
      minted: own.minted,
      reclaimed: own.reclaimed,
      canRefund: !!wallet && own.paid > 0n && !own.reclaimed && status === 'refundable',
      allRefunded: refunded > 0n && refunded === row.raised,
      refundedExact: decimal(refunded),
      ownsContribution: owns(personal?.tokenId),
      ownsMint: owns(taken?.tokenId),
      canMint: !!wallet && status === 'delivered' && at < closesAt && !own.minted,
      canRetry: policy.retryable,
      retryAt: policy.retryAt,
      retryPriceExact: current.price ? decimal(current.price) : null,
      orderPriceExact: current.price == null ? null : decimal(current.price),
      fillPriceBlocked: !validPrice || current.price > TARGET,
      canPayRetry:
        !!wallet && current.account === wallet && current.price > 0n && current.allowance === current.price,
      orders: Number(row.orders),
      failureStatus: Number(row.failureStatus),
      failureReason: failureText(row.failureReason),
      failureReasonHex: row.failureReason,
      ownerMedia: history.media,
      requestId,
      resultHash,
      resultUri: row.uri,
      resultURI: row.uri,
      chainId: chain,
      orderingTx,
      getOrderingTx,
      orderTransaction: getOrderingTx,
      tokenId: elves.find((e) => e.slot === 1)?.tokenId || null,
      artwork: null
    };
    if (status === 'delivered' && artworkFor) record.artwork = artworkFor(record) || null;
    return record;
  }

  function holdings() {
    if (!wallet || current.account !== wallet) return [];
    const owned = current.nfts.map((n) => ({
      ...n,
      reclaimed: n.payer === wallet && current.byDay[n.day - 1].reclaimed
    }));
    for (let d = 1; d <= 24; d++) {
      const personal = current.elves.find((e) => e.day === d && e.payer === wallet);
      if (!personal || !door(d).canRefund || owned.some((n) => n.tokenId === personal.tokenId)) continue;
      owned.push({
        day: d,
        kind: 'claim',
        tokenId: personal.tokenId,
        owned: false,
        word: personal.word,
        payer: wallet,
        amount: Number(decimal(personal.paid)),
        amountExact: decimal(personal.paid),
        reclaimed: false
      });
    }
    return owned.sort((a, b) => a.day - b.day);
  }

  async function connect(chosen) {
    const next = chosen || ethereum || globalThis.ethereum;
    if (!next?.request) throw Error('Open a browser wallet to connect.');
    const accounts = await next.request({method: 'eth_requestAccounts'});
    const account = checkedAddress(accounts?.[0], 'wallet');
    const walletNetwork = Number(BigInt(await next.request({method: 'eth_chainId'})));
    detach();
    provider = next;
    wallet = account;
    walletChainId = walletNetwork;
    generation++;
    provider.on?.('accountsChanged', handleAccounts);
    provider.on?.('chainChanged', handleChain);
    provider.on?.('disconnect', handleDisconnect);
    notify('wallet');
    await refresh();
    return wallet;
  }
  async function switchNetwork() {
    if (!provider || !wallet) throw Error('Connect a wallet first.');
    const p = provider;
    await p.request({method: 'wallet_switchEthereumChain', params: [{chainId: toQuantity(chain)}]});
    if (p !== provider) throw Error('The wallet changed.');
    handleChain(await p.request({method: 'eth_chainId'}));
    if (walletChainId !== chain) throw Error('Switch your wallet to the calendar network.');
    await refresh();
    return walletChainId;
  }
  async function disconnect() {
    detach();
    clearWallet();
    notify('wallet');
    await refresh();
  }

  function exactContribution(day, word, amount) {
    if (typeof word !== 'string' || !/^[a-z]{1,20}$/.test(word) || word === 'pepe')
      throw Error('Choose one lowercase word of 1–20 letters other than pepe.');
    const d = door(day);
    if (d.status !== 'collecting' || d.contributed)
      throw Error('This wallet cannot contribute to this door now.');
    const due = parseEther(quoteAmount(amount, d.remainingExact));
    if (due !== parseEther(String(amount)))
      throw Error('The remaining amount changed. Review the exact contribution again.');
    return due;
  }

  function details(action, day, word, amount) {
    const d = door(day);
    if (action === 'approve' || action === 'contribute') {
      const due = exactContribution(day, word, amount);
      if (due === parseEther(d.remainingExact)) {
        if (!current.price)
          throw Error('The swarm order is unavailable. Refresh its price before funding this door.');
        if (current.price > TARGET)
          throw Error(
            'The live order price is ' + decimal(current.price) + ' IMD, above the 0.50 IMD budget.'
          );
      }
      if (current.balance < due) throw Error('Your IMD balance is below this contribution.');
      if (action === 'approve') return tc('approve', [c, due]);
      if (current.allowance !== due) throw Error('Approve this exact IMD amount before paying.');
      return cc('elf', [day, word, due]);
    }
    if (action === 'approveRetry' || action === 'retry') {
      if (!d.canRetry) throw Error('This order is not eligible for a retry.');
      if (!current.price || amount == null || parseEther(String(amount)) !== current.price)
        throw Error('The live retry price changed. Review the new price.');
      if (current.balance < current.price) throw Error('Your IMD balance is below the full retry price.');
      if (action === 'approveRetry') return tc('approve', [c, current.price]);
      if (current.allowance !== current.price)
        throw Error('Approve the exact live retry price before ordering.');
      return cc('retry', [day]);
    }
    if (action === 'mint' && d.canMint) return cc('take', [day]);
    if (action === 'reclaim' && d.canRefund) return cc('reclaim', [day]);
    throw Error(
      action === 'mint'
        ? 'The free mint is unavailable for this wallet.'
        : 'There is no refund available for this wallet.'
    );
  }

  async function assertWallet(p, account) {
    if (!p || !account || p !== provider || account !== wallet)
      throw Error('The wallet account changed. Connect the intended wallet.');
    const [id, accounts] = await Promise.all([
      p.request({method: 'eth_chainId'}),
      p.request({method: 'eth_accounts'})
    ]);
    if (Number(BigInt(id)) !== chain) throw Error('Switch the wallet to the calendar network.');
    if (p !== provider || account !== wallet || !accounts[0] || getAddress(accounts[0]) !== account)
      throw Error('The wallet account changed. Review the transaction again.');
  }

  async function withWriteLock(run) {
    const key = 'swarmvent:wallet:' + chain + ':' + c;
    if (activeWalletActions.has(key)) throw Error('Another wallet transaction is in progress.');
    activeWalletActions.add(key);
    try {
      const locks = globalThis.navigator?.locks;
      if (!locks?.request) return await run();
      return await locks.request(key, {mode: 'exclusive', ifAvailable: true}, (lock) => {
        if (!lock) throw Error('Another wallet transaction is in progress.');
        return run();
      });
    } finally {
      activeWalletActions.delete(key);
    }
  }

  function dismissPending(expectedHash) {
    return withWriteLock(async () => {
      const item = pending;
      if (!item || !isHash(expectedHash) || item.hash.toLowerCase() !== expectedHash.toLowerCase())
        throw Error('The tracked transaction hash changed.');
      if (!provider || wallet !== item.account || walletChainId !== chain)
        throw Error('Connect the submitting wallet account on the calendar network.');
      if (!canDismiss()) throw Error('The transaction is still being tracked. Check wallet activity first.');
      busy = true;
      const p = provider,
        epoch = generation;
      notify('pending');
      try {
        await assertWallet(p, item.account);
        const outcome = await transactionOutcome(item);
        if (outcome) {
          finish(item, outcome);
          await refresh({force: true, minBlock: outcome.block});
          return {...outcome, hash: item.hash};
        }
        if (
          epoch !== generation ||
          p !== provider ||
          item !== pending ||
          unseen?.hash !== item.hash ||
          unseen?.epoch !== epoch
        )
          throw Error('The transaction is visible or the wallet changed. Keep tracking it.');
        const shared = readPending();
        if (shared && shared.hash !== item.hash) throw Error('The tracked transaction hash changed.');
        setPending(null);
        return {status: 'dismissed', hash: item.hash};
      } finally {
        busy = false;
        notify('pending');
      }
    });
  }

  async function submit(action, day, word, amount) {
    if (!alive || !wallet || !provider) throw Error('Connect your wallet first.');
    if (busy || pending || readPending()) throw Error('Another wallet transaction is pending.');
    busy = true;
    const account = wallet,
      p = provider;
    setPending({action, day, account, stage: 'signature'});
    let submitted = false;
    try {
      await Promise.all([assertWallet(p, account), rpc('eth_chainId')]);
      await refresh({force: true});
      if (current.account !== account)
        throw Error('The wallet account changed. Review the transaction again.');
      const operation = details(action, day, word, amount);
      const tx = {to: operation.target, from: account, data: operation.data};
      const result = await rpc('eth_call', [tx, 'latest']);
      if (operation.name === 'approve' && !TOKEN.decodeFunctionResult('approve', result)[0])
        throw Error('The IMD token declined the approval.');
      if (operation.name === 'elf') {
        const estimate = BigInt(await rpc('eth_estimateGas', [tx]));
        if (estimate <= 0n) throw Error('The RPC could not estimate the elf payment gas.');
        const padded = (estimate * 125n + 99n) / 100n;
        tx.gas = toQuantity(padded > ELF_ORDER_GAS ? padded : ELF_ORDER_GAS);
      }
      await assertWallet(p, account);
      const hash = await p.request({
        method: 'eth_sendTransaction',
        params: [{...tx, chainId: toQuantity(chain)}]
      });
      if (!isHash(hash) || hash.toLowerCase() === ZeroHash)
        throw Error('Wallet returned no usable transaction hash. Inspect wallet activity before retrying.');
      const item = {action, day, account, hash, stage: 'confirming'};
      submitted = true;
      setPending(item);
      const started = Date.now();
      while (alive) {
        const outcome = await transactionOutcome(item);
        if (outcome) {
          if (outcome.status !== 'confirmed') {
            finish(item, outcome);
            throw Error(
              outcome.status === 'reverted'
                ? 'Transaction reverted onchain.'
                : 'Transaction was replaced in your wallet. Review calendar state.'
            );
          }
          try {
            await refresh({force: true, minBlock: outcome.block});
          } catch (e) {
            lastError = e.message;
          }
          finish(item, outcome);
          return {...outcome, hash};
        }
        if (Date.now() - started >= 120000) break;
        await sleep(chain === 31337 ? 200 : 3000);
      }
      throw Error('Transaction submitted. Its receipt will be checked on refresh.');
    } catch (e) {
      if (!submitted && (e.code === 4001 || e.code === 'ACTION_REJECTED'))
        throw Error('Wallet request declined.');
      if (submitted && pending?.hash)
        throw Error('Transaction submitted. Check its receipt before sending another request.');
      throw e;
    } finally {
      busy = false;
      if (!submitted) setPending(null);
      else notify('pending');
    }
  }
  const write = (action, day, word, amount) => withWriteLock(() => submit(action, day, word, amount));
  function canPay(day, amount, word) {
    if (!wallet || current.account !== wallet) return false;
    try {
      const due = exactContribution(day, word || 'fir', amount);
      const doorState = door(day);
      return (
        current.allowance === due &&
        (!doorState.fillPriceBlocked || due < parseEther(doorState.remainingExact))
      );
    } catch {
      return false;
    }
  }
  function destroy() {
    alive = false;
    detach();
    generation++;
  }

  await refresh();
  ready = true;
  return {
    scenario: 'live',
    chainId: chain,
    deployedAt: asDate(creation.time),
    get snapshotBlock() {
      const {number, hash} = current.head;
      return {number, hash};
    },
    contractAddress: c,
    historySnapshot,
    nowMs,
    today,
    door,
    holdings,
    refresh,
    connect,
    disconnect,
    switchNetwork,
    destroy,
    canPay,
    get wallet() {
      return wallet;
    },
    get walletChainId() {
      return walletChainId;
    },
    get pending() {
      return pending;
    },
    get canDismissPending() {
      return canDismiss();
    },
    dismissPending,
    get error() {
      return lastError;
    },
    get lastTransaction() {
      return lastTransaction;
    },
    allowance: () => Number(decimal(current.account === wallet ? current.allowance : 0n)),
    approve: (day, word, amount) => write('approve', day, word, amount),
    contribute: (day, word, amount) => write('contribute', day, word, amount),
    mint: (day) => write('mint', day),
    reclaim: (day) => write('reclaim', day),
    approveRetry: (day, price) => write('approveRetry', day, null, price),
    retry: (day, price) => write('retry', day, null, price)
  };
}
