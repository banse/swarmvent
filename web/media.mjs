// Resolve the accepted IMD files for one delivered door. The browser loads the media
// itself. Passing its failed URLs picks another source without downloading a film twice.
const IMD_GATEWAY = 'https://imd-ipfs.xyz/ipfs/';
const IMD_API = 'https://api.imd.fun/';
const HASH = /^0x[0-9a-f]{64}$/i;
const IMAGE = /\.(?:apng|avif|bmp|gif|jpe?g|png|svg|webp)$/i;
const VIDEO = /\.(?:m4v|mov|mp4|ogv|webm)$/i;
const MAX_JSON_BYTES = 2 * 1024 * 1024;

function isLocal(host) {
  return host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

function isPrivate(host) {
  if (host.startsWith('[')) return /^\[(?:0*:|f[cd]|fe[89ab])/i.test(host);
  return !host.includes('.') || host.endsWith('.local') || host.endsWith('.localhost') ||
    /^(?:0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\./.test(host);
}

function endpoint(value) {
  const u = new URL(value);
  if (u.username || u.password || u.search || u.hash ||
      (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal(u.hostname)))) {
    throw Error('Use an HTTPS media endpoint or a local rehearsal origin.');
  }
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return u;
}

function cleanPath(path) {
  // URL normalizes traversal before callers can inspect it. Check the input first,
  // including encoded separators that a gateway or its reverse proxy might decode.
  try {
    return path.split('/').every(part => {
      while (true) {
        if (part === '.' || part === '..' || /[/\\\u0000-\u001f\u007f]/.test(part)) return false;
        if (!/%[a-f0-9]{2}/i.test(part)) return true;
        part = decodeURIComponent(part);
      }
    });
  } catch { return false; }
}

function mediaUrls(gateway, api) {
  const localOrigins = new Set([api, gateway].filter(u => isLocal(u.hostname)).map(u => u.origin));
  function http(raw, relativeTo) {
    if (typeof raw !== 'string' || !raw || raw.trim() !== raw || raw.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(raw)) return null;
    const path = raw.replace(/^https?:\/\/[^/?#]+/i, '').split(/[?#]/)[0];
    if (!cleanPath(path)) return null;
    try {
      const url = new URL(raw, relativeTo);
      const local = localOrigins.has(url.origin);
      if (url.username || url.password || (!local && isPrivate(url.hostname)) ||
          (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) return null;
      return url.href;
    } catch { return null; }
  }
  function ipfs(raw) {
    if (typeof raw !== 'string') return null;
    const match = /^ipfs:\/\/(?:ipfs\/)?([A-Za-z0-9]+)(?:\/([^?#]*))?$/.exec(raw);
    if (!match || !cleanPath(match[2] || '')) return null;
    return new URL(match[1] + '/' + (match[2] || ''), gateway).href;
  }
  function asset(raw, relativeTo) {
    return ipfs(raw) || http(raw, relativeTo);
  }
  return {http, ipfs, asset};
}

async function readJson(url, {fetchImpl, timeoutMs, signal}, expectedHash) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetchImpl(url, {credentials: 'omit', redirect: 'error', signal: requestSignal, headers: {Accept: 'application/json'}});
  if (!response.ok) throw Error('The delivery service has not returned this record.');
  if (Number(response.headers.get('content-length')) > MAX_JSON_BYTES) throw Error('The delivery record is too large.');
  const chunks = [];
  let length = 0;
  const reader = response.body?.getReader();
  if (!reader) throw Error('The delivery record was empty.');
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_JSON_BYTES) {
        await reader.cancel();
        throw Error('The delivery record is too large.');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let position = 0;
  for (const part of chunks) {
    bytes.set(part, position);
    position += part.length;
  }
  if (expectedHash) {
    const {keccak256} = await import('./vendor/ethers.mjs');
    if (!HASH.test(expectedHash) || keccak256(bytes) !== expectedHash.toLowerCase()) {
      throw Error('The delivered record does not match its onchain hash.');
    }
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function fileKind(file) {
  const mediaType = String(file.mediaType || '').toLowerCase().split(';')[0];
  if (mediaType.startsWith('image/')) return 'image';
  if (mediaType.startsWith('video/')) return 'video';
  if (mediaType && mediaType !== 'application/octet-stream') return null;
  const path = String(file.path || file.url || '').split(/[?#]/)[0];
  if (IMAGE.test(path)) return 'image';
  if (VIDEO.test(path)) return 'video';
  return null;
}

function applyFiles(record, directory, assets, urls, api, keep, isFilm) {
  if (!record || record.complete === false || (record.state && record.state !== 'completed')) return;
  const groups = [];
  if (Array.isArray(record.files)) groups.push([record.files, directory]);
  const media = record.delivery?.media;
  if (media?.cid && Array.isArray(media.files)) groups.push([media.files, urls.ipfs('ipfs://' + media.cid + '/')]);
  for (const [files, base] of groups) {
    for (const kind of (isFilm ? ['video','image'] : ['image'])) {
      if (assets[kind]) continue;
      const name = kind === 'video' ? 'video' : isFilm ? 'poster' : 'print';
      const ranked = files.filter(file => file && fileKind(file) === kind);
      const priority = file => file.name === name || String(file.path || '').split('/').pop()?.split('.')[0] === name ? 0 : 1;
      ranked.sort((a, b) => priority(a) - priority(b));
      for (const file of ranked) {
        const relative = typeof file.path === 'string' && !/^(?:[a-z][\w+.-]*:|\/)/i.test(file.path) && cleanPath(file.path);
        if (base && relative) keep(kind, urls.http(file.path, base));
        keep(kind, urls.asset(file.url, api));
        if (assets[kind]) break;
      }
    }
  }
}

function locateResult(resultUri, urls, api) {
  if (typeof resultUri !== 'string') return {};
  let ipfs = urls.ipfs(resultUri);
  const snapshot = /^\/?intake-results\/[a-z\d_-]+$/i.test(resultUri);
  const href = ipfs || (snapshot ? urls.http(resultUri.replace(/^\//, ''), api) : urls.http(resultUri));
  if (!href) return {};
  const resultUrl = new URL(href);
  if (!ipfs) {
    const path = /^\/ipfs\/([A-Za-z0-9]+)(\/.*)?$/.exec(resultUrl.pathname);
    if (path) ipfs = urls.ipfs('ipfs://' + path[1] + (path[2] || '/'));
  }
  const source = new URL(ipfs || href);
  if (IMAGE.test(source.pathname)) return {image: source.href};
  if (VIDEO.test(source.pathname)) return {video: source.href};
  if (!ipfs) return {manifest: source.href};
  const json = /\.json$/i.test(source.pathname);
  if (!json && !source.pathname.endsWith('/')) source.pathname += '/';
  const directory = new URL('./', source).href;
  return {
    directory,
    canonical: !json || source.pathname.endsWith('/result.json'),
    manifest: json ? source.href : new URL('result.json', directory).href,
  };
}

export function deliveryRecordUrl(uri, {gateway = IMD_GATEWAY, apiBase = IMD_API} = {}) {
  const api = endpoint(apiBase), ipfs = endpoint(gateway);
  if (ipfs.pathname === '/') ipfs.pathname = '/ipfs/';
  const {manifest} = locateResult(uri,mediaUrls(ipfs,api),api);
  if (!manifest) return null;
  const url = new URL(manifest);
  if (url.origin === ipfs.origin && url.pathname.startsWith(ipfs.pathname)) return url.href;
  const receipts = new URL('intake-results/',api);
  return url.href.startsWith(receipts.href) && /^[a-z\d_-]+$/i.test(url.href.slice(receipts.href.length)) ? url.href : null;
}

async function jobResult(door, config) {
  const {api, signal} = config;
  signal?.throwIfAborted();
  const tx = door.orderingTx || await door.getOrderingTx?.();
  const chainId = Number(door.chainId ?? 1);
  if (!HASH.test(tx) || !Number.isSafeInteger(chainId) || chainId < 1) throw Error('The ordering transaction is unavailable.');
  const receipt = await readJson(new URL('intake/' + chainId + '/' + tx, api).href, config);
  if ((receipt.chainId != null && Number(receipt.chainId) !== chainId) ||
      (receipt.transactionHash && receipt.transactionHash.toLowerCase() !== tx.toLowerCase())) throw Error('The intake receipt does not match this transaction.');
  const entries = Array.isArray(receipt.entries) ? receipt.entries : [];
  const entry = door.requestId
    ? entries.find(item => item?.requestId?.toLowerCase() === door.requestId.toLowerCase())
    : entries.length === 1 ? entries[0] : null;
  const admission = entry?.admission?.result;
  if ((entry?.completion?.resultHash && door.resultHash && entry.completion.resultHash.toLowerCase() !== door.resultHash.toLowerCase()) ||
      (admission?.kind && admission.kind !== 'job') || !/^[a-z\d_-]{1,128}$/i.test(admission?.jobId || '')) {
    throw Error('The matching intake record has no accepted job yet.');
  }
  const job = await readJson(new URL('jobs/' + admission.jobId + '/result', api).href, config);
  if (job.jobId && job.jobId !== admission.jobId) throw Error('The result belongs to another job.');
  return job;
}

export function createMediaResolver({gateway = IMD_GATEWAY, apiBase = IMD_API, fetchImpl = globalThis.fetch, timeoutMs = 8000} = {}) {
  const api = endpoint(apiBase);
  const ipfsGateway = endpoint(gateway);
  if (ipfsGateway.pathname === '/') ipfsGateway.pathname = '/ipfs/';
  const urls = mediaUrls(ipfsGateway, api);
  return async function resolveArtwork(door, {failedUrls = [], signal} = {}) {
    signal?.throwIfAborted();
    const day = Number(door.day);
    if (!Number.isInteger(day) || day < 1 || day > 24) throw Error('Choose a door from 1 to 24.');
    const isFilm = day === 6 || day === 24;
    const failed = new Set(failedUrls);
    const assets = {image: null, video: null};
    const keep = (kind, url) => { if (!assets[kind] && url && !failed.has(url)) assets[kind] = url; };
    const alt = 'Advent ' + (isFilm ? 'film poster' : 'illustration') + ' for Door ' + String(day).padStart(2, '0') + '.';
    const artwork = () => {
      if (!assets.image && !assets.video) throw Error('The delivered artwork is unavailable. Try loading it again.');
      return {...assets,thumbnail:assets.image,videoUnavailable:isFilm && !assets.video,alt};
    };
    if (door.ownerMedia) {
      keep('image', urls.asset(door.ownerMedia.image));
      if (isFilm) keep('video', urls.asset(door.ownerMedia.animation));
      return artwork();
    }
    const complete = () => Boolean(assets.image && (!isFilm || assets.video));
    const config = {api, fetchImpl, timeoutMs, signal};
    const result = locateResult(door.resultUri, urls, api);
    keep('image', result.image);
    if (isFilm) keep('video', result.video);
    if (result.canonical) {
      keep('image', new URL(isFilm ? 'artifacts/poster.png' : 'artifacts/print.png', result.directory).href);
      if (isFilm) keep('video', new URL('artifacts/video.mp4', result.directory).href);
    }
    if (!complete() && result.manifest) {
      try {
        const record = await readJson(result.manifest, config, door.resultHash);
        applyFiles(record, result.directory, assets, urls, api, keep, isFilm);
      } catch { signal?.throwIfAborted(); }
    }
    if (!complete() && (door.orderingTx || door.getOrderingTx)) {
      try {
        const record = await jobResult(door, config);
        applyFiles(record, null, assets, urls, api, keep, isFilm);
      } catch { signal?.throwIfAborted(); }
    }
    return artwork();
  };
}
