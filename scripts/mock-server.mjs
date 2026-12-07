import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { formatEther, MaxUint256, parseEther } from 'ethers';
import { activate } from './activate.mjs';
import { ensureContractArtifacts } from './contract-build.mjs';
import { deployFixtures, startAnvil } from '../test/rehearsal/contracts.mjs';
import { injectWallet, serveStagedSite } from '../test/rehearsal/site.mjs';

const webDirectory = fileURLToPath(new URL('../web', import.meta.url));
const start = Date.UTC(2026, 11, 1) / 1000;
const testers = ['alice', 'bob', 'guest'];
const invalid = (message, status = 400) => Object.assign(new Error(message), { status });
const inRange = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

export function parseMockArgs(args) {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: 'string', default: '4175' },
      day: { type: 'string', default: '1' },
      help: { type: 'boolean', default: false }
    }
  });
  const port = Number(values.port),
    day = Number(values.day);
  if (!/^\d+$/.test(values.port) || !inRange(port, 0, 65535))
    throw invalid('Choose a port between 0 and 65535.');
  if (!/^\d+$/.test(values.day) || !inRange(day, 0, 25))
    throw invalid('Choose day 0 (Advent eve) through 25 (archive).');
  return { port, day, help: values.help };
}

export async function applyMockAction(ledger, site, input) {
  if (!input || typeof input !== 'object') throw invalid('Choose a local action.');
  const { action, day, hours, imd } = input;
  if (action === 'advance') {
    if (!Number.isSafeInteger(hours) || hours <= 0) throw invalid('Enter a positive number of whole hours.');
    const block = await ledger.provider.getBlock('latest');
    const time = block.timestamp + hours * 3600;
    if (!Number.isFinite(new Date(time * 1000).getTime())) throw invalid('Choose a representable date.');
    await ledger.at(time);
    return;
  }
  if (action === 'price') {
    if (typeof imd !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(imd))
      throw invalid('Enter a nonnegative test IMD price with up to 18 decimal places.');
    try {
      if (parseEther(imd) > MaxUint256) throw Error();
    } catch {
      throw invalid('The test price exceeds the token amount range.');
    }
    await ledger.setPrice(imd);
    return;
  }
  if (!['deliver', 'refuse', 'reopen'].includes(action)) throw invalid('Unknown local action.');
  if (!inRange(day, 1, 24)) throw invalid('Choose a door from 1 to 24.');
  const row = await ledger.calendar.doorInfo(day);
  if (action === 'reopen') {
    if (row.status !== 3n) throw invalid('Only a delivered door can be reopened.', 409);
    await (await ledger.calendar.reopenDoor(day)).wait();
    return;
  }
  if (row.status !== 1n || (await ledger.intake.requests(row.requestId)).completed) {
    throw invalid('That door has no outstanding Intake request.', 409);
  }
  if (action === 'deliver') await ledger.deliver(day, site);
  else await ledger.fail(day, 1, 'refused');
}

async function state(ledger) {
  const head = await ledger.provider.getBlock('latest');
  const pinned = { blockTag: head.number };
  const [day, price, rows, accounts] = await Promise.all([
    ledger.calendar.today(pinned),
    ledger.calendar.retryPrice(pinned),
    Promise.all(Array.from({ length: 24 }, (_, index) => ledger.calendar.doorInfo(index + 1, pinned))),
    Promise.all(
      testers.map(async (name) => {
        const address = ledger.addresses[name];
        return { name, address, balance: formatEther(await ledger.token.balanceOf(address, pinned)) };
      })
    )
  ]);
  const doors = rows.map((row, i) => {
    const opens = start + i * 86400;
    const collecting =
      head.timestamp < opens ? 'upcoming' : head.timestamp >= opens + 86400 ? 'closed' : 'collecting';
    return {
      day: i + 1,
      status: [collecting, 'ordered', 'failed', 'delivered'][Number(row.status)],
      raised: formatEther(row.raised)
    };
  });
  return {
    chainId: 31337,
    timestamp: head.timestamp,
    day: Number(day),
    price: formatEther(price),
    accounts,
    doors
  };
}

