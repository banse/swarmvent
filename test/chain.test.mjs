import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {
  Interface,
  ZeroHash,
  encodeBytes32String,
  parseEther,
  toBeHex,
  toQuantity
} from '../web/assets/ethers.mjs';
import {createChainCalendar} from '../web/chain.mjs';
import {inspectCalendar} from '../scripts/check-live.mjs';

const abi = JSON.parse(await readFile(new URL('../web/assets/swarmvent-abi.json', import.meta.url)));
const calendar = new Interface(abi);
const token = new Interface([
  'function decimals() view returns(uint8)',
  'function balanceOf(address) view returns(uint256)',
  'function allowance(address,address) view returns(uint256)',
  'function approve(address,uint256) returns(bool)'
]);
const multi = new Interface([
  'function aggregate3((address target,bool allowFailure,bytes callData)[]) payable returns((bool success,bytes returnData)[])'
]);
const address = (n) => toBeHex(n, 20);
const [contract, imd, intake, multicall, alice, bob] = [100, 101, 102, 103, 104, 105].map(address);
const config = {
  chainId: 31337,
  contractAddress: contract,
  deploymentBlock: 0,
  rpcUrls: ['http://127.0.0.1:8545'],
  multicallAddress: multicall,
  imdAddress: imd,
  intakeAddress: intake
};
const start = Date.UTC(2026, 11, 1) / 1000;
const hash = (n) => toBeHex(n, 32);

