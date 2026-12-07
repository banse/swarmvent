import {execFile} from 'node:child_process';
import {cp, copyFile, mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs, promisify} from 'node:util';
import {activate} from './activate.mjs';
import {ensureContractArtifacts} from './contract-build.mjs';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));

async function checkFork() {
  const {values} = parseArgs({options: {
    config: {type: 'string'}, rpc: {type: 'string'}, block: {type: 'string'}, help: {type: 'boolean'}
  }});
  if (values.help) {
    console.log('npm run check:fork -- [--config FILE] [--rpc URL] [--block NUMBER]');
    console.log('Runs two Foundry tests against a local fork at the verified deployment block. A rehearsal uses its latest block.');
    return;
  }
  const path = resolve(values.config || join(root, 'web/deployment.json'));
  const config = JSON.parse(await readFile(path, 'utf8'));
  if (!config.contractAddress || !config.runtimeCodeHash) throw Error('Activate the calendar before running its fork tests.');
  if (values.block !== undefined && (!/^[0-9]+$/.test(values.block) ||
      !Number.isSafeInteger(Number(values.block)) || Number(values.block) < config.deploymentBlock)) {
    throw Error('Select a fork block at or after the calendar deployment.');
  }

  // Use one verified endpoint throughout, including the block read and the Foundry fork.
  const endpoints = values.rpc ? [values.rpc] : config.rpcUrls;
  let endpoint;
  for (const candidate of endpoints) {
    try {
      await activate({check: true, config: path, rpc: candidate});
      endpoint = candidate;
      break;
    } catch (error) {
      if (!error.retryEndpoint || candidate === endpoints.at(-1)) throw error;
    }
  }
  const selected = values.block ?? (config.chainId === 1 ? config.deploymentBlock : undefined);
  const tag = selected === undefined ? 'latest' : '0x' + Number(selected).toString(16);
  const response = await fetch(endpoint, {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: [tag, false]}),
    signal: AbortSignal.timeout(15000)});
  const block = response.ok && (await response.json()).result;
  const number = Number(block?.number);
  if (!Number.isSafeInteger(number) || number < config.deploymentBlock || !/^0x[0-9a-f]{64}$/i.test(block?.hash) ||
      (selected !== undefined && number !== Number(selected))) throw Error('The fork block is unavailable.');

  const source = dirname(await ensureContractArtifacts());
  const staging = await mkdtemp(join(tmpdir(), 'swarmvent-fork-'));
  try {
    await mkdir(join(staging, 'test'));
    await Promise.all([
      cp(join(source, 'src'), join(staging, 'src'), {recursive: true}),
      cp(join(source, 'lib'), join(staging, 'lib'), {recursive: true}),
      copyFile(join(source, 'foundry.toml'), join(staging, 'foundry.toml')),
      copyFile(join(root, 'test/fork/DeployedCalendar.t.sol'), join(staging, 'test/DeployedCalendar.t.sol'))
    ]);
    console.log('Fork of chain %d at block %d (%s), calendar %s', config.chainId, number, block.hash, config.contractAddress);
    const settings = {cwd: staging, env: {...process.env,
      SWARMVENT_FORK_ADDRESS: config.contractAddress, SWARMVENT_FORK_CODEHASH: config.runtimeCodeHash,
      SWARMVENT_FORK_CHAIN: String(config.chainId), SWARMVENT_FORK_IMD: config.imdAddress, SWARMVENT_FORK_INTAKE: config.intakeAddress
    }};
    const args = ['test', '--root', staging, '--match-contract', 'DeployedCalendarTest', '--fork-url', endpoint,
      '--fork-block-number', String(number), '--no-storage-caching', '--offline'];
    try {
      const {stdout} = await run('forge', args, settings);
      process.stdout.write(stdout);
    } catch (error) {
      throw Error(([error.stdout, error.stderr].filter(Boolean).join('\n') || 'Foundry could not run the fork tests.')
        .replaceAll(endpoint, '[RPC endpoint]'));
    }
  } finally { await rm(staging, {recursive: true, force: true}); }
}

checkFork().catch(error => { console.error(error.message); process.exitCode = 1; });
