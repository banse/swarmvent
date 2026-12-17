// Resolve the accepted IMD files for one delivered door. The browser loads the media
// itself. Passing its failed URLs picks another source without downloading a film twice.
const IMD_GATEWAY = 'https://imd-ipfs.xyz/ipfs/';
const IMD_API = 'https://api.imd.fun/';
const HASH = /^0x[0-9a-f]{64}$/i;
const JOB_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const IMAGE = /\.(?:apng|avif|bmp|gif|jpe?g|png|svg|webp)$/i;
const VIDEO = /\.(?:m4v|mov|mp4|ogv|webm)$/i;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
// The IMD gateway resizes raster images on request (measured 2026-12-17: ?img-width=256&img-format=webp turns a 3.4-4.0 MB
// print.png into a 35 KB WebP). Door windows show THUMB_WIDTH, the door panel PREVIEW_WIDTH, the full-size view the original.
const RESIZABLE = /\.(?:jpe?g|png|webp|avif)$/i;
const THUMB_WIDTH = 256, PREVIEW_WIDTH = 1024;

function isLocal(host) {
  return host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

function isPrivate(host) {
  host = host.replace(/\.$/,'');
  if (host.startsWith('[')) return /^\[(?:0*:|f[cd]|fe[89ab])/i.test(host);
  return !host.includes('.') || host.endsWith('.local') || host.endsWith('.localhost') ||
    /^(?:0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\./.test(host);
}

function endpoint(value, publicUrl, chainId) {
  const u = new URL(value);
  const loopback = chainId !== 1 && isLocal(u.hostname) && ['http:','https:'].includes(u.protocol);
  if (u.username || u.password || u.search || u.hash ||
      (u.origin !== new URL(publicUrl).origin && !loopback)) {
    throw Error('Use the official HTTPS media endpoint or a local rehearsal origin.');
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

function mediaUrls({gateway:gatewayUrl = IMD_GATEWAY, apiBase = IMD_API, chainId} = {}) {
  const gateway = endpoint(gatewayUrl, IMD_GATEWAY, chainId), api = endpoint(apiBase, IMD_API, chainId);
  if (gateway.pathname === '/') gateway.pathname = '/ipfs/';
  const localOrigins = new Set([api, gateway].filter(u => isLocal(u.hostname)).map(u => u.origin));
  function trusted(href) {
    if (!href) return false;
    const origin = new URL(href).origin;
    return origin === gateway.origin || origin === api.origin;
  }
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
  // A smaller copy of a gateway raster image, or the image itself when the gateway cannot make one or that copy failed.
  function sized(href, width, failed) {
    if (!href) return href;
    const url = new URL(href);
    if (url.origin !== gateway.origin || !url.pathname.startsWith(gateway.pathname) || url.search || !RESIZABLE.test(url.pathname)) return href;
    url.search = '?img-width=' + width + '&img-format=webp';
    return failed?.has(url.href) ? href : url.href;
  }
  return {http, ipfs, asset, trusted, sized, gateway, api};
}

// Apply the same origin check when assigning a source to an image, poster or film.
// The preview artwork uses relative paths so both root and subdirectory hosts work.
export function displayArtwork(art, config) {
  if (!art) return null;
  const urls = mediaUrls(config);
  function source(raw) {
    if (typeof raw === 'string' && /^\.\/assets\/[a-z\d_./-]+$/i.test(raw) && cleanPath(raw.slice(2))) return raw;
    const href = urls.http(raw);
    return urls.trusted(href) ? href : null;
  }
  const image = source(art.image), video = source(art.video);
  const externalLinks = [];
  for (const {kind,href:raw} of [...(art.externalLinks || []),{kind:'image',href:art.image},{kind:'video',href:art.video}]) {
    const href = urls.http(raw);
    if (href && !urls.trusted(href) && ['record','image','video'].includes(kind) &&
        !externalLinks.some(link => link.href === href && link.kind === kind)) externalLinks.push({kind,href});
  }
  return {...art, image, video, thumbnail:source(art.thumbnail) || image, preview:source(art.preview) || image, externalLinks};
}

async function readJson(url, {urls, fetchImpl, timeoutMs, signal}, expectedHash) {
  if (!urls.trusted(url)) throw Error('This delivery record is hosted externally.');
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
    const {keccak256} = await import('./assets/ethers.mjs');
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
  if (!urls.trusted(href)) {
    const kind = IMAGE.test(resultUrl.pathname) ? 'image' : VIDEO.test(resultUrl.pathname) ? 'video' : 'record';
    return {external:{kind,href}};
  }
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

function locateDoor(door, urls) {
  if (!door.ownerMedia) return locateResult(door.resultUri,urls,urls.api);
  return {
    image:urls.asset(door.ownerMedia.image),
    video:[6,24].includes(Number(door.day)) ? urls.asset(door.ownerMedia.animation) : null,
  };
}

// An approved file can still redirect elsewhere. A visitor can open its original
// URI after an embed fails, without the page following that redirect on its own.
export function deliveryFileLinks(door, config) {
  const {image,video,external} = locateDoor(door,mediaUrls(config));
  if (external) return [external];
  return [{kind:'image',href:image},{kind:'video',href:video}].filter(link=>link.href);
}

export function deliveryRecordUrl(uri, config) {
  const urls = mediaUrls(config);
  const {api,gateway:ipfs} = urls;
  const {manifest} = locateResult(uri,urls,api);
  if (!manifest) return null;
  const url = new URL(manifest);
  if (url.origin === ipfs.origin && url.pathname.startsWith(ipfs.pathname)) return url.href;
  const receipts = new URL('intake-results/',api);
  return url.href.startsWith(receipts.href) && /^[a-z\d_-]+$/i.test(url.href.slice(receipts.href.length)) ? url.href : null;
}

async function intakeEntry(door, config) {
  const {api, signal} = config;
  signal?.throwIfAborted();
  const tx = door.orderingTx || await door.getOrderingTx?.();
  const chainId = Number(door.chainId ?? 1);
  if (!HASH.test(tx) || !Number.isSafeInteger(chainId) || chainId < 1) throw Error('The ordering transaction is unavailable.');
  const receipt = await readJson(new URL('intake/' + chainId + '/' + tx, api).href, config);
  if ((receipt.chainId != null && Number(receipt.chainId) !== chainId) ||
      (receipt.transactionHash && receipt.transactionHash.toLowerCase() !== tx.toLowerCase())) throw Error('The intake receipt does not match this transaction.');
  const entries = Array.isArray(receipt.entries) ? receipt.entries : [];
  const matches = door.requestId
    ? entries.filter(item => item?.requestId?.toLowerCase() === door.requestId.toLowerCase()) : entries;
  const entry = matches.length === 1 ? matches[0] : null;
  const admission = entry?.admission?.result;
  if ((entry?.completion?.resultHash && door.resultHash && entry.completion.resultHash.toLowerCase() !== door.resultHash.toLowerCase()) ||
      (admission?.kind && admission.kind !== 'job') || !/^[a-z\d_-]{1,128}$/i.test(admission?.jobId || '')) {
    throw Error('The matching intake record has no accepted job yet.');
  }
  return entry;
}

async function jobResult(entry, config) {
  const {jobId} = entry.admission.result;
  const job = await readJson(new URL('jobs/' + jobId + '/result', config.api).href, config);
  if (job.jobId && job.jobId !== jobId) throw Error('The result belongs to another job.');
  return job;
}

function jobUuid(value) {
  return typeof value === 'string' && JOB_UUID.test(value) ? value.toLowerCase() : null;
}

function manifestJobId(record, directory, door, urls) {
  const jobId = jobUuid(record?.jobId);
  if (!jobId) return null;
  const owner = door.ownerMedia && locateDoor(door,urls);
  const isFilm = [6,24].includes(Number(door.day));
  const matched = {};
  applyFiles(record,directory,matched,urls,urls.api,(kind,href) => {
    if (href && (!owner || owner[kind] === href)) matched[kind] = href;
  },isFilm);
  if (owner && (!matched.image || (isFilm && !matched.video))) return null;
  return matched.image || matched.video ? jobId : null;
}

// Door details request this separately so showing the house or its artwork never waits for provenance.
export function createArtworkJobResolver({gateway, apiBase, chainId, fetchImpl = globalThis.fetch, timeoutMs = 8000} = {}) {
  const urls = mediaUrls({gateway,apiBase,chainId});
  return async function resolveJob(door, {signal} = {}) {
    signal?.throwIfAborted();
    // An ordered or failed door links the job of its own current request as soon as the Intake record names it (owner,
    // 2026-12-17: "add the job explorer link to the door details once job id and url is available"). No artwork is
    // credited here, so the record only has to match the door's request and name a job.
    if ((door.status === 'funded' || door.status === 'failed') && Number(door.chainId ?? chainId) === 1) {
      if (!HASH.test(door.requestId) || !(door.orderingTx || door.getOrderingTx)) return null;
      try {
        const entry = await intakeEntry({...door, resultHash: null}, {urls, api:urls.api, fetchImpl, timeoutMs, signal});
        return jobUuid(entry.admission.result.jobId);
      } catch { signal?.throwIfAborted(); }
      return null;
    }
    if (door.status !== 'delivered' || Number(door.chainId ?? chainId) !== 1 ||
        !HASH.test(door.resultHash) || /^0x0{64}$/i.test(door.resultHash)) return null;
    const config = {urls, api:urls.api, fetchImpl, timeoutMs, signal};
    const {manifest,directory} = locateResult(door.resultUri,urls,urls.api);
    if (manifest) {
      try {
        const record = await readJson(manifest,config,door.resultHash);
        const jobId = manifestJobId(record,directory,door,urls);
        if (jobId) return jobId;
      } catch { signal?.throwIfAborted(); }
    }
    if (!HASH.test(door.requestId) || !(door.orderingTx || door.getOrderingTx)) return null;
    try {
      const entry = await intakeEntry(door,config);
      const {completion,admission} = entry;
      if (entry.state !== 'completed' || completion?.state !== 'confirmed' || completion.status !== 0 ||
          completion.delivered !== true || completion.resultHash?.toLowerCase() !== door.resultHash.toLowerCase() ||
          admission.result.kind !== 'job' || !jobUuid(admission.result.jobId)) return null;
      const record = await jobResult(entry,config);
      if (record.state !== 'completed' && record.complete !== true) return null;
      return manifestJobId(record,directory,door,urls);
    } catch { signal?.throwIfAborted(); }
    return null;
  };
}

export function createMediaResolver({gateway, apiBase, chainId, fetchImpl = globalThis.fetch, timeoutMs = 8000} = {}) {
  const urls = mediaUrls({gateway,apiBase,chainId});
  const {api} = urls;
  return async function resolveArtwork(door, {failedUrls = [], signal} = {}) {
    signal?.throwIfAborted();
    const day = Number(door.day);
    if (!Number.isInteger(day) || day < 1 || day > 24) throw Error('Choose a door from 1 to 24.');
    const isFilm = day === 6 || day === 24;
    const failed = new Set(failedUrls);
    const assets = {image: null, video: null};
    const links = new Map();
    const keep = (kind, url) => {
      if (!url || failed.has(url)) return;
      if (!urls.trusted(url)) {
        if (!links.has(kind)) links.set(kind,url);
      } else if (!assets[kind]) assets[kind] = url;
    };
    const alt = 'Advent ' + (isFilm ? 'film poster' : 'illustration') + ' for Door ' + String(day).padStart(2, '0') + '.';
    const artwork = () => {
      const externalLinks = Array.from(links, ([kind,href]) => ({kind,href}));
      if (!assets.image && !assets.video && !externalLinks.length) throw Error('The delivered artwork is unavailable. Try loading it again.');
      return {...assets,thumbnail:urls.sized(assets.image,THUMB_WIDTH,failed),preview:urls.sized(assets.image,PREVIEW_WIDTH,failed),
        videoUnavailable:isFilm && !assets.video && !links.has('video'),alt,externalLinks};
    };
    const result = locateDoor(door,urls);
    if (result.external) keep(result.external.kind,result.external.href);
    keep('image', result.image);
    if (isFilm) keep('video', result.video);
    if (door.ownerMedia) return artwork();
    const complete = () => Boolean(assets.image && (!isFilm || assets.video));
    const config = {api, urls, fetchImpl, timeoutMs, signal};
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
        const entry = await intakeEntry(door, config);
        const record = await jobResult(entry, config);
        applyFiles(record, null, assets, urls, api, keep, isFilm);
      } catch { signal?.throwIfAborted(); }
    }
    return artwork();
  };
}