function environment() {
  const state = {
    block: 5,
    time: start + 30,
    who: alice,
    chain: 31337,
    price: '0.5',
    allowance: 0n,
    paid: 0n,
    minted: false,
    reclaimed: false,
    owner: null,
    doors: new Map(),
    logs: [],
    requests: [],
    writes: [],
    receipts: new Map(),
    walletTransactions: new Map(),
    walletReceipts: new Map(),
    publicTransactions: new Map(),
    accountNonce: 0,
    decimals: 18
  };
  const events = new Map();
  function emit(name, args) {
    const encoded = calendar.encodeEventLog(calendar.getEvent(name), args);
    state.logs.push({
      address: contract,
      ...encoded,
      blockNumber: toQuantity(state.block),
      blockHash: hash(state.block),
      transactionHash: hash(state.block + 1000),
      logIndex: toQuantity(state.logs.length)
    });
  }
  function tuple(day) {
    const d = state.doors.get(day) || {};
    const words = d.words || [];
    return [
      d.status || 0,
      words.length,
      d.failureStatus || 0,
      d.orders || 0,
      d.ordered || d.requested || 0,
      d.requested || 0,
      d.delivered || 0,
      parseEther(d.raised || '0'),
      d.request || ZeroHash,
      d.resultHash || ZeroHash,
      d.failureReason || ZeroHash,
      d.uri || '',
      [...words, ...Array(5 - words.length).fill('')]
    ];
  }
  function call(to, data) {
    const iface = to.toLowerCase() === imd ? token : calendar;
    const {name, args} = iface.parseTransaction({data});
    const same = (a) => a?.toLowerCase() === alice;
    let value;
    switch (name) {
      case 'name':
        value = 'Swarmvent Calendar';
        break;
      case 'symbol':
        value = 'SWARMVENT';
        break;
      case 'DOORS':
        value = 24;
        break;
      case 'START':
        value = start;
        break;
      case 'DOOR_LENGTH':
        value = 86400;
        break;
      case 'RETRY_AFTER':
        value = state.retryAfter ?? 172800;
        break;
      case 'THRESHOLD':
        value = parseEther('0.5');
        break;
      case 'MIN_PAYMENT':
        value = parseEther('0.1');
        break;
      case 'supportsInterface':
        value = true;
        break;
      case 'imd':
        value = imd;
        break;
      case 'intake':
        value = intake;
        break;
      case 'action':
        value = encodeBytes32String('job.open@job-1');
        break;
      case 'decimals':
        value = state.decimals;
        break;
      case 'doorInfo':
        value = tuple(Number(args[0]));
        break;
      case 'canRetry': {
        const d = state.doors.get(Number(args[0])) || {};
        value = d.canRetry ?? (d.status === 2 || (d.status === 1 && state.time >= d.requested + 172800));
        break;
      }
      case 'reopened':
        value = !!state.doors.get(Number(args[0]))?.reopened;
        break;
      case 'skippedWords':
        value = state.doors.get(Number(args[0]))?.mask || 0;
        break;
      case 'retryPrice':
        value = parseEther(state.price);
        break;
      case 'allowance':
        value = state.allowance;
        break;
      case 'balanceOf':
        if (iface === token) value = parseEther('5');
        else if (state.nftOwners)
          value = [...state.nftOwners.values()].filter((owner) => owner === args[0].toLowerCase()).length;
        else value = Number(args[0].toLowerCase() === state.owner);
        break;
      case 'paidBy':
        value = Number(args[0]) === 1 && same(args[1]) ? state.paid : 0;
        break;
      case 'hasTaken':
        value = Number(args[0]) === 1 && same(args[1]) && state.minted;
        break;
      case 'hasReclaimed':
        value = Number(args[0]) === 1 && same(args[1]) && state.reclaimed;
        break;
      case 'totalSupply':
        value = state.nftOwners?.size ?? state.supply ?? (state.owner ? 1 : 0);
        break;
      case 'ownerOf':
        value = state.nftOwners?.get(Number(args[0])) ?? state.owner;
        break;
      case 'tokenDoor':
        return iface.encodeFunctionResult(name, [1, state.nftOwners ? Number(args[0]) : (state.slot ?? 1)]);
      case 'approve':
        value = true;
        break;
      case 'retry':
        value = hash(59);
        break;
      case 'elf':
      case 'take':
      case 'reclaim':
        value = 1;
        break;
      default:
        throw Error('Unexpected selector: ' + name);
    }
    return iface.encodeFunctionResult(name, [value]);
  }
  const fetchImpl = async (_url, {body}) => {
    const {method, params, id} = JSON.parse(body);
    state.requests.push([method, params]);
    let result;
    if (method === 'eth_chainId') result = '0x7a69';
    else if (method === 'eth_getCode') result = '0x6000';
    else if (method === 'eth_getBlockByNumber') {
      const num = params[0] === 'latest' ? state.block : Number(BigInt(params[0]));
      result = {
        number: toQuantity(num),
        hash: state.blockHashes?.get(num) || hash(num),
        timestamp: toQuantity(state.time - (state.block - num) * 12),
        transactions: params[1] ? state.fullBlocks?.get(num) || [] : state.blockTransactions || []
      };
      if (params[0] === 'latest' && state.slowHead) {
        const gate = state.slowHead;
        state.slowHead = null;
        gate.enter();
        await gate.pause;
      }
    } else if (method === 'eth_estimateGas') result = toQuantity(state.gasEstimate ?? 280000);
    else if (method === 'eth_call') {
      const {to, data} = params[0];
      if (to.toLowerCase() === multicall) {
        const [calls] = multi.decodeFunctionData('aggregate3', data);
        result = multi.encodeFunctionResult('aggregate3', [
          calls.map(([target, , payload]) => [true, call(target, payload)])
        ]);
      } else result = call(to, data);
    } else if (method === 'eth_getLogs') {
      const [f] = params;
      result = state.logs.filter(
        (l) =>
          BigInt(l.blockNumber) >= BigInt(f.fromBlock) &&
          BigInt(l.blockNumber) <= BigInt(f.toBlock) &&
          f.topics.every(
            (t, i) =>
              t === null ||
              (Array.isArray(t) ? t.includes(l.topics[i]) : l.topics[i]?.toLowerCase() === t.toLowerCase())
          )
      );
    } else if (method === 'eth_getTransactionReceipt') result = state.receipts.get(params[0]) || null;
    else if (method === 'eth_getTransactionByHash') result = state.publicTransactions.get(params[0]) || null;
    else if (method === 'eth_getTransactionCount')
      result = toQuantity(
        params[1] !== 'latest' && Number(BigInt(params[1])) < (state.consumedAt ?? 0)
          ? Math.max(0, state.accountNonce - 1)
          : state.accountNonce
      );
    else throw Error('Unexpected RPC: ' + method);
    return {ok: true, json: async () => ({jsonrpc: '2.0', id, result})};
  };
  const ethereum = {
    on(event, fn) {
      events.set(event, fn);
    },
    removeListener(event) {
      events.delete(event);
    },
    async request({method, params}) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [state.who];
      if (method === 'eth_chainId') return toQuantity(state.chain);
      if (method === 'eth_getTransactionByHash') return state.walletTransactions.get(params[0]) || null;
      if (method === 'eth_getTransactionReceipt') {
        if (state.unsupportedWalletReceipts) throw Error('Wallet receipt lookup unavailable.');
        return state.walletReceipts.get(params[0]) || null;
      }
      if (method === 'wallet_switchEthereumChain') {
        state.chain = Number(BigInt(params[0].chainId));
        events.get('chainChanged')?.(params[0].chainId);
        return null;
      }
      if (method === 'eth_sendTransaction') {
        const tx = params[0];
        state.writes.push(tx);
        const id = hash(800 + state.writes.length);
        state.onSend?.();
        if (state.holdTx) await state.holdTx;
        state.block++;
        state.time += 12;
        if (tx.to.toLowerCase() === imd) state.allowance = token.decodeFunctionData('approve', tx.data)[1];
        state.receipts.set(id, {
          status: state.revert ? '0x0' : '0x1',
          blockNumber: toQuantity(state.block),
          blockHash: hash(state.block),
          transactionHash: id
        });
        return id;
      }
      throw Error('Unexpected wallet method: ' + method);
    }
  };
  return {
    state,
    emit,
    ethereum,
    open: (options = {}) => createChainCalendar({config, abi, ethereum, fetchImpl, storage: null, ...options})
  };
}

test('read-only startup uses pinned multicalls and rejects a mismatched token', async () => {
  const {open, state} = environment();
  const model = await open();
  assert.equal(model.wallet, null);
  assert.equal(model.today(), 1);
  assert.equal(model.door(1).status, 'collecting');
  const batches = state.requests.filter(([m, p]) => m === 'eth_call' && p[0].to.toLowerCase() === multicall);
  assert.ok(batches.length);
  assert.ok(batches.every(([, p]) => p[1] === '0x5'));
  assert.equal(model.door(2).status, 'upcoming');
  assert.equal(state.writes.length, 0);
  model.destroy();
  state.decimals = 6;
  await assert.rejects(open(), /decimal/i);
});