async function readAction(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
    throw invalid('Send application/json.', 415);
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw invalid('The local action is too large.', 413);
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString());
  } catch {
    throw invalid('Send one JSON object.');
  }
}

export async function startMockServer({ port = 4175, day = 1, webRoot = webDirectory } = {}) {
  const staging = await mkdtemp(path.join(tmpdir(), 'swarmvent-mock-'));
  let chain, site, ledger, origin;
  let lastAction = Promise.resolve();
  async function close() {
    await site?.close();
    await lastAction;
    chain?.close();
    await rm(staging, { recursive: true, force: true });
  }
  async function handle(req, res, pathname) {
    if (pathname !== '/mock/state' && pathname !== '/mock/action') return false;
    const reply = (code, value) =>
      res
        .writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(value));
    try {
      if (pathname === '/mock/state' && req.method === 'GET') reply(200, await state(ledger));
      else if (pathname === '/mock/action' && req.method === 'POST') {
        if (
          (req.headers.origin && req.headers.origin !== origin) ||
          req.headers['sec-fetch-site'] === 'cross-site'
        ) {
          throw invalid('Use this local calendar to run a test action.', 403);
        }
        const action = await readAction(req);
        const next = lastAction.then(() => applyMockAction(ledger, site, action));
        lastAction = next.catch(() => {});
        await next;
        reply(200, await state(ledger));
      } else throw invalid('Use GET for state or POST for an action.', 405);
    } catch (error) {
      reply(error.status || 500, {
        error: error.status ? error.message : 'The local chain did not complete that operation.'
      });
      if (!error.status) console.error(error.shortMessage || error.message);
    }
    return true;
  }
  try {
    site = await serveStagedSite(
      webRoot,
      staging,
      async (url) => {
        origin = url;
        const artifacts = await ensureContractArtifacts();
        chain = await startAnvil(undefined, origin);
        ledger = await deployFixtures(chain, artifacts, staging);
        if (day > 0) await ledger.date(day, 12);
        return ledger;
      },
      {
        port,
        handle,
        offlineRpc: false,
        prepare: async (local) => {
          await activate({ config: local.configFile, tx: ledger.deploymentHash, rpc: ledger.rpcUrl });
          const dir = path.join(local.siteRoot, 'mock');
          await mkdir(dir);
          const settings = {
            siteOrigin: origin,
            rpcUrl: ledger.rpcUrl,
            account: ledger.addresses.alice,
            accounts: testers.map((name) => ledger.addresses[name]),
            contracts: [ledger.addresses.calendar, ledger.addresses.token],
            namedWallet: true
          };
          await writeFile(
            path.join(dir, 'wallet.js'),
            '(' + injectWallet.toString() + ')(' + JSON.stringify(settings) + ');\n'
          );
          await copyFile(new URL('./mock-controls.html', import.meta.url), path.join(dir, 'index.html'));
          const home = path.join(local.siteRoot, 'index.html');
          const html = await readFile(home, 'utf8');
          await writeFile(
            home,
            html
              .replace('<head>', '<head>\n  <script src="/mock/wallet.js"></script>')
              .replace('</footer>', '<a href="/mock/">Local test controls</a></footer>')
          );
        }
      }
    );
    return { url: site.url, configFile: site.configFile, close };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = parseMockArgs(process.argv.slice(2));
    if (options.help) {
      console.log(
        'npm run mock -- [--port 4175] [--day 1]\nDay 0 starts on Advent eve. Day 25 starts in the archive. Use port 0 for an available port.'
      );
    } else {
      const launching = startMockServer(options);
      let stopping = false;
      const stop = () => {
        if (stopping) return;
        stopping = true;
        launching.then((mock) => mock.close()).catch((error) => console.error(error.message));
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      const mock = await launching;
      if (!stopping)
        console.log(
          'Local calendar  ' +
            mock.url +
            '/\nTest controls   ' +
            mock.url +
            '/mock/\nCtrl+C ends this session and resets its test chain.'
        );
    }
  } catch (error) {
    console.error(
      error.code === 'EADDRINUSE' ? 'This local port is in use. Choose another with --port.' : error.message
    );
    process.exitCode = 1;
  }
}
