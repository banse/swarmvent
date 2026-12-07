import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import {hexlify, id, keccak256, zeroPadValue, ZeroHash} from '../web/assets/ethers.mjs';
import {activate, parseArgs} from '../scripts/activate.mjs';

const address = '0x' + 'a'.repeat(40);
const factory = '0x' + 'b'.repeat(40);
const tx = '0x' + 'c'.repeat(64);
const blockHash = '0x' + 'd'.repeat(64);
const runtime = '0x7f'+'11'.repeat(32)+'5000';
const reference = {compiler:'0.8.26+commit.8a97fa7a',byteLength:35,templateHash:keccak256('0x7f'+'00'.repeat(32)+'5000'),immutableOffsets:[[1]]};
const owner = '0x' + 'e'.repeat(40);
const ownership = id('OwnershipTransferred(address,address)');

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'swarmvent-activation-'));
  t.after(() => rm(dir, {force:true, recursive:true}));
  const config = join(dir, 'deployment.json');
  const base = {chainId:31337, contractAddress:null, deploymentBlock:null, rpcUrls:['http://127.0.0.1:8545/'],
    imdAddress:'0x'+'1'.repeat(40), intakeAddress:'0x'+'2'.repeat(40), multicallAddress:'0x'+'3'.repeat(40),
    gateway:'http://127.0.0.1:4173/ipfs/', apiBase:'http://127.0.0.1:4173/api/'};
  const serialized = JSON.stringify(base) + '\n';
  await writeFile(config, serialized);
  const state = {chain:'0x7a69', receipt:{transactionHash:tx, status:'0x1', contractAddress:address, to:null, blockNumber:'0xa', blockHash, logs:[]},
    canonical:blockHash, prior:'0x', atBirth:runtime, latest:runtime};
  const rpc = [];
  const hydrations = [];
  const request = async (endpoint, method, args) => {
    rpc.push({endpoint,method,args});
    if (method === 'eth_chainId') return state.chain;
    if (method === 'eth_getTransactionReceipt') return state.receipt;
    if (method === 'eth_getBlockByNumber') return {number:'0xa', hash:state.canonical};
    if (method === 'eth_getCode') return ({'0x9':state.prior, '0xa':state.atBirth, latest:state.latest})[args[1]];
    throw Error('Unexpected RPC method '+method);
  };
  const hydrate = async value => {hydrations.push(value);};
  return {dir,config,base,state,rpc,hydrations,request,hydrate,serialized,
    run(options={}, overrides={}) {return activate({config,tx,...options},{request,hydrate,reference,...overrides});}};
}

test('confirmed direct CREATE dry-run exercises real adapter interface and leaves config untouched', async t => {
  const f=await fixture(t);
  const endpoint='http://127.0.0.1:18546/private-test';
  const out=await f.run({dryRun:true,rpc:endpoint});
  assert.equal(out.chainId,31337);
  assert.equal(out.contractAddress.toLowerCase(),address);
  assert.equal(out.runtimeCodeHash,keccak256(runtime));
  assert.equal(out.deploymentBlock,10);
  assert.equal(out.deploymentTx,tx);
  assert.equal(f.hydrations.length,1);
  assert.deepEqual(f.hydrations[0].rpcUrls,[endpoint]);
  assert.equal(await readFile(f.config,'utf8'),f.serialized);
  assert.ok(!JSON.stringify(out).includes('private-test'));
});

test('activation publishes all pins atomically after hydration, and check only reads a verified config',async t=>{
  const f=await fixture(t);
  const override='http://127.0.0.1:18546/private-test';
  await f.run({rpc:override});
  const saved=await readFile(f.config,'utf8');
  const result=JSON.parse(saved);
  assert.equal(result.runtimeCodeHash,keccak256(runtime));
  assert.equal(result.deploymentTx,tx);
  assert.deepEqual(result.rpcUrls,f.base.rpcUrls);
  assert.ok(!saved.includes('private-test'));
  assert.deepEqual(await readdir(f.dir),['deployment.json']);
  const check=await f.run({tx:undefined, check:true});
  assert.equal(check.deploymentBlock,10);
  assert.equal(f.hydrations.length,2);
  assert.equal(await readFile(f.config,'utf8'),saved);
  f.state.latest='0x6002';
  await assert.rejects(f.run({tx:undefined,check:true}),/runtime|code/i);
  assert.equal(await readFile(f.config,'utf8'),saved);
});