test('the smoke report identifies the confirmed door snapshot even after the RPC head advances', async () => {
  const {open, state} = environment();
  const model = await open({now: () => 0});
  const {shutters} = JSON.parse(await readFile(new URL('../web/assets/doors.json', import.meta.url)));
  const expected = {number: state.block, hash: hash(state.block)};
  const reads = state.requests.length;
  state.block++;
  try {
    const report = await inspectCalendar(model, shutters);
    assert.deepEqual(report.snapshotBlock, expected);
    const copy = model.snapshotBlock;
    copy.number = 999;
    copy.hash = hash(999);
    assert.deepEqual(model.snapshotBlock, expected);
    assert.equal(state.requests.length, reads);
    await model.refresh();
    assert.deepEqual(model.snapshotBlock, {number: state.block, hash: hash(state.block)});
  } finally {
    model.destroy();
  }
});

test('actual transferred token and original payer refund rights stay independent', async () => {
  const {open, state, emit} = environment();
  state.time = start + 2 * 86400;
  state.owner = bob;
  state.paid = parseEther('0.15');
  state.doors.set(1, {raised: '0.15', words: ['spruce']});
  emit('Elfed', [1, 1, alice, 1, 'spruce', state.paid]);
  emit('Transfer', [alice, bob, 1]);
  const model = await open();
  await model.connect();
  assert.equal(model.door(1).canRefund, true);
  assert.equal(model.door(1).myWord, 'spruce');
  assert.equal(model.door(1).usedWords, null);
  assert.deepEqual(
    model.holdings().map((i) => [i.kind, i.owned]),
    [['claim', false]]
  );
  await model.disconnect();
  state.who = bob;
  await model.connect();
  assert.equal(model.door(1).canRefund, false);
  assert.deepEqual(
    model.holdings().map((i) => [i.kind, i.owned, i.tokenId, i.word]),
    [['elfed', true, '1', 'spruce']]
  );
  model.destroy();
});

test('approval locks pending action and uses the exact onchain allowance', async () => {
  const {open, state} = environment();
  const model = await open();
  await model.connect();
  let unlock;
  state.holdTx = new Promise((res) => {
    unlock = res;
  });
  const first = model.approve(1, 'fir', '0.100000000000000001');
  await assert.rejects(model.approve(1, 'fir', '0.10'), /pending|progress|waiting|another/i);
  unlock();
  await first;
  const args = token.decodeFunctionData('approve', state.writes[0].data);
  assert.equal(args[0].toLowerCase(), contract);
  assert.equal(args[1], 100000000000000001n);
  assert.equal(model.canPay(1, '0.100000000000000001', 'fir'), true);
  assert.equal(model.canPay(1, '0.10', 'fir'), false);
  state.chain = 1;
  await assert.rejects(model.contribute(1, 'fir', '0.100000000000000001'), /network|chain/i);
  assert.equal(state.writes.length, 1);
  model.destroy();
});

test('failed retry requires the reviewed current full price and successful receipt', async () => {
  const {open, state, emit} = environment();
  state.doors.set(1, {
    status: 2,
    raised: '0.5',
    words: ['fir'],
    orders: 1,
    requested: start + 5,
    request: hash(5)
  });
  emit('Elfed', [1, 1, bob, 1, 'fir', parseEther('0.5')]);
  emit('DoorOrdered', [1, hash(5), bob, parseEther('0.5'), 1]);
  const model = await open();
  await model.connect();
  assert.equal(model.door(1).status, 'failed');
  assert.equal(model.door(1).canRetry, true);
  assert.equal(model.door(1).retryPriceExact, '0.5');
  state.block++;
  state.price = '0.73';
  await assert.rejects(model.approveRetry(1, '0.5'), /price|changed/i);
  assert.equal(state.writes.length, 0);
  await model.approveRetry(1, '0.73');
  assert.equal(model.door(1).canPayRetry, true);
  state.revert = true;
  await assert.rejects(model.retry(1, '0.73'), /revert|failed/i);
  assert.equal(model.pending, null);
  assert.equal(state.writes.length, 2);
  model.destroy();
});

test('a public returned ribbon requires the confirmed sum of all payer refunds', async () => {
  const {open, state, emit} = environment();
  state.time = start + 2 * 86400;
  state.owner = bob;
  state.paid = parseEther('0.15');
  state.doors.set(1, {raised: '0.15', words: ['spruce']});
  emit('Elfed', [1, 1, alice, 1, 'spruce', state.paid]);
  const model = await open();
  assert.equal(model.door(1).allRefunded, false);
  assert.equal(model.door(1).refundedExact, '0');
  await model.connect();
  assert.equal(model.door(1).ownsContribution, false);
  state.reclaimed = true;
  state.block++;
  await model.refresh();
  assert.equal(model.door(1).allRefunded, true);
  assert.equal(model.door(1).refundedExact, '0.15');
  await model.disconnect();
  assert.equal(model.door(1).allRefunded, true);
  model.destroy();
});

test('media fallback recovers the matching latest retry transaction using DoorOrdered', async () => {
  const {open, state, emit} = environment();
  const id = hash(53);
  state.doors.set(1, {
    status: 3,
    raised: '0.5',
    words: ['fir'],
    orders: 2,
    requested: state.time,
    delivered: state.time,
    request: id,
    uri: 'ipfs://test/result.json'
  });
  emit('Elfed', [1, 1, bob, 1, 'fir', parseEther('0.5')]);
  emit('DoorOrdered', [1, hash(52), bob, parseEther('0.5'), 1]);
  emit('DoorOrdered', [1, id, alice, parseEther('0.35'), 2]);
  const model = await open();
  assert.equal(model.door(1).tokenId, '1');
  assert.equal(model.door(1).resultUri, 'ipfs://test/result.json');
  assert.equal(await model.door(1).getOrderingTx(), hash(1005));
  const reads = state.requests.length;
  assert.equal(await model.door(1).getOrderingTx(), hash(1005));
  assert.equal(state.requests.length, reads);
  model.destroy();
});

