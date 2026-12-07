// Read-only mainnet preflight. The only write is the verified static site's config.
import {readFile, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {getAddress, id, keccak256, ZeroAddress, ZeroHash} from 'ethers';
import {validateDeployment} from '../web/deployment.mjs';
import {verifyRuntime} from './runtime-reference.mjs';
import {readSource, verifyBinding} from './contract-build.mjs';

const configPath = fileURLToPath(new URL('../web/deployment.json', import.meta.url));
const abiFile = new URL('../web/assets/swarmvent-abi.json', import.meta.url);
const referenceFile = new URL('./swarmvent-runtime.json', import.meta.url);
const hashPattern = /^0x[0-9a-f]{64}$/i;
const ownershipEvent = id('OwnershipTransferred(address,address)');
const usage = [
  'npm run activate -- --address CALENDAR [--dry-run]',
  'npm run activate -- --tx DEPLOYMENT_HASH [--address FACTORY_CREATED_CALENDAR] [--dry-run]',
  'npm run activate -- --check',
  'All modes accept --config FILE and --rpc URL. The RPC override is used only for this check.',
].join('\n');

function validMode(options) {
  return options.check ? !options.tx && !options.address : Boolean(options.tx || options.address);
}

export function parseArgs(argv) {
  const options = {};
  const flags = {'--dry-run':'dryRun', '--check':'check', '--help':'help'};
  const values = {'--config':'config', '--tx':'tx', '--address':'address', '--rpc':'rpc'};
  for (let i=0; i<argv.length; i++) {
    const arg = argv[i], key = flags[arg] ?? values[arg];
    if (!key || Object.hasOwn(options,key)) throw Error('Unrecognized or duplicate activation flag.');
    if (Object.hasOwn(flags,arg)) options[key] = true;
    else {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw Error('Missing value after ' + arg + '.');
      options[key] = value;
    }
  }
  if (!options.help && !validMode(options)) throw Error(usage);
  return options;
}

function rpcUnavailable() {
  // RPC URLs and upstream error text may contain private provider credentials.
  return Object.assign(Error('The RPC could not provide the requested chain data.'), {retryEndpoint: true});
}

async function readRPC(endpoint, method, params) {
  try {
    const res = await fetch(endpoint, {method:'POST', headers:{'Content-Type':'application/json'}, credentials:'omit',
      body:JSON.stringify({jsonrpc:'2.0', id:1, method, params}), signal:AbortSignal.timeout(15000)});
    if (!res.ok) throw rpcUnavailable();
    const response = await res.json();
    if (response.error || !Object.hasOwn(response,'result')) throw rpcUnavailable();
    return response.result;
  } catch { throw rpcUnavailable(); }
}

async function hydrateCalendar(config) {
  const {createChainCalendar} = await import('../web/chain.mjs');
  const abi = JSON.parse(await readFile(abiFile,'utf8'));
  const model = await createChainCalendar({config,abi,storage:null});
  try {
    for (let day=1; day<=24; day++) if (model.door(day).day !== day) throw Error('Incomplete calendar.');
  } finally { model.destroy(); }
}

function same(a, b) { return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase(); }

function calendarAddress(value) {
  try {
    const address = getAddress(value);
    if (address !== ZeroAddress) return address;
  } catch { /* Report which activation input was invalid without echoing it. */ }
  throw Error('Invalid calendar address.');
}

function constructorLog(log, address) {
  return same(log?.address, address) && log.removed !== true && log.topics?.length === 3 &&
    same(log.topics[0],ownershipEvent) && same(log.topics[1],ZeroHash) &&
    /^0x0{24}[0-9a-f]{40}$/i.test(log.topics[2]) && !same(log.topics[2],ZeroHash);
}

async function fromReceipt(tx, selected, rpc) {
  if (!hashPattern.test(tx || '')) throw Error('Provide the 32-byte deployment transaction hash.');
  const receipt = await rpc('eth_getTransactionReceipt',[tx]);
  if (!receipt || !same(receipt.transactionHash,tx) || Number(receipt.status) !== 1 || !hashPattern.test(receipt.blockHash)) {
    throw Error('A confirmed successful deployment receipt is required.');
  }
  const block = Number(receipt.blockNumber);
  if (!Number.isSafeInteger(block) || block <= 0) throw Error('The deployment receipt has no valid block.');
  const tag = '0x' + block.toString(16);
  const canonical = await rpc('eth_getBlockByNumber',[tag,false]);
  if (Number(canonical?.number) !== block || !same(canonical?.hash,receipt.blockHash)) throw Error('The deployment receipt is outside the canonical block.');

  let address;
  if (receipt.contractAddress) {
    address = calendarAddress(receipt.contractAddress);
    if (receipt.to != null || (selected && !same(calendarAddress(selected),address))) throw Error('The selected address does not match the creation receipt.');
  } else {
    if (!selected) throw Error('A factory deployment needs the created calendar as --address.');
    address = calendarAddress(selected);
    if (!receipt.to || !(receipt.logs || []).some(log=>constructorLog(log,address))) throw Error('The factory receipt does not contain the calendar constructor ownership event.');
  }
  return {contractAddress:address, deploymentBlock:block, deploymentTx:tx.toLowerCase()};
}

function discoveryUnavailable() {
  return Object.assign(Error('This RPC could not identify a unique calendar deployment. Supply --tx with the deployment receipt hash or use an RPC serving historical code and logs.'), {retryEndpoint:true});
}

async function discoverDeployment(selected, rpc) {
  const address = calendarAddress(selected);
  try {
    const head = await rpc('eth_getBlockByNumber',['latest',false]);
    const latest = Number(head?.number);
    if (!Number.isSafeInteger(latest) || latest < 1 || !hashPattern.test(head.hash)) throw discoveryUnavailable();
    let probes = 0;
    const hasCode = async block => {
      if (++probes > 64) throw discoveryUnavailable();
      const code = await rpc('eth_getCode',[address,'0x'+block.toString(16)]);
      if (typeof code !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(code)) throw discoveryUnavailable();
      return code !== '0x';
    };
    if (!await hasCode(latest)) throw discoveryUnavailable();
    // A recent deployment needs just its block and the preceding empty block.
    let high = latest, low;
    for (let distance=1; high>0; distance*=2) {
      const block = Math.max(0,latest-distance);
      if (!await hasCode(block)) { low=block; break; }
      high=block;
    }
    if (low == null) throw discoveryUnavailable();
    while (high-low > 1) {
      const mid = low+Math.floor((high-low)/2);
      if (await hasCode(mid)) high=mid;
      else low=mid;
    }
    const tag = '0x'+high.toString(16);
    const logs = await rpc('eth_getLogs',[{address,fromBlock:tag,toBlock:tag,topics:[ownershipEvent,ZeroHash]}]);
    const candidates = new Set(logs.filter(log=>constructorLog(log,address) && Number(log.blockNumber)===high && hashPattern.test(log.transactionHash))
      .map(log=>log.transactionHash.toLowerCase()));
    if (candidates.size !== 1) throw discoveryUnavailable();
    const [tx] = candidates;
    const deployment = await fromReceipt(tx,address,rpc);
    if (deployment.deploymentBlock !== high) throw discoveryUnavailable();
    return deployment;
  } catch { throw discoveryUnavailable(); }
}

function runtimeHash(code) {
  if (typeof code !== 'string' || !/^0x(?:[0-9a-f]{2})+$/i.test(code)) throw Error('No deployed runtime code was found at the selected address.');
  return keccak256(code);
}

async function inspect(saved, options, rpc, hydrate, endpoint, reference) {
  const network = Number(await rpc('eth_chainId',[]));
  if (network !== saved.chainId) throw Error('The RPC is connected to a different chain.');
  const tx = options.check ? saved.deploymentTx : options.tx;
  let deployment;
  if (tx) deployment = await fromReceipt(tx, options.check ? saved.contractAddress : options.address, rpc);
  else if (options.address) deployment = await discoverDeployment(options.address,rpc);
  else deployment = {contractAddress:calendarAddress(saved.contractAddress), deploymentBlock:saved.deploymentBlock};
  const {contractAddress, deploymentBlock} = deployment;
  if (saved.contractAddress && (!same(saved.contractAddress,contractAddress) || saved.deploymentBlock !== deploymentBlock)) {
    throw Error('The existing calendar address or deployment block differs from the verified receipt.');
  }
  if (saved.deploymentTx && !same(saved.deploymentTx,deployment.deploymentTx)) throw Error('The configured deployment transaction differs from the supplied receipt.');
  const current = verifyRuntime(await rpc('eth_getCode',[contractAddress,'latest']),reference);
  if (saved.runtimeCodeHash && !same(saved.runtimeCodeHash,current)) throw Error('The current runtime code differs from its configured hash.');
  if (!options.check || !saved.deploymentTx) {
    // Verifying the birth block also ties a factory CREATE to this deployment,
    // rather than a later call on an already existing instance.
    const [before,born] = await Promise.all([
      rpc('eth_getCode',[contractAddress,'0x'+(deploymentBlock-1).toString(16)]),
      rpc('eth_getCode',[contractAddress,'0x'+deploymentBlock.toString(16)]),
    ]);
    if (before !== '0x') throw Error('The selected address already had code before the deployment block.');
    if (runtimeHash(born) !== current) throw Error('The deployment block and current runtime code differ.');
  }
  const result = {...deployment, runtimeCodeHash:current};
  try { await hydrate({...saved, ...result, rpcUrls:[endpoint]}); }
  catch { throw Object.assign(Error('Calendar ABI, immutable settings or the 24-door read failed verification.'),{retryEndpoint:true}); }
  return result;
}

async function replaceConfig(path, original, updated) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    const {mode} = await stat(path);
    await writeFile(temp, JSON.stringify(updated,null,2)+'\n', {mode:mode & 0o777, flag:'wx'});
    if (await readFile(path,'utf8') !== original) throw Error('The configuration changed during verification. Run activation again.');
    await rename(temp,path);
  } finally { await unlink(temp).catch(error=>{if (error.code !== 'ENOENT') throw error;}); }
}