test('a successful factory call needs its chosen address, constructor event and code birth in this receipt block',async t=>{
  const f=await fixture(t);
  const log={address,topics:[ownership,ZeroHash,zeroPadValue(owner,32)],data:'0x'};
  Object.assign(f.state.receipt,{contractAddress:null,to:factory,logs:[log]});
  await assert.rejects(f.run({dryRun:true}),/address/i);
  assert.equal((await f.run({address,dryRun:true})).contractAddress.toLowerCase(),address);
  f.state.receipt.logs=[{...log,address:factory}];
  await assert.rejects(f.run({address}),/creation|constructor|owner|receipt/i);
  f.state.receipt.logs=[{...log,topics:[ownership,zeroPadValue(factory,32),zeroPadValue(owner,32)]}];
  await assert.rejects(f.run({address}),/creation|constructor|owner|receipt/i);
  f.state.receipt.logs=[log]; f.state.prior=runtime;
  await assert.rejects(f.run({address}),/exist|before|birth/i);
  assert.equal(await readFile(f.config,'utf8'),f.serialized);
});

test('unconfirmed, failed, unrelated and reorganized receipts or empty/mismatched code leave the deployment unchanged',async t=>{
  const f=await fixture(t);
  const receipt={...f.state.receipt};
  for(const bad of [null,{...receipt,status:'0x0'},{...receipt,transactionHash:'0x'+'9'.repeat(64)},
    {...receipt,contractAddress:null,to:factory,logs:[]}]){
    f.state.receipt=bad;
    await assert.rejects(f.run({address}));
  }
  f.state.receipt=receipt; f.state.chain='0x1';
  await assert.rejects(f.run(),/chain|network/i);
  f.state.chain='0x7a69'; f.state.canonical=ZeroHash;
  await assert.rejects(f.run(),/canonical|block/i);
  f.state.canonical=blockHash; f.state.latest='0x';
  await assert.rejects(f.run(),/code/i);
  f.state.latest=runtime; f.state.atBirth='0x6040';
  await assert.rejects(f.run(),/code/i);
  f.state.atBirth=runtime;
  await assert.rejects(f.run({address:factory}),/address|receipt/i);
  await assert.rejects(f.run({}, {hydrate:async()=>{throw Error('unexpected ABI')}}),/calendar|ABI|verif/i);
  assert.equal(await readFile(f.config,'utf8'),f.serialized);
  assert.deepEqual(await readdir(f.dir),['deployment.json']);
});

test('operator flags reject ambiguous activation and unconfigured checks',async t=>{
  assert.deepEqual(parseArgs(['--check','--config','site.json']),{check:true,config:'site.json'});
  assert.throws(()=>parseArgs(['--tx',tx,'--check']));
  assert.throws(()=>parseArgs(['--rpc','--dry-run']));
  assert.throws(()=>parseArgs(['--secret','x']));
  const f=await fixture(t);
  await assert.rejects(f.run({check:true,tx:undefined}),/configur|activat/i);
  assert.equal(f.rpc.length,0);
});

test('activation requires the shipped build before hydrating, yet accepts its configured constructor immutables',async t=>{
  const f=await fixture(t);
  f.state.atBirth=f.state.latest=runtime.slice(0,-2)+'fe';
  await assert.rejects(f.run(),/canonical|reference/i);
  assert.equal(f.hydrations.length,0);
  assert.equal(await readFile(f.config,'utf8'),f.serialized);
  f.state.atBirth=f.state.latest='0x7f'+'99'.repeat(32)+'5000';
  await assert.rejects(f.run({}, {reference:{}}),/reference/i);
  assert.equal(f.hydrations.length,0);
  assert.equal((await f.run({dryRun:true})).runtimeCodeHash,keccak256(f.state.latest));
  assert.equal(f.hydrations[0].imdAddress,f.base.imdAddress);
  assert.equal(f.hydrations[0].intakeAddress,f.base.intakeAddress);
  assert.equal(await readFile(f.config,'utf8'),f.serialized);
});