test('a submitted transaction resumes from a stored hash without asking for a new signature', async () => {
  const {open, state} = environment();
  const store = new Map();
  const storage = {
    getItem: (key) => store.get(key),
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key)
  };
  const entry = {stage: 'confirming', day: 1, hash: hash(460), action: 'approve', account: alice};
  store.set('swarmvent:transaction:31337:' + address(100), JSON.stringify(entry));
  const model = await open({storage});
  assert.equal(model.pending.hash, entry.hash);
  await model.connect();
  await assert.rejects(model.approve(1, 'fir', '0.10'), /pending/);
  state.receipts.set(entry.hash, {transactionHash: entry.hash, status: '0x1', blockNumber: '0x5'});
  await model.refresh();
  assert.equal(model.pending, null);
  assert.equal(model.lastTransaction.status, 'confirmed');
  assert.equal(state.writes.length, 0);
  assert.equal(storage.getItem('swarmvent:transaction:31337:' + contract), undefined);
  model.destroy();
  const next = await open({storage});
  assert.deepEqual(next.lastTransaction, {
    status: 'confirmed',
    action: 'approve',
    day: 1,
    hash: entry.hash,
    account: alice,
    block: 5
  });
  next.destroy();
});

test('a tab open before another wallet submission starts tracking the shared receipt', async () => {
  const {open, state} = environment();
  const store = new Map();
  const storage = {
    getItem: (key) => store.get(key),
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key)
  };
  const model = await open({storage});
  const entry = {stage: 'confirming', day: 2, hash: hash(744), action: 'reclaim', account: alice};
  store.set('swarmvent:transaction:31337:' + address(100), JSON.stringify(entry));
  await model.refresh();
  assert.equal(model.pending?.hash, entry.hash);
  state.receipts.set(entry.hash, {transactionHash: entry.hash, status: '0x1', blockNumber: '0x5'});
  await model.refresh();
  assert.equal(model.pending, null);
  assert.equal(model.lastTransaction.action, 'reclaim');
  model.destroy();
});

test('a last contribution blocks an approval if the swarm price exceeds its budget', async () => {
  const {open, state} = environment();
  state.price = '0.65';
  const model = await open();
  await model.connect();
  await assert.rejects(model.approve(1, 'fir', '0.5'), /price|budget/i);
  assert.equal(state.writes.length, 0);
  model.destroy();
});

test('completed wallet receipts survive reload, validate stored fields and never trigger writes', async () => {
  const {open, state} = environment();
  const store = new Map();
  const storage = {
    getItem: (key) => store.get(key),
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key)
  };
  const model = await open({storage});
  await model.connect();
  await model.approve(1, 'snow', '0.10');
  model.destroy();
  const key = 'swarmvent:receipt:31337:' + contract;
  const saved = JSON.parse(store.get(key));
  assert.deepEqual(saved, {
    status: 'confirmed',
    action: 'approve',
    day: 1,
    hash: hash(801),
    account: alice,
    block: 6
  });
  for (const [override, valid] of [
    [{day: 25}, false],
    [{account: 'invalid'}, false],
    [{status: 'pending'}, false],
    [{action: 'anything'}, false],
    [{hash: '7'}, false],
    [{block: -1}, false],
    [{block: '6'}, false],
    [{status: 'reverted', unexpected: 'ignore this'}, true],
    [{status: 'replaced', block: undefined}, true]
  ]) {
    storage.setItem(key, JSON.stringify({...saved, ...override}));
    const reopened = await open({storage});
    if (!valid) assert.equal(reopened.lastTransaction, null);
    else {
      assert.equal(reopened.lastTransaction.status, override.status);
      assert.equal('unexpected' in reopened.lastTransaction, false);
    }
    reopened.destroy();
  }
  assert.equal(state.writes.length, 1);
});

test('minimum receipt block remains enforced when an older refresh is already in flight', async () => {
  const {open, state} = environment();
  const model = await open({now: () => 0});
  const old = model.nowMs();
  let resume, enter;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  state.slowHead = {
    enter,
    pause: new Promise((resolve) => {
      resume = resolve;
    })
  };
  const earlier = model.refresh();
  await entered;
  state.block++;
  state.time += 12;
  const receiptRead = model.refresh({minBlock: state.block});
  resume();
  await Promise.all([earlier, receiptRead]);
  assert.equal(model.nowMs(), old + 12_000);
  model.destroy();
});

test('large collections use indexed incoming transfers and verify ownership of free mints', async () => {
  const {open, state, emit} = environment();
  state.supply = 200;
  state.slot = 0;
  state.owner = bob;
  state.minted = true;
  state.time = start + 60;
  emit('Taken', [1, alice, 153]);
  emit('Transfer', [alice, bob, 153]);
  const model = await open();
  await model.connect();
  assert.equal(model.door(1).minted, true);
  assert.equal(model.door(1).ownsMint, false);
  assert.deepEqual(model.holdings(), []);
  await model.disconnect();
  state.who = bob;
  await model.connect();
  assert.equal(model.door(1).minted, false);
  assert.deepEqual(
    model.holdings().map((i) => [i.kind, i.tokenId, i.owned]),
    [['minted', '153', true]]
  );
  state.block++;
  state.time += 12;
  state.owner = alice;
  emit('Transfer', [bob, alice, 153]);
  await model.refresh();
  assert.deepEqual(model.holdings(), []);
  await model.disconnect();
  state.who = alice;
  await model.connect();
  assert.equal(model.door(1).ownsMint, true);
  assert.equal(model.holdings()[0].tokenId, '153');
  model.destroy();
});

