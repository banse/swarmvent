import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { keccak256 } from 'ethers';

const types = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.mjs': 'text/javascript',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.mp4': 'video/mp4'
};
const sha = (data) => createHash('sha256').update(data).digest('hex');

function directoryCid(bytes) {
  // CIDv1 dag-pb identifiers distinguish the local delivery directories.
  const binary = Buffer.concat([Buffer.from([1, 112, 18, 32]), createHash('sha256').update(bytes).digest()]);
  const bits = [...binary].map((n) => n.toString(2).padStart(8, '0')).join('');
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  return (
    'b' +
    bits
      .match(/.{1,5}/g)
      .map((chunk) => alphabet[Number.parseInt(chunk.padEnd(5, '0'), 2)])
      .join('')
  );
}

export async function serveStagedSite(webRoot, staging, source, options = {}) {
  const siteRoot = path.join(staging, 'web');
  // A real activated deployment must never be readable through the staged calendar, even during startup.
  await cp(webRoot, siteRoot, {
    recursive: true,
    dereference: true,
    filter: (file) => file !== path.join(webRoot, 'deployment.json')
  });
  const fixtures = new Map();
  const requests = [];
  const blockedOrigins = new Set();
  let ready = false;
  const serve = async (req, res) => {
    let pathname;
    try {
      const localHost = '127.0.0.1:' + req.socket.localPort;
      if (
        req.headers.host === 'localhost:' + req.socket.localPort &&
        ['GET', 'HEAD'].includes(req.method) &&
        req.url.startsWith('/')
      ) {
        res.writeHead(307, { Location: 'http://' + localHost + req.url }).end();
        return;
      }
      if (req.headers.host !== localHost) {
        res.writeHead(403).end();
        return;
      }
      if (!ready) {
        res.writeHead(503, { 'Retry-After': '1' }).end('The local calendar is starting.');
        return;
      }
      pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      if (options.handle && (await options.handle(req, res, pathname))) return;
      if (pathname === '/offline-rpc') {
        requests.push(pathname);
        res.writeHead(503).end();
        return;
      }
      if (pathname.startsWith('/ipfs/') || pathname.startsWith('/api/')) requests.push(pathname);
      if (pathname.startsWith('/api/') && !blockedOrigins.has(pathname) && req.headers.origin === url) {
        res.setHeader('Access-Control-Allow-Origin', url);
        res.setHeader('Vary', 'Origin');
      }
      if (!['HEAD', 'GET'].includes(req.method)) {
        res.writeHead(405).end();
        return;
      }
      const fixture = fixtures.get(pathname);
      if (!fixture && (pathname.startsWith('/ipfs/') || pathname.startsWith('/api/'))) {
        res.writeHead(404).end();
        return;
      }
      let data, type;
      if (fixture) {
        data = fixture.bytes;
        type = fixture.type;
      } else {
        const filename = path.resolve(
          siteRoot,
          '.' + (pathname.endsWith('/') ? pathname + 'index.html' : pathname)
        );
        if (!filename.startsWith(siteRoot + path.sep)) {
          res.writeHead(404).end();
          return;
        }
        data = await readFile(filename);
        type = types[path.extname(filename)] || 'application/octet-stream';
      }
      const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      if (range) {
        const start = Number(range[1]),
          end = range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
        if (start > end || start >= data.length) {
          res.writeHead(416).end();
          return;
        }
        headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + data.length;
        headers['Content-Length'] = end - start + 1;
        res.writeHead(206, headers).end(req.method === 'HEAD' ? undefined : data.subarray(start, end + 1));
      } else {
        headers['Content-Length'] = data.length;
        res.writeHead(200, headers).end(req.method === 'HEAD' ? undefined : data);
      }
    } catch (error) {
      res.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    }
  };
  const server = createServer(serve);
  const api = createServer((req, res) =>
    req.url.startsWith('/api/') ? serve(req, res) : res.writeHead(404).end()
  );
  async function listen(service, port = 0) {
    await new Promise((resolve, reject) => {
      service.once('error', reject);
      service.listen(port, '127.0.0.1', resolve);
    });
    return 'http://127.0.0.1:' + service.address().port;
  }
  const close = () =>
    Promise.all(
      [server, api].map(
        (service) =>
          new Promise((resolve) => {
            service.close(resolve);
            service.closeAllConnections();
          })
      )
    );
  let url, apiUrl;
  const asJson = (value) => ({ type: 'application/json', bytes: Buffer.from(JSON.stringify(value)) });
  try {
    url = await listen(server, options.port);
    apiUrl = await listen(api);
    const ledger = typeof source === 'function' ? await source(url) : source;
    // The test deployment uses its own gateway and two dedicated loopback services.
    const home = path.join(siteRoot, 'index.html');
    const html = await readFile(home, 'utf8');
    const origins = new URL(ledger.rpcUrl).origin + ' ' + apiUrl;
    await writeFile(home, html.replace(/((?:connect|img|media)-src 'self') [^;"]+/g, '$1 ' + origins));
    const a = ledger.addresses;
    await writeFile(
      path.join(siteRoot, 'deployment.json'),
      JSON.stringify({
        chainId: 31337,
        contractAddress: null,
        deploymentBlock: null,
        rpcUrls: options.offlineRpc === false ? [ledger.rpcUrl] : [url + '/offline-rpc', ledger.rpcUrl],
        multicallAddress: a.multicall,
        imdAddress: a.token,
        intakeAddress: a.intake,
        gateway: url + '/ipfs/',
        apiBase: apiUrl + '/api/'
      })
    );
    async function record(
      day,
      requestId,
      transactionHash,
      { gatewayFailure = false, delayedApi = false, intakeResult = false, receiptRequestId = requestId } = {}
    ) {
      const jobId = '6ec36352-1f01-4be1-9af1-' + requestId.slice(-12);
      const art =
        day === 6 || day === 24
          ? [
              ['poster', 'image/png', 'door-01-artwork.png'],
              ['video', 'video/mp4', 'sample-film.mp4']
            ]
          : [['print', 'image/png', 'door-01-artwork.png']];
      const files = [];
      for (const [name, mediaType, localFile] of art) {
        const data = await readFile(path.join(siteRoot, 'assets', localFile));
        const hash = sha(data);
        const filename = name + (name === 'video' ? '.mp4' : '.png');
        files.push({
          name,
          path: 'artifacts/' + filename,
          mediaType,
          hash,
          url: apiUrl + '/api/artifacts/' + hash
        });
        fixtures.set('/api/artifacts/' + hash, { type: mediaType, bytes: data });
      }
      const document = asJson({ jobId, state: 'completed', complete: true, files });
      const snapshot = asJson({ jobId, state: 'completed', complete: true, files: [] });
      const hash = keccak256(intakeResult ? snapshot.bytes : document.bytes);
      const cid = directoryCid(document.bytes);
      if (!gatewayFailure) {
        fixtures.set('/ipfs/' + cid + '/result.json', document);
        for (const file of files)
          fixtures.set('/ipfs/' + cid + '/' + file.path, fixtures.get('/api/artifacts/' + file.hash));
      }
      const intakePath = '/api/intake/31337/' + transactionHash;
      fixtures.set(
        intakePath,
        asJson({
          chainId: 31337,
          transactionHash,
          entries: [
            {
              kind: 'request',
              requestId: receiptRequestId,
              state: 'completed',
              completion: { resultHash: hash },
              admission: { result: { kind: 'job', jobId } }
            }
          ]
        })
      );
      const snapshotPath = '/api/intake-results/' + jobId;
      if (intakeResult) fixtures.set(snapshotPath, snapshot);
      if (delayedApi) blockedOrigins.add(intakePath);
      const publishResult = () => {
        blockedOrigins.delete(intakePath);
        fixtures.set('/api/jobs/' + jobId + '/result', document);
      };
      if (!delayedApi) publishResult();
      const uri = intakeResult ? apiUrl + snapshotPath : 'ipfs://' + cid + '/result.json';
      return { cid, jobId, transactionHash, hash, uri, publishResult };
    }
    async function ownerArtwork(day, film = false) {
      const cid = directoryCid(Buffer.from('owner edition ' + day));
      const files = [['owner.webp', 'sample-film-poster.webp', 'image/webp']];
      if (film) files.push(['owner.mp4', 'sample-film.mp4', 'video/mp4']);
      for (const [name, asset, type] of files) {
        fixtures.set('/ipfs/' + cid + '/' + name, {
          type,
          bytes: await readFile(path.join(siteRoot, 'assets', asset))
        });
      }
      const base = 'ipfs://' + cid + '/';
      return {
        image: base + 'owner.webp',
        animation: film ? base + 'owner.mp4' : '',
        path: '/ipfs/' + cid + '/'
      };
    }
    const site = {
      url,
      apiUrl,
      siteRoot,
      configFile: path.join(siteRoot, 'deployment.json'),
      requests,
      record,
      ownerArtwork,
      close
    };
    if (options.prepare) await options.prepare(site);
    ready = true;
    return site;
  } catch (e) {
    await close();
    throw e;
  }
}

// A browser wallet with an explicit user-consent step. Only unlocked accounts on our
// fresh Anvil may send to the two test contracts. Public browsing uses the actual app RPC client.
export function injectWallet({ siteOrigin, rpcUrl, account, accounts, contracts, namedWallet = false }) {
  if (window.top !== window || location.origin !== siteOrigin) return;
  const approved = new Set(contracts.map((a) => a.toLowerCase()));
  const permitted = new Set(accounts.map((a) => a.toLowerCase()));
  const reads = new Set([
    'eth_call',
    'eth_estimateGas',
    'eth_getBalance',
    'eth_blockNumber',
    'eth_getBlockByNumber',
    'eth_getTransactionCount',
    'eth_getTransactionByHash',
    'eth_getTransactionReceipt',
    'eth_getCode',
    'eth_gasPrice',
    'eth_maxPriorityFeePerGas',
    'eth_feeHistory',
    'eth_getLogs'
  ]);
  const prefix = namedWallet ? 'swarmvent-mock:' + contracts[0].toLowerCase() + ':' : 'rehearsal:';
  let connected = sessionStorage.getItem(prefix + 'consent') === 'yes';
  let selected = sessionStorage.getItem(prefix + 'account') || account;
  let currentChain = sessionStorage.getItem(prefix + 'chain') || (namedWallet ? '0x7a69' : '0x1');
  let rejectNext = false;
  let holdNext = false;
  let heldTransaction;
  let releaseTransaction;
  let delayConnection = false;
  let rejectConnection;
  const listeners = new Map(),
    requests = [];
  function emit(name, value) {
    for (const callback of listeners.get(name) || []) callback(value);
  }
  function problem(message, code) {
    return Object.assign(new Error(message), { code });
  }
  const wallet = {
    get chainId() {
      return currentChain;
    },
    on(name, callback) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(callback);
      return wallet;
    },
    removeListener(name, callback) {
      listeners.get(name)?.delete(callback);
      return wallet;
    },
    async request({ method, params = [] }) {
      requests.push(method);
      if (method === 'eth_accounts') return connected ? [selected] : [];
      if (method === 'eth_requestAccounts') {
        if (delayConnection) {
          delayConnection = false;
          await new Promise((_, reject) => {
            rejectConnection = reject;
          });
        }
        connected = true;
        sessionStorage.setItem(prefix + 'consent', 'yes');
        return [selected];
      }
      if (method === 'eth_chainId') return currentChain;
      if (method === 'net_version') return String(Number(currentChain));
      if (method === 'wallet_revokePermissions') {
        connected = false;
        sessionStorage.removeItem(prefix + 'consent');
        emit('accountsChanged', []);
        return null;
      }
      if (method === 'wallet_switchEthereumChain') {
        if (params[0].chainId !== '0x7a69') throw problem('Only this local chain is configured', 4902);
        currentChain = '0x7a69';
        sessionStorage.setItem(prefix + 'chain', currentChain);
        emit('chainChanged', currentChain);
        return null;
      }
      if (currentChain !== '0x7a69') throw problem('Select the rehearsal chain first', 4901);
      if (method === 'eth_sendTransaction') {
        const tx = params[0];
        if (
          !connected ||
          tx.from?.toLowerCase() !== selected.toLowerCase() ||
          !approved.has(tx.to?.toLowerCase())
        )
          throw problem('Unapproved transaction in local rehearsal', 4100);
        if (rejectNext) {
          rejectNext = false;
          throw problem('User rejected the request', 4001);
        }
        if (holdNext) {
          holdNext = false;
          heldTransaction = { ...tx };
          await new Promise((resolve) => {
            releaseTransaction = resolve;
          });
        }
      } else if (!reads.has(method)) throw problem('Unimplemented local wallet method ' + method, 4200);
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      const reply = await response.json();
      if (reply.error) throw problem(reply.error.message, reply.error.code);
      return reply.result;
    }
  };
  if (namedWallet) {
    // Keep an installed browser extension out of this disposable site's account choices.
    const info = {
      uuid: crypto.randomUUID(),
      name: 'Swarmvent test wallet',
      rdns: 'localhost.swarmvent',
      icon: location.origin + '/assets/door.svg'
    };
    const announce = () =>
      window.dispatchEvent(
        new CustomEvent('eip6963:announceProvider', { detail: { info, provider: wallet } })
      );
    window.addEventListener(
      'eip6963:announceProvider',
      (event) => {
        if (event.detail?.provider !== wallet) event.stopImmediatePropagation();
      },
      true
    );
    window.addEventListener('eip6963:requestProvider', announce);
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted) return;
      selected = sessionStorage.getItem(prefix + 'account') || account;
      connected = sessionStorage.getItem(prefix + 'consent') === 'yes';
      emit('accountsChanged', connected ? [selected] : []);
    });
    announce();
  } else {
    Object.defineProperty(window, 'ethereum', { value: wallet });
  }
  window.rehearsalWallet = {
    requests,
    delayConnection() {
      delayConnection = true;
    },
    declineConnection() {
      if (!rejectConnection) throw Error('There is no connection request to decline');
      rejectConnection(problem('User declined wallet connection', 4001));
      rejectConnection = undefined;
    },
    rejectNext() {
      rejectNext = true;
    },
    holdNextTransaction() {
      holdNext = true;
    },
    get heldTransaction() {
      return heldTransaction;
    },
    confirmHeldTransaction() {
      if (!releaseTransaction) throw Error('There is no transaction to confirm');
      releaseTransaction();
      releaseTransaction = undefined;
      heldTransaction = undefined;
    },
    select(address) {
      if (!permitted.has(address.toLowerCase())) throw Error('Unknown test account');
      selected = address;
      sessionStorage.setItem(prefix + 'account', address);
      if (connected) emit('accountsChanged', [address]);
    },
    get selected() {
      return selected;
    }
  };
}