test('release activation rejects the exact v4 and v5 compiler runtimes before reading any calendar getters',async t=>{
  const f=await fixture(t);
  // Each fixture is the binary of SwarmventCalendar.deployedBytecode.object from that release's
  // Foundry artifact. The RPC fixture returns these bytes for eth_getCode.
  const archived=[
    ['v4','0c43958ebfe4e5bf491bee83dfec26e15f033d7e','0xa2006f05b278500dd6499bdd4679691690e9545816cffc54303a5f372f9029b3'],
    ['v5','19c3fb2d8016de244f92421274b6f84002a0ca83','0xe57d0a2fc52831d2736fb17f3204b58b3841597ae8a838b4384281ecfd234fb0'],
  ];
  for (const [version,commit,digest] of archived) {
    const bytes=gunzipSync(await readFile(new URL('./fixtures/swarmvent-'+version+'-runtime.bin.gz',import.meta.url)));
    assert.equal(keccak256(bytes),digest,'Archived compiler runtime at '+commit);
    f.state.latest=f.state.atBirth=hexlify(bytes);
    const calls=f.rpc.length;
    await assert.rejects(activate({tx,config:f.config},{request:f.request,hydrate:f.hydrate}),/canonical calendar build|immutable reference|uses of one immutable/i);
    assert.ok(f.rpc.slice(calls).some(call=>call.method==='eth_getCode' && call.args[1]==='latest'));
    assert.equal(f.hydrations.length,0);
    assert.equal(await readFile(f.config,'utf8'),f.serialized);
  }
});

function historicalRPC(f,{head=75,birth=10,logs,failedEndpoint}={}) {
  const calls=[];
  const creation={address,topics:[ownership,ZeroHash,zeroPadValue(owner,32)],transactionHash:tx,
    blockNumber:'0x'+birth.toString(16),blockHash};
  const request=async (endpoint,method,params)=>{
    calls.push({method,params,endpoint});
    if (method==='eth_getBlockByNumber') {
      return {number:params[0]==='latest'?'0x'+head.toString(16):params[0],hash:blockHash};
    }
    if (method==='eth_getCode') {
      const tag=params[1];
      return tag==='latest' || Number(tag)>=birth ? runtime : '0x';
    }
    if (method==='eth_getLogs') {
      assert.equal(params[0].fromBlock,creation.blockNumber);
      assert.equal(params[0].toBlock,creation.blockNumber);
      assert.equal(params[0].address.toLowerCase(),address);
      assert.deepEqual(params[0].topics,[ownership,ZeroHash]);
      if (failedEndpoint===endpoint) throw Error('Unavailable history');
      return logs ?? [creation];
    }
    return f.request(endpoint,method,params);
  };
  return {request,calls,creation};
}

test('address-only activation finds the first block and the unique CREATE or factory constructor receipt',async t=>{
  assert.deepEqual(parseArgs(['--address',address,'--dry-run']),{address,dryRun:true});
  const f=await fixture(t);
  for (const useFactory of [false,true]) {
    const history=historicalRPC(f,{head:useFactory?10:75});
    Object.assign(f.state.receipt,{contractAddress:useFactory?null:address,to:useFactory?factory:null,logs:[history.creation]});
    const pin=await f.run({tx:undefined,address,dryRun:true},{request:history.request});
    assert.equal(pin.deploymentTx,tx);
    assert.equal(pin.deploymentBlock,10);
    assert.equal(pin.runtimeCodeHash,keccak256(runtime));
    const probes=history.calls.filter(c=>c.method==='eth_getCode').length;
    assert.ok(probes<=(useFactory?6:20), 'Historical code search is bounded');
  }
  assert.equal(await readFile(f.config,'utf8'),f.serialized);
});

test('missing, ambiguous or inaccessible constructor history gives a receipt alternative or uses a second public RPC',async t=>{
  const f=await fixture(t);
  const {creation}=historicalRPC(f);
  for (const logs of [[],[creation,{...creation,transactionHash:'0x'+'f'.repeat(64)}],[{...creation,blockNumber:'0x9'}]]) {
    const {request}=historicalRPC(f,{logs});
    await assert.rejects(f.run({tx:undefined,address},{request}),/--tx/);
  }
  assert.equal(f.hydrations.length,0);
  assert.equal(await readFile(f.config,'utf8'),f.serialized);
  const first=f.base.rpcUrls[0],second='http://127.0.0.1:18547';
  await writeFile(f.config,JSON.stringify({...f.base,rpcUrls:[first,second]}));
  const history=historicalRPC(f,{failedEndpoint:first});
  const result=await f.run({tx:undefined,address,dryRun:true},{request:history.request});
  assert.equal(result.deploymentTx,tx);
  assert.deepEqual(history.calls.filter(c=>c.method==='eth_getLogs').map(c=>c.endpoint),[first,second]);
});