function pendingFixture() {
  const env = environment();
  const entry = {stage: 'confirming', day: 1, hash: hash(552), action: 'contribute', account: alice};
  const store = new Map([['swarmvent:transaction:31337:' + contract, JSON.stringify(entry)]]);
  const storage = {
    getItem: (key) => store.get(key),
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key)
  };
  return {...env, entry, storage};
}

test('explicit tracking recovery rechecks both RPCs, signer and hash without resubmitting', async () => {
  const {open, state, entry, storage} = pendingFixture();
  const model = await open({storage});
  assert.equal(model.canDismissPending, false);
  await model.connect();
  assert.equal(model.canDismissPending, true);
  state.walletTransactions.set(entry.hash, {hash: entry.hash, from: alice, nonce: '0x2'});
  await assert.rejects(model.dismissPending(entry.hash), /visible|tracking|pending/i);
  assert.equal(model.canDismissPending, false);
  assert.equal(model.pending.hash, entry.hash);
  state.walletTransactions.clear();
  await model.refresh();
  assert.equal(model.canDismissPending, true);
  await assert.rejects(model.dismissPending(hash(333)), /hash|changed/i);
  await model.disconnect();
  state.who = bob;
  await model.connect();
  assert.equal(model.canDismissPending, false);
  await assert.rejects(model.dismissPending(entry.hash), /wallet|account/i);
  await model.disconnect();
  state.who = alice;
  await model.connect();
  state.publicTransactions.set(entry.hash, {hash: entry.hash, from: alice, nonce: '0x2'});
  await model.refresh();
  assert.equal(model.canDismissPending, false);
  state.publicTransactions.clear();
  await model.refresh();
  assert.equal(model.canDismissPending, true);
  const result = await model.dismissPending(entry.hash);
  assert.equal(result.status, 'dismissed');
  assert.equal(model.pending, null);
  assert.equal(model.lastTransaction, null);
  assert.equal(state.writes.length, 0);
  model.destroy();
});

test('a wallet-only transaction nonce recovers a subsequently replaced public hash', async () => {
  const {open, state, entry, storage} = pendingFixture();
  state.unsupportedWalletReceipts = true;
  state.accountNonce = 3;
  state.walletTransactions.set(entry.hash, {hash: entry.hash, from: alice, nonce: '0x3'});
  const model = await open({storage});
  await model.connect();
  assert.equal(model.pending.nonce, '0x3');
  assert.equal(model.canDismissPending, false);
  state.walletTransactions.clear();
  state.accountNonce = 4;
  state.consumedAt = 5;
  state.fullBlocks = new Map([[5, [{hash: hash(654), from: alice, nonce: '0x3'}]]]);
  await model.refresh();
  assert.equal(model.pending, null);
  assert.equal(model.lastTransaction.status, 'replaced');
  assert.equal(state.writes.length, 0);
  model.destroy();
});

test('an advanced account nonce cannot mark the original as replaced while its receipt is propagating', async () => {
  const {open, state, entry, storage} = pendingFixture();
  state.accountNonce = 3;
  const original = {hash: entry.hash, from: alice, nonce: '0x3'};
  state.publicTransactions.set(entry.hash, original);
  const model = await open({storage});
  await model.connect();
  state.accountNonce = 4;
  state.consumedAt = 5;
  state.fullBlocks = new Map([[5, [original]]]);
  await model.refresh();
  assert.equal(model.pending.hash, entry.hash);
  state.publicTransactions.clear();
  await model.refresh();
  assert.equal(model.pending.hash, entry.hash);
  assert.equal(model.canDismissPending, false);
  state.receipts.set(entry.hash, {
    transactionHash: entry.hash,
    status: '0x1',
    blockNumber: '0x5',
    blockHash: hash(5)
  });
  await model.refresh();
  assert.equal(model.lastTransaction.status, 'confirmed');
  model.destroy();
});

test('wallet receipt fallback requires the same block and transaction in the public chain', async () => {
  const {open, state, entry, storage} = pendingFixture();
  state.walletReceipts.set(entry.hash, {
    transactionHash: entry.hash,
    status: '0x1',
    blockNumber: '0x5',
    blockHash: hash(5)
  });
  const model = await open({storage});
  await model.connect();
  assert.equal(model.pending.hash, entry.hash);
  assert.equal(model.canDismissPending, false);
  state.blockTransactions = [entry.hash];
  await model.refresh();
  assert.equal(model.lastTransaction.status, 'confirmed');
  assert.equal(model.lastTransaction.block, 5);
  assert.equal(model.pending, null);
  assert.equal(state.writes.length, 0);
  model.destroy();
});

test('two open calendar sessions cannot request simultaneous wallet signatures', async () => {
  const {open, state} = environment();
  const first = await open();
  const second = await open();
  await first.connect();
  await second.connect();
  let resume;
  state.holdTx = new Promise((resolve) => {
    resume = resolve;
  });
  const signed = new Promise((resolve) => {
    state.onSend = resolve;
  });
  const a = first.approve(1, 'fir', '0.1');
  await signed;
  const b = second.approve(1, 'snow', '0.1').catch((e) => e);
  await new Promise(setImmediate);
  resume();
  await a;
  assert.match((await b).message, /pending|progress/);
  assert.equal(state.writes.length, 1);
  first.destroy();
  second.destroy();
});

