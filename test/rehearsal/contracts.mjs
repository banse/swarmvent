import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFile, mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AbiCoder,
  ContractFactory,
  JsonRpcProvider,
  ZeroHash,
  encodeBytes32String,
  parseEther
} from 'ethers';

const run = promisify(execFile);
const START = Date.UTC(2026, 11, 1) / 1000;
const DAY = 86400;
const ACTION = encodeBytes32String('job.open@job-1');
const coder = AbiCoder.defaultAbiCoder();

export async function startAnvil(timestamp = START - 3600, siteOrigin) {
  // Anvil assigns the port and the unlocked accounts. Its generated credentials are never logged.
  const child = spawn(
    'anvil',
    [
      '--host',
      '127.0.0.1',
      '--port',
      '0',
      '--chain-id',
      '31337',
      '--timestamp',
      String(timestamp),
      '--mnemonic-random',
      '12',
      '--accounts',
      '6',
      '--color',
      'never',
      ...(siteOrigin ? ['--allow-origin', siteOrigin, '--block-time', '12', '--mixed-mining'] : [])
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const cleanup = () => {
    if (child.exitCode === null) child.kill();
  };
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error('Anvil did not report its loopback port within 10 seconds.')),
        10000
      );
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(Error('Local Anvil exited with code ' + code));
      });
      for (const stream of [child.stdout, child.stderr]) {
        createInterface({ input: stream }).on('line', (line) => {
          const address = /Listening on 127\.0\.0\.1:(\d+)/.exec(line);
          if (address && Number(address[1]) > 0) {
            clearTimeout(timer);
            resolve(Number(address[1]));
          }
        });
      }
    });
    const rpcUrl = 'http://127.0.0.1:' + port;
    const provider = new JsonRpcProvider(rpcUrl, 31337, {
      staticNetwork: true,
      cacheTimeout: -1,
      batchMaxCount: 1,
      pollingInterval: 150
    });
    assert.equal(await provider.send('eth_chainId', []), '0x7a69');
    assert.match(await provider.send('web3_clientVersion', []), /anvil/i);
    return {
      rpcUrl,
      provider,
      close() {
        provider.destroy();
        cleanup();
      }
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

export async function deployFixtures(chain, artifacts, staging) {
  const build = path.join(staging, 'batch-contract');
  await mkdir(path.join(build, 'src'), { recursive: true });
  await copyFile(new URL('./ReadBatch.sol', import.meta.url), path.join(build, 'src', 'ReadBatch.sol'));
  await run('forge', ['build', '--root', build, '--use', '0.8.26', '--offline'], { cwd: build });
  const [owner, alice, bob, writer, treasury, guest] = await chain.provider.listAccounts();
  async function deploy(name, args, folder = artifacts, sourceFile = name + '.sol') {
    const file = path.join(folder, sourceFile, name + '.json');
    let source;
    try {
      source = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      throw Error(
        'Missing Foundry artifact ' +
          file +
          '. Build the canonical contract project with forge build, or set --artifacts.',
        { cause: error }
      );
    }
    const contract = await new ContractFactory(source.abi, source.bytecode.object, owner).deploy(...args);
    await contract.waitForDeployment();
    return contract;
  }
  const multicall = await deploy('ReadBatch', [], path.join(build, 'out'));
  const token = await deploy('SwarmIMD', [], artifacts, 'SwarmventCalendar.t.sol');
  const intake = await deploy(
    'SwarmIntake',
    [treasury.address, writer.address],
    artifacts,
    'SwarmventCalendar.t.sol'
  );
  assert.deepEqual(
    intake.interface.getFunction('requests').outputs.map(({ name }) => name),
    ['payer', 'callbackTarget', 'callbackSelector', 'completed'],
    'the rehearsal requires the Intake v2 getter'
  );
  const calendar = await deploy('SwarmventCalendar', [intake.target, token.target, ACTION, owner.address]);
  const deployment = await calendar.deploymentTransaction().wait();
  const addresses = {
    alice: alice.address,
    bob: bob.address,
    guest: guest.address,
    calendar: calendar.target,
    token: token.target,
    intake: intake.target,
    multicall: multicall.target
  };
  const setPrice = async (amount) => (await intake.setPrice(ACTION, token.target, parseEther(amount))).wait();
  await setPrice('0.5');
  for (const account of [alice, bob, guest])
    await (await token.mint(account.address, parseEther('10'))).wait();
  assert.equal(await calendar.START(), BigInt(START));
  async function at(timestamp) {
    await chain.provider.send('evm_setNextBlockTimestamp', [Number(timestamp)]);
    await chain.provider.send('evm_mine', []);
  }
  const date = (day, hour = 12) => at(START + (day - 1) * DAY + hour * 3600);
  async function elf(account, day, word, amount) {
    await (await token.connect(account).approve(calendar.target, parseEther(amount))).wait();
    const receipt = await (await calendar.connect(account).elf(day, word, parseEther(amount))).wait();
    const event = receipt.logs
      .filter((log) => log.address.toLowerCase() === calendar.target.toLowerCase())
      .map((log) => calendar.interface.parseLog(log))
      .find((log) => log?.name === 'Elfed');
    return event.args.tokenId;
  }
  async function complete(requestId, status, hash, uri, args) {
    const receipt = await (
      await intake.connect(writer).complete(requestId, status, hash, uri, args, { gasLimit: 600000 })
    ).wait();
    const event = receipt.logs
      .filter((log) => log.address === intake.target)
      .map((log) => intake.interface.parseLog(log))
      .find((log) => log?.name === 'Completed');
    assert.equal((await intake.requests(requestId)).completed, true);
    return event.args.delivered;
  }
  async function deliver(day, site, options = {}) {
    const requestId = options.requestId || (await calendar.doorInfo(day)).requestId;
    const orders = await calendar.queryFilter(
      calendar.filters.DoorOrdered(day, requestId),
      deployment.blockNumber
    );
    assert.equal(orders.length, 1, 'each request has its own ordering transaction');
    const delivery = await site.record(day, requestId, orders[0].transactionHash, options);
    const accepted = await complete(
      requestId,
      0,
      delivery.hash,
      delivery.uri,
      coder.encode(['bytes32', 'bytes32', 'string'], [requestId, delivery.hash, delivery.uri])
    );
    assert.equal(accepted, !options.expectIgnored, 'Intake recorded the expected callback outcome');
    assert.equal((await calendar.doorInfo(day)).status, 3n);
    return delivery;
  }
  async function fail(day, status = 2, reason = 'timeout') {
    const { requestId } = await calendar.doorInfo(day);
    const accepted = await complete(
      requestId,
      status,
      ZeroHash,
      '',
      coder.encode(
        ['bytes32', 'uint8', 'bytes32', 'uint16', 'uint16', 'bytes'],
        [requestId, status, encodeBytes32String(reason), 0, 0, '0x']
      )
    );
    assert.equal(accepted, true);
    assert.equal((await calendar.doorInfo(day)).status, 2n);
  }
  async function unanswered(day) {
    const { requestId } = await calendar.doorInfo(day);
    // Intake v2 can mark a failure completed without any decodable callback arguments.
    assert.equal(await complete(requestId, 2, ZeroHash, '', '0x'), false);
    assert.equal((await calendar.doorInfo(day)).status, 1n);
    assert.equal(await calendar.canRetry(day), true);
  }
  async function invalidResult(day) {
    const { requestId } = await calendar.doorInfo(day);
    assert.equal(
      await complete(
        requestId,
        0,
        ZeroHash,
        '',
        coder.encode(['bytes32', 'bytes32', 'string'], [requestId, ZeroHash, ''])
      ),
      true
    );
    assert.equal((await calendar.doorInfo(day)).failureReason, encodeBytes32String('bad result uri'));
  }
  return {
    provider: chain.provider,
    rpcUrl: chain.rpcUrl,
    deploymentBlock: deployment.blockNumber,
    deploymentHash: deployment.hash,
    addresses,
    alice,
    bob,
    calendar,
    token,
    intake,
    date,
    at,
    elf,
    setPrice,
    deliver,
    fail,
    unanswered,
    invalidResult
  };
}