export async function activate(options, {request=readRPC, hydrate=hydrateCalendar, reference} = {}) {
  if (!validMode(options)) throw Error(usage);
  const path = resolve(options.config || configPath);
  const original = await readFile(path,'utf8');
  let config;
  try { config = JSON.parse(original); }
  catch { throw Error('The deployment configuration must be valid JSON.'); }
  if (reference === undefined) {
    try { reference=JSON.parse(await readFile(referenceFile,'utf8')); }
    catch { throw Error('Cannot read the canonical SwarmventCalendar runtime reference.'); }
    verifyBinding(reference,JSON.parse(await readFile(abiFile,'utf8')),await readSource());
  }
  const siteOrigin = config.chainId === 31337 ? 'http://localhost' : 'https://calendar.example';
  validateDeployment(config, siteOrigin);
  if (options.check && (!config.contractAddress || !hashPattern.test(config.runtimeCodeHash || ''))) {
    throw Error('The calendar is not yet activated with a runtime code hash.');
  }
  const endpoints = options.rpc ? [options.rpc] : config.rpcUrls;
  validateDeployment({...config,rpcUrls:endpoints},siteOrigin);
  let pins;
  for (const [index,endpoint] of endpoints.entries()) {
    try {
      pins = await inspect(config, options, (method,params)=>request(endpoint,method,params), hydrate, endpoint, reference);
      break;
    } catch (error) {
      if (!error.retryEndpoint || index === endpoints.length-1) throw error;
    }
  }
  if (!options.check && !options.dryRun) await replaceConfig(path, original, {...config,...pins});
  return {chainId:config.chainId, ...pins, status:options.check ? 'verified' : options.dryRun ? 'dry-run' : 'activated'};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) console.log(usage);
    else console.log(JSON.stringify(await activate(options),null,2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