test('48-hour deployment and immediate unanswered completion are independently read from the contract', async () => {
  const {open, state, emit} = environment();
  const d = {status: 1, raised: '0.5', words: ['fir'], orders: 1, requested: start + 10, request: hash(50)};
  state.doors.set(1, d);
  emit('Elfed', [1, 1, bob, 1, 'fir', parseEther('0.5')]);
  emit('DoorOrdered', [1, d.request, bob, parseEther('0.5'), 1]);
  state.time = d.requested + 86401;
  let wall = 0;
  const model = await open({now: () => wall});
  assert.equal(model.door(1).canRetry, false);
  assert.equal(model.door(1).retryAt, (d.requested + 172800) * 1000);
  assert.equal(model.deployedAt, (state.time - 60) * 1000);
  assert.equal(model.door(1).opensAt, start * 1000);
  d.canRetry = true;
  state.block++;
  state.time += 12;
  await model.refresh();
  assert.equal(model.door(1).canRetry, true);
  assert.equal(model.door(1).retryAt, model.nowMs());
  const eligibleSince = model.door(1).retryAt;
  wall += 5_000;
  assert.equal(model.door(1).retryAt, eligibleSince);
  state.block++;
  state.time += 12;
  await model.refresh();
  assert.equal(model.door(1).retryAt, eligibleSince);
  state.retryAfter = 86400;
  await assert.rejects(open(), /season|contract|retry/i);
  model.destroy();
});

test('refusals compare the words used at ordering with the current skip mask and retain NFT words', async () => {
  const {open, state, emit} = environment();
  const d = {
    status: 2,
    failureStatus: 1,
    failureReason: encodeBytes32String('body_refused'),
    raised: '0.5',
    words: ['fir', 'frost'],
    orders: 1,
    requested: start + 10,
    request: hash(50)
  };
  state.doors.set(1, d);
  emit('Elfed', [1, 1, bob, 1, 'fir', parseEther('0.25')]);
  emit('Elfed', [1, 2, alice, 2, 'frost', parseEther('0.25')]);
  emit('DoorOrdered', [1, d.request, alice, parseEther('0.5'), 1]);
  emit('DoorFailed', [1, d.request, 1, d.failureReason]);
  const model = await open();
  assert.equal(model.door(1).failureReason, 'body_refused');
  assert.equal(model.door(1).unchangedRefusal, true);
  state.block++;
  d.mask = 2;
  emit('WordSkipped', [1, 2]);
  await model.refresh();
  const after = model.door(1);
  assert.deepEqual(after.words, ['fir', 'frost']);
  assert.deepEqual(after.retryWords, ['fir']);
  assert.deepEqual(after.skippedSlots, [2]);
  assert.equal(after.unchangedRefusal, false);
  state.block++;
  d.request = hash(51);
  d.orders = 2;
  emit('DoorOrdered', [1, d.request, bob, parseEther('0.5'), 2]);
  emit('DoorFailed', [1, d.request, 1, d.failureReason]);
  await model.refresh();
  assert.equal(model.door(1).unchangedRefusal, true);
  d.failureStatus = 2;
  d.failureReason = encodeBytes32String('reopened');
  d.uri = 'ipfs://old/result.json';
  d.reopened = true;
  state.block++;
  await model.refresh();
  assert.equal(model.door(1).reopened, true);
  assert.equal(model.door(1).failureReason, 'reopened');
  assert.equal(model.door(1).artwork, null);
  assert.equal(model.door(1).canMint, false);
  d.failureReason = encodeBytes32String('bad result uri');
  state.block++;
  await model.refresh();
  assert.equal(model.door(1).failureReason, 'bad result uri');
  model.destroy();
});

test('owner media is recovered on cold load and owner corrections invalidate a cached delivered door on reorg', async () => {
  const {open, state, emit} = environment();
  const calls = [];
  const d = {
    status: 3,
    raised: '0.5',
    words: ['fir'],
    orders: 1,
    requested: start + 10,
    delivered: start + 20,
    request: hash(50),
    uri: ''
  };
  state.doors.set(6, d);
  emit('Elfed', [6, 1, bob, 1, 'fir', parseEther('0.5')]);
  emit('DoorOrdered', [6, d.request, bob, parseEther('0.5'), 1]);
  state.block++;
  emit('DoorMediaSet', [6, 'ipfs://owner-one/poster.png', 'ipfs://owner-one/video.mp4']);
  const model = await open({
    artworkFor: (record) => {
      calls.push(record.ownerMedia);
      return record.ownerMedia;
    }
  });
  assert.deepEqual(model.door(6).artwork, {
    image: 'ipfs://owner-one/poster.png',
    animation: 'ipfs://owner-one/video.mp4'
  });
  state.logs.pop();
  state.blockHashes = new Map([[state.block, hash(555)]]);
  emit('DoorMediaSet', [6, 'https://files.test/p.jpg', 'https://files.test/f.mp4']);
  await model.refresh();
  assert.deepEqual(model.door(6).ownerMedia, {
    image: 'https://files.test/p.jpg',
    animation: 'https://files.test/f.mp4'
  });
  assert.equal(calls.length, 2);
  model.destroy();
});

function threeWordOrder() {
  const env = environment();
  const {state, emit} = env;
  const words = ['frost', 'spruce', 'lantern'];
  const row = {status: 1, mask: 0, raised: '0.5', words, orders: 1, requested: state.time, request: hash(71)};
  const contributors = [alice, bob, address(106)];
  state.nftOwners = new Map(contributors.map((payer, i) => [i + 1, payer]));
  state.paid = parseEther('0.1');
  state.doors.set(1, row);
  words.forEach((word, i) =>
    emit('Elfed', [1, i + 1, contributors[i], i + 1, word, parseEther(i === 0 ? '0.1' : '0.2')])
  );
  emit('DoorOrdered', [1, row.request, contributors[2], parseEther('0.5'), 1]);
  function nextBlock() {
    state.block++;
    state.time += 12;
  }
  return {...env, words, row, nextBlock};
}

test('a skip during an outstanding order changes future words, and each refusal follows the words of its own request', async () => {
  const {open, state, emit, row, words, nextBlock} = threeWordOrder();
  let model = await open();
  nextBlock();
  row.mask = 1;
  emit('WordSkipped', [1, 1]);
  await model.refresh();
  assert.equal(model.door(1).status, 'funded');
  assert.equal(model.door(1).canRetry, false);
  assert.deepEqual(model.door(1).skippedSlots, [1]);
  assert.deepEqual(model.door(1).usedWords, words);
  assert.deepEqual(model.door(1).retryWords, ['spruce', 'lantern']);

  model.destroy();
  model = await open();
  await model.connect();
  assert.deepEqual(model.door(1).words, words);
  assert.deepEqual(model.door(1).retryWords, ['spruce', 'lantern']);
  assert.equal(model.door(1).myWord, 'frost');
  assert.equal(model.holdings()[0].word, 'frost');

  nextBlock();
  row.status = 2;
  row.failureStatus = 1;
  row.failureReason = encodeBytes32String('body_refused');
  emit('DoorFailed', [1, row.request, 1, row.failureReason]);
  await model.refresh();
  assert.equal(model.door(1).canRetry, true);
  assert.equal(model.door(1).unchangedRefusal, false, 'the refused first order still contained frost');
  model.destroy();
  model = await open();
  assert.equal(model.door(1).unchangedRefusal, false);

  nextBlock();
  row.status = 1;
  row.orders = 2;
  row.request = hash(72);
  row.requested = state.time;
  emit('DoorOrdered', [1, row.request, address(107), parseEther('0.5'), 2]);
  nextBlock();
  row.status = 2;
  emit('DoorFailed', [1, row.request, 1, row.failureReason]);
  await model.refresh();
  assert.equal(model.door(1).unchangedRefusal, true, 'the second order used the current two words');
  model.destroy();
  model = await open();
  assert.equal(model.door(1).unchangedRefusal, true);

  nextBlock();
  row.mask = 5;
  emit('WordSkipped', [1, 3]);
  await model.refresh();
  assert.deepEqual(model.door(1).skippedSlots, [1, 3]);
  assert.deepEqual(model.door(1).usedWords, ['spruce', 'lantern']);
  assert.deepEqual(model.door(1).retryWords, ['spruce']);
  assert.equal(model.door(1).unchangedRefusal, false);
  assert.deepEqual(model.door(1).words, words);
  model.destroy();
  model = await open();
  assert.deepEqual(model.door(1).skippedSlots, [1, 3]);
  assert.equal(model.door(1).unchangedRefusal, false);
  model.destroy();
});

test('a delivered door preserves its artwork, free mint and paid NFT words after a skip, then reopens with the revised selection', async () => {
  const {open, state, emit, row, words, nextBlock} = threeWordOrder();
  nextBlock();
  row.status = 3;
  row.delivered = state.time;
  row.uri = 'ipfs://artifacts/result.json';
  row.resultHash = hash(48);
  emit('DoorDelivered', [1, row.request, row.resultHash, row.uri]);
  const artwork = {image: 'https://files.test/winter.png'};
  const options = {artworkFor: () => artwork};
  let model = await open(options);
  await model.connect();
  const originalOrder = await model.door(1).getOrderingTx();
  nextBlock();
  row.mask = 1;
  emit('WordSkipped', [1, 1]);
  await model.refresh();
  assert.equal(model.door(1).status, 'delivered');
  assert.equal(model.door(1).canRetry, false);
  assert.equal(model.door(1).canMint, true);
  assert.deepEqual(model.door(1).skippedSlots, [1]);
  assert.deepEqual(model.door(1).retryWords, ['spruce', 'lantern']);
  assert.deepEqual(model.door(1).artwork, artwork);
  assert.deepEqual(model.door(1).words, words);
  assert.equal(model.holdings()[0].word, 'frost');

  model.destroy();
  model = await open(options);
  await model.connect();
  assert.deepEqual(model.door(1).skippedSlots, [1]);
  assert.equal(model.door(1).resultUri, row.uri);
  assert.equal(model.door(1).resultHash, row.resultHash);
  assert.equal(await model.door(1).getOrderingTx(), originalOrder);
  assert.equal(model.door(1).myWord, 'frost');
  nextBlock();
  row.reopened = true;
  row.status = 2;
  row.failureStatus = 2;
  row.failureReason = encodeBytes32String('reopened');
  emit('DoorFailed', [1, row.request, 2, row.failureReason]);
  await model.refresh();
  assert.equal(model.door(1).canRetry, true);
  assert.equal(model.door(1).canMint, false);
  assert.deepEqual(model.door(1).retryWords, ['spruce', 'lantern']);

  nextBlock();
  row.requested = state.time;
  row.request = hash(73);
  row.orders = 2;
  row.status = 1;
  emit('DoorOrdered', [1, row.request, address(107), parseEther('0.5'), 2]);
  nextBlock();
  row.status = 2;
  row.failureStatus = 1;
  row.failureReason = encodeBytes32String('body_refused');
  emit('DoorFailed', [1, row.request, 1, row.failureReason]);
  await model.refresh();
  assert.equal(model.door(1).unchangedRefusal, true, 'the reopened order already excluded frost');
  assert.equal(model.holdings()[0].word, 'frost');
  model.destroy();
});

test('failure reasons display complete printable UTF-8 and retain binary bytes32 values verbatim', async () => {
  const {open, state, emit} = environment();
  const packed = (text) => '0x' + Buffer.from(text, 'utf8').toString('hex').padEnd(64, '0');
  const d = {
    status: 2,
    failureStatus: 2,
    raised: '0.5',
    words: ['fir'],
    orders: 1,
    requested: start + 10,
    request: hash(50)
  };
  state.doors.set(1, d);
  emit('Elfed', [1, 1, bob, 1, 'fir', parseEther('0.5')]);
  emit('DoorOrdered', [1, d.request, bob, parseEther('0.5'), 1]);
  const model = await open();
  for (const [bytes, expected] of [
    [packed('Noël · 雪 🎄'), 'Noël · 雪 🎄'],
    [packed('é'.repeat(16)), 'é'.repeat(16)],
    [packed('🧑‍🎄'), '🧑‍🎄'],
    [packed('line\nbreak'), null],
    [packed('safe\0hidden'), null],
    ['0x' + 'f0288c28'.padEnd(64, '0'), null],
    [ZeroHash, '']
  ]) {
    d.failureReason = bytes;
    state.block++;
    await model.refresh();
    assert.equal(model.door(1).failureReason, expected ?? bytes);
    assert.equal(model.door(1).failureReasonHex, bytes);
  }
  model.destroy();
});

test('a late winner uses the earlier transaction and its original word slots even after a revised retry', async () => {
  const {open, state, emit} = environment();
  const early = hash(71),
    late = hash(72);
  emit('Elfed', [1, 1, alice, 1, 'fir', parseEther('0.2')]);
  emit('Elfed', [1, 2, bob, 2, 'fir', parseEther('0.3')]);
  emit('DoorOrdered', [1, early, bob, parseEther('0.5'), 1]);
  state.block++;
  state.time += 12;
  const latestAt = state.time;
  emit('WordSkipped', [1, 2]);
  emit('DoorOrdered', [1, late, alice, parseEther('0.5'), 2]);
  state.block++;
  state.time += 12;
  emit('DoorDelivered', [1, early, hash(12), 'https://api.imd.fun/intake-results/test']);
  state.doors.set(1, {
    status: 3,
    raised: '0.5',
    words: ['fir', 'fir'],
    mask: 2,
    orders: 2,
    requested: latestAt,
    delivered: state.time,
    request: early,
    uri: 'https://api.imd.fun/intake-results/test'
  });
  const model = await open();
  assert.equal(model.door(1).requestId, early);
  assert.deepEqual(model.door(1).usedWords, ['fir', 'fir']);
  assert.deepEqual(model.door(1).retryWords, ['fir']);
  assert.equal(await model.door(1).getOrderingTx(), hash(1005));
  assert.equal(model.door(1).orderingTx, hash(1005));
  model.destroy();
});

test('a reorg that moves a skip across the same retry transaction refreshes its submitted words', async () => {
  const {open, state, emit, row, words, nextBlock} = threeWordOrder();
  nextBlock();
  row.mask = 1;
  row.orders = 2;
  row.request = hash(72);
  emit('WordSkipped', [1, 1]);
  emit('DoorOrdered', [1, row.request, alice, parseEther('0.5'), 2]);
  const [skip, retry] = state.logs.slice(-2);
  skip.transactionHash = hash(777);
  const changes = [];
  const model = await open({onChange: ({reason}) => changes.push(reason)});
  assert.deepEqual(model.door(1).usedWords, ['spruce', 'lantern']);

  changes.length = 0;
  [skip.logIndex, retry.logIndex] = [retry.logIndex, skip.logIndex];
  state.blockHashes = new Map([[state.block, hash(900)]]);
  await model.refresh();
  assert.deepEqual(model.door(1).usedWords, words);
  assert.deepEqual(changes, ['data']);
  model.destroy();
});

test('every elf carries the ordering gas limit; a higher real estimate retains its margin', async () => {
  const {open, state} = environment();
  state.allowance = parseEther('0.1');
  const model = await open();
  await model.connect();
  await model.contribute(1, 'fir', '0.1');
  assert.equal(BigInt(state.writes[0].gas), 1_150_000n);
  state.gasEstimate = 1_000_001;
  await model.contribute(1, 'fir', '0.1');
  assert.equal(BigInt(state.writes[1].gas), 1_250_002n);
  model.destroy();
});

test('only a filling quote is blocked by a price above the current door budget', async () => {
  const {open, state} = environment();
  state.price = '0.61';
  state.allowance = parseEther('0.5');
  const model = await open();
  await model.connect();
  const door = model.door(1);
  assert.equal(door.orderPriceExact, '0.61');
  assert.equal(door.fillPriceBlocked, true);
  assert.equal(model.canPay(1, '0.5', 'fir'), false);
  await assert.rejects(model.contribute(1, 'fir', '0.5'), /price|budget/i);
  assert.equal(state.writes.length, 0);
  await model.approve(1, 'fir', '0.1');
  assert.equal(model.canPay(1, '0.1', 'fir'), true);
  await model.contribute(1, 'fir', '0.1');
  model.destroy();
});
