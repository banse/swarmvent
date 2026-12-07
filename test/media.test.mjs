import test from 'node:test';
import assert from 'node:assert/strict';
import {keccak256, toUtf8Bytes} from 'ethers';
import {createArtworkJobResolver, createMediaResolver, deliveryRecordUrl} from '../web/media.mjs';

const cid = 'bafybeigcf6r7bpxxsqh6ublkqx5a5wqpn65umksfdhlluidn4delt2vazq';
const gateway = 'https://imd-ipfs.xyz/ipfs/';
const api = 'https://api.imd.fun/';
const tx = '0x' + 'a'.repeat(64);
const requestId = '0x' + 'b'.repeat(64);
const resultUri = 'ipfs://' + cid + '/result.json';
const print = gateway + cid + '/artifacts/print.png';
const imageHash = 'b94aac60dc41cdbd3059ac7410a3d2bef94f751b7d0fe6041a0c2160a0beab41';
const videoHash = 'd847a1324ae110b6e098753e0671b980e5907bf4b3daa3948fa6ecd3b39409dd';
const imageJob = 'c10499b5-b489-4efe-b2cc-584b3fee1c16';
const filmJob = 'e4fa36e9-82c5-4bc4-a0d8-ee3ff28267a4';
// Public IMD results for these jobs use extensionless artifact URLs and renamed output paths.
const imageFile = {name: 'image', path: 'artifacts/image.png', hash: imageHash, mediaType: 'image/png', bytes: 3726875, url: api + 'artifacts/' + imageHash};
const videoFile = {name: 'video', path: 'artifacts/video-v2.mp4', hash: videoHash, mediaType: 'video/mp4', bytes: 1042011, url: api + 'artifacts/' + videoHash};
const door = {day: 1, chainId: 1, requestId, resultUri};

test('a delivery record can be opened as a page when browser API reads fail', () => {
  const uri = 'https://api.imd.fun/intake-results/16f55699-008c-4125-8d9f-c5500328ae25';
  assert.equal(deliveryRecordUrl(uri),uri);
  assert.equal(deliveryRecordUrl('/intake-results/id'),api + 'intake-results/id');
  assert.equal(deliveryRecordUrl(resultUri),gateway + cid + '/result.json');
  for (const other of ['data:text/html,hi','https://unrelated.example','http://127.0.0.1/x','https://api.imd.fun/elsewhere']) assert.equal(deliveryRecordUrl(other),null);
});
const intake = (jobId = imageJob) => ({
  chainId: 1, transactionHash: tx, entries: [
    {requestId: '0x' + 'e'.repeat(64), state: 'completed', admission: {result: {kind: 'job', jobId: 'wrong-job'}}},
    {requestId, kind: 'request', state: 'completed', admission: {result: {kind: 'job', jobId}}},
  ],
});
function serve(routes = {}) {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push(url);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    const reply = routes[url];
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply.clone();
    return reply === undefined ? new Response('Missing', {status: 404}) : Response.json(reply);
  };
  return {fetchImpl, requests};
}

test('artwork job attribution reads the exact onchain result and follows its job ID for prints and films', async () => {
  for (const [day, jobId, files] of [[1, imageJob, [imageFile]], [6, filmJob, [imageFile, videoFile]]]) {
    const body = JSON.stringify({complete: true, state: 'completed', jobId, projectId: 'another-project', files});
    const mock = serve({[gateway + cid + '/result.json']: new Response(body)});
    const lookup = createArtworkJobResolver(mock);
    const delivered = {...door, day, status:'delivered', resultHash:keccak256(toUtf8Bytes(body))};
    assert.equal(await lookup(delivered), jobId);
    assert.deepEqual(mock.requests, [gateway + cid + '/result.json']);
    assert.equal(await lookup({...delivered, resultHash:'0x' + '1'.repeat(64)}), null);
  }
});

test('a confirmed Intake completion identifies the winning artwork job when the result gateway is unavailable', async () => {
  const resultHash = '0x' + '1'.repeat(64);
  const receipt = intake();
  receipt.entries[1].completion = {state:'confirmed', status:0, delivered:true, resultHash, uri:resultUri};
  const route = api + 'intake/1/' + tx;
  const result = api + 'jobs/' + imageJob + '/result';
  const accepted = {jobId:imageJob,state:'completed',complete:true,files:[imageFile]};
  const mock = serve({[route]:receipt,[result]:accepted});
  const lookup = createArtworkJobResolver(mock);
  assert.equal(await lookup({...door, status:'delivered', resultHash, getOrderingTx:async () => tx}), imageJob);
  assert.deepEqual(mock.requests, [gateway + cid + '/result.json', route, result]);
  const delivered = {...door, status:'delivered', resultHash, orderingTx:tx, resultUri:''};
  for (const change of [
    {state:'admitted'}, {requestId:'0x' + 'f'.repeat(64)},
    {completion:{...receipt.entries[1].completion,resultHash:'0x' + '2'.repeat(64)}},
    {completion:{...receipt.entries[1].completion,delivered:false}},
    {completion:{...receipt.entries[1].completion,status:1}},
    {admission:{result:{kind:'job',jobId:'wrong/route'}}},
  ]) {
    const variant = {...receipt, entries:[{...receipt.entries[1],...change}]};
    const invalid = serve({[route]:variant,[result]:accepted});
    assert.equal(await createArtworkJobResolver(invalid)(delivered), null);
    assert.deepEqual(invalid.requests,[route]);
  }
  const ambiguous = {...receipt, entries:[...receipt.entries,receipt.entries[1]]};
  assert.equal(await createArtworkJobResolver(serve({[route]:ambiguous,[result]:accepted}))(delivered), null);
});

test('an owner override is credited only when the committed result lists the same artwork', async () => {
  const body = JSON.stringify({complete:true,state:'completed',jobId:filmJob,files:[imageFile,videoFile]});
  const mock = serve({[gateway + cid + '/result.json']:new Response(body)});
  const lookup = createArtworkJobResolver(mock);
  const delivered = {...door,day:24,status:'delivered',resultHash:keccak256(toUtf8Bytes(body))};
  const media = {image:'ipfs://' + cid + '/' + imageFile.path, animation:videoFile.url};
  assert.equal(await lookup({...delivered,ownerMedia:media}),filmJob);
  assert.equal(await lookup({...delivered,ownerMedia:{...media,image:'https://example.org/replacement.png'}}),null);
  assert.equal(await lookup({...delivered,ownerMedia:{...media,animation:gateway + cid + '/other.mp4'}}),null);
});

test('a gateway outage can still attribute owner media by its exact accepted artifact', async () => {
  const resultHash = '0x' + '1'.repeat(64);
  const receipt = intake();
  receipt.entries[1].completion = {state:'confirmed',status:0,delivered:true,resultHash,uri:resultUri};
  const mock = serve({
    [api + 'intake/1/' + tx]:receipt,
    [api + 'jobs/' + imageJob + '/result']:{jobId:imageJob,state:'completed',files:[imageFile]},
  });
  const lookup = createArtworkJobResolver(mock);
  const corrected = {...door,status:'delivered',resultHash,orderingTx:tx,ownerMedia:{image:imageFile.url,animation:''}};
  assert.equal(await lookup(corrected),imageJob);
  assert.equal(await lookup({...corrected,ownerMedia:{image:api + 'artifacts/' + videoHash}}),null);
});

test('a hash-verified empty snapshot can identify an owner correction through the accepted job artifact', async () => {
  const uri = api + 'intake-results/snapshot';
  const snapshot = JSON.stringify({jobId:imageJob,state:'completed',complete:true,files:[]});
  const resultHash = keccak256(toUtf8Bytes(snapshot));
  const receipt = intake();
  receipt.entries[1].completion = {state:'confirmed',status:0,delivered:true,resultHash,uri};
  const route = api + 'intake/1/' + tx, result = api + 'jobs/' + imageJob + '/result';
  const mock = serve({[uri]:new Response(snapshot),[route]:receipt,
    [result]:{jobId:imageJob,state:'completed',complete:true,files:[imageFile]}});
  const lookup = createArtworkJobResolver(mock);
  const corrected = {...door,status:'delivered',resultUri:uri,resultHash,orderingTx:tx,ownerMedia:{image:imageFile.url,animation:''}};
  assert.equal(await lookup(corrected),imageJob);
  assert.deepEqual(mock.requests,[uri,route,result]);
});

test('a confirmed Intake without accepted artwork cannot credit a normal door to its job', async () => {
  const resultHash = '0x' + '1'.repeat(64);
  const receipt = intake();
  receipt.entries[1].completion = {state:'confirmed',status:0,delivered:true,resultHash,uri:resultUri};
  const route = api + 'intake/1/' + tx, result = api + 'jobs/' + imageJob + '/result';
  const delivered = {...door,status:'delivered',resultUri:'',resultHash,orderingTx:tx};
  const accepted = {jobId:imageJob,state:'completed',complete:true,files:[]};
  for (const candidate of [accepted, {...accepted,files:[{path:'notes.txt',mediaType:'text/plain'}]},
    {...accepted,state:'executing',complete:false,files:[imageFile]}]) {
    const mock = serve({[route]:receipt,[result]:candidate});
    assert.equal(await createArtworkJobResolver(mock)(delivered),null);
    assert.deepEqual(mock.requests,[route,result]);
  }
});

test('artwork job links require a delivered production door and verifiable provenance', async () => {
  const mock = serve();
  const lookup = createArtworkJobResolver(mock);
  const data = {...door,status:'delivered',resultHash:'0x' + '1'.repeat(64)};
  assert.equal(await lookup({...data,status:'funded'}),null);
  assert.equal(await lookup({...data,chainId:31337}),null);
  assert.equal(await lookup({...data,resultUri:'https://example.org/result.json'}),null);
  assert.deepEqual(mock.requests,[]);
  await assert.rejects(lookup(data,{signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.deepEqual(mock.requests,[]);
});

test('owner media replaces a stale receipt and uses the exact supplied IPFS image and animation paths', async () => {
  const mock = serve();
  const resolve = createMediaResolver(mock);
  const poster = 'ipfs://' + cid + '/correct/poster.avif';
  const animation = api + 'artifacts/' + videoHash;
  const media = {image:poster,animation};
  const film = await resolve({...door,day:6,ownerMedia:media});
  assert.equal(film.image,gateway + cid + '/correct/poster.avif');
  assert.equal(film.video,animation);
  const picture = await resolve({...door,ownerMedia:{image:imageFile.url,animation:''}});
  assert.equal(picture.image,imageFile.url);
  assert.deepEqual(mock.requests,[]);
  await assert.rejects(resolve({...door,ownerMedia:{image:'javascript:alert(1)',animation:''}}));
  await assert.rejects(resolve({...door,ownerMedia:{image:imageFile.url,animation:''}},{failedUrls:[imageFile.url]}));
  assert.deepEqual(mock.requests,[]);
});

test('a delivered film with owner media retains a working poster or film if its companion fails', async () => {
  const resolve = createMediaResolver(serve());
  const delivery = {...door,day:24,ownerMedia:{image:imageFile.url,animation:videoFile.url}};
  assert.equal((await resolve(delivery,{failedUrls:[imageFile.url]})).video,videoFile.url);
  const still = await resolve(delivery,{failedUrls:[videoFile.url]});
  assert.equal(still.image,imageFile.url);
  assert.equal(still.video,null);
  await assert.rejects(resolve(delivery,{failedUrls:[videoFile.url,imageFile.url]}));
});

test('canonical square illustration and film load directly from their IPFS directory without API or log reads', async () => {
  const mock = serve();
  const resolve = createMediaResolver(mock);
  const picture = await resolve({...door, getOrderingTx: () => { throw Error('No log reads needed'); }});
  assert.equal(picture.image, print);
  assert.equal(picture.thumbnail, print);
  assert.equal(picture.video, null);
  const film = await resolve({...door, day: 24, resultUri: 'ipfs://' + cid + '/nested/result.json'});
  assert.equal(film.image, gateway + cid + '/nested/artifacts/poster.png');
  assert.equal(film.video, gateway + cid + '/nested/artifacts/video.mp4');
  assert.deepEqual(mock.requests, []);
});

test('a failing image gateway follows the exact ordering transaction and matching request to the accepted file', async () => {
  const {fetchImpl, requests} = serve({
    [api + 'intake/1/' + tx]: intake(),
    [api + 'jobs/' + imageJob + '/result']: {jobId: imageJob, state: 'completed', complete: true, source: [], files: [imageFile]},
  });
  let logReads = 0;
  const resolve = createMediaResolver({fetchImpl});
  const result = await resolve({...door, getOrderingTx: async () => {logReads++; return tx;}}, {failedUrls: [print]});
  assert.equal(result.image, imageFile.url);
  assert.equal(logReads, 1);
  assert.deepEqual(requests, [gateway + cid + '/result.json', api + 'intake/1/' + tx, api + 'jobs/' + imageJob + '/result']);
});

test('a renamed artifact in an IPFS result uses its directory, then its accepted download URL on browser error', async () => {
  const resolve = createMediaResolver(serve({[gateway + cid + '/result.json']: {jobId: imageJob, files: [imageFile]}}));
  const renamed = gateway + cid + '/artifacts/image.png';
  assert.equal((await resolve(door, {failedUrls: [print]})).image, renamed);
  assert.equal((await resolve(door, {failedUrls: [print, renamed]})).image, imageFile.url);
});

test('an unpinned Intake snapshot validates its exact published bytes against the onchain keccak and resolves relative to the API', async () => {
  const {keccak256, toUtf8Bytes} = await import('../web/assets/ethers.mjs');
  const snapshot = JSON.stringify({jobId: imageJob, files: [{...imageFile, url: '/artifacts/' + imageHash}]}, null, 2);
  const path = 'intake-results/' + imageJob;
  const {fetchImpl, requests} = serve({[api + path]: new Response(snapshot)});
  const resolve = createMediaResolver({fetchImpl});
  for (const uri of ['/' + path, api + path]) {
    assert.equal((await resolve({...door, resultUri: uri, resultHash: keccak256(toUtf8Bytes(snapshot))})).image, imageFile.url);
  }
  await assert.rejects(resolve({...door, resultUri: '/' + path, resultHash: '0x' + 'c'.repeat(64)}));
  assert.ok(requests.every(url => url === api + path));
});

test('a film keeps a working video when a poster is missing and can recover an extensionless API video', async () => {
  const poster = gateway + cid + '/artifacts/poster.png', video = gateway + cid + '/artifacts/video.mp4';
  const resolve = createMediaResolver(serve({
    [api + 'intake/1/' + tx]: intake(filmJob),
    [api + 'jobs/' + filmJob + '/result']: {jobId: filmJob, state: 'completed', complete: true, files: [videoFile]},
  }));
  const filmDoor = {...door, day: 6, orderingTx: tx};
  const withoutPoster = await resolve(filmDoor, {failedUrls: [poster]});
  assert.equal(withoutPoster.image, null);
  assert.equal(withoutPoster.video, video);
  const recovered = await resolve(filmDoor, {failedUrls: [poster, video]});
  assert.equal(recovered.image, null);
  assert.equal(recovered.video, videoFile.url);
  await assert.rejects(resolve(filmDoor, {failedUrls: [poster, video, videoFile.url]}));
});

test('ambiguous or unmatched Intake receipts, unfinished jobs and conflicting result hashes never display unrelated media', async () => {
  const empty = {...door, orderingTx: tx, resultUri: ''};
  const route = api + 'intake/1/' + tx, result = api + 'jobs/' + imageJob + '/result';
  const badReceipt = intake(); badReceipt.entries.pop();
  await assert.rejects(createMediaResolver(serve({[route]: badReceipt}))(empty));
  const wrongTx = {...intake(), transactionHash: '0x'+'d'.repeat(64)};
  await assert.rejects(createMediaResolver(serve({[route]: wrongTx}))(empty));
  await assert.rejects(createMediaResolver(serve({[route]: intake(), [result]: {complete: false, files: [imageFile]}}))(empty));
  const different = intake(); different.entries[1].completion = {resultHash: '0x'+'c'.repeat(64)};
  await assert.rejects(createMediaResolver(serve({[route]: different, [result]: {files: [imageFile]}}))({...empty, resultHash: '0x'+'d'.repeat(64)}));
});

test('a transient failure can be retried and a cancelled lookup does not start another fetch', async () => {
  const route = api + 'intake/1/' + tx, result = api + 'jobs/' + imageJob + '/result';
  const routes = {[route]: new Response('retry', {status: 503}), [result]: {jobId: imageJob, complete: true, files: [imageFile]}};
  const {fetchImpl, requests} = serve(routes);
  const resolve = createMediaResolver({fetchImpl});
  const data = {...door, resultUri: '', orderingTx: tx};
  await assert.rejects(resolve(data));
  routes[route] = intake();
  assert.equal((await resolve(data)).image, imageFile.url);
  const count = requests.length;
  await assert.rejects(resolve(data, {signal: AbortSignal.abort()}), {name:'AbortError'});
  assert.equal(requests.length, count);
});

test('remote results cannot supply active schemes, embedded credentials, private hosts, or traversal paths', async () => {
  const badFiles = ['javascript:alert(1)', 'data:text/html,foo', 'https://alice:pass@example.org/print.png',
    'http://127.0.0.1/print.png', 'https://localhost/print.png', '//files.example/escape.png'];
  for (const url of badFiles) {
    const path = '/intake-results/' + imageJob;
    const resolve = createMediaResolver(serve({[api.slice(0,-1)+path]: {files: [{...imageFile, url, path:'../unsafe.png'}]}}));
    await assert.rejects(resolve({...door, resultUri: path}));
  }
  const resolve = createMediaResolver(serve());
  for (const resultUri of ['javascript:alert(1)', 'ipfs://'+cid+'/%2e%2e/secret.png', 'ipfs://'+cid+'/..%2fsecret.png']) {
    await assert.rejects(resolve({...door, resultUri}));
  }
});

test('direct file URIs and operator-configured loopback endpoints work without trusting other local services', async () => {
  const origin = 'http://127.0.0.1:19111';
  const app = createMediaResolver({gateway: origin+'/ipfs', apiBase: origin+'/api', ...serve()});
  assert.equal((await app({...door, resultUri: 'ipfs://'+cid+'/finished.webp'})).image, origin+'/ipfs/'+cid+'/finished.webp');
  assert.equal((await app({...door, resultUri: origin+'/api/artwork/print.png'})).image, origin+'/api/artwork/print.png');
  await assert.rejects(app({...door, resultUri: 'http://127.0.0.1:19112/artwork/print.png'}));
});

test('a prefixed API resolves a callback to its API path and root-relative downloads against its origin', async () => {
  const origin = 'http://127.0.0.1:19111';
  const snapshot = 'intake-results/' + imageJob;
  const file = '/media/artifacts/' + imageHash;
  const app = createMediaResolver({gateway: origin+'/ipfs/', apiBase: origin+'/api/', ...serve({
    [origin+'/api/'+snapshot]: {files:[{...imageFile, url:file}]},
  })});
  assert.equal((await app({...door, resultUri:'/'+snapshot})).image, origin+file);
  assert.throws(() => createMediaResolver({apiBase:'http://127.fake.example/api/'}), /HTTPS|local/i);
});

test('the external result in the content check is a visitor link and never a manifest request or thumbnail', async () => {
  const uri = 'https://example.org/result.json';
  const result = JSON.stringify({files:[{path:'print.png', url:'https://example.org/print.png', mediaType:'image/png'}]});
  const {keccak256,toUtf8Bytes} = await import('ethers');
  const mock = serve({[uri]:new Response(result)});
  const art = await createMediaResolver(mock)({...door,status:'delivered',resultUri:uri,resultHash:keccak256(toUtf8Bytes(result))});
  assert.deepEqual(mock.requests, []);
  assert.equal(art.thumbnail, null);
  assert.equal(art.image, null);
  assert.deepEqual(art.externalLinks, [{kind:'record',href:uri}]);
});

test('external direct results, owner images and films remain links, including lookalike domains and nonstandard ports', async () => {
  const mock = serve();
  const resolve = createMediaResolver(mock);
  for (const uri of ['https://example.org/print.png', 'https://api.imd.fun.example.org/print.png', 'https://imd-ipfs.xyz:8443/print.png', 'https://example.org/ipfs/'+cid+'/print.png']) {
    const art = await resolve({...door,resultUri:uri});
    assert.equal(art.image, null);
    assert.equal(art.thumbnail, null);
    assert.deepEqual(art.externalLinks,[{kind:'image',href:uri}]);
  }
  const poster = 'https://poster.example.com/winter', video = 'https://films.example.com/finale';
  const film = await resolve({...door,day:24,ownerMedia:{image:poster,animation:video}});
  assert.deepEqual([film.image,film.video,film.thumbnail],[null,null,null]);
  assert.deepEqual(film.externalLinks,[{kind:'image',href:poster},{kind:'video',href:video}]);
  const mixed = await resolve({...door,day:6,ownerMedia:{image:poster,animation:videoFile.url}});
  assert.equal(mixed.video,videoFile.url);
  assert.equal(mixed.thumbnail,null);
  assert.deepEqual(mixed.externalLinks,[{kind:'image',href:poster}]);
  assert.deepEqual(mock.requests,[]);
});

test('only the current Intake entry can contribute external file links and a trusted file still takes priority', async () => {
  const path = api+'intake/1/'+tx, result = api+'jobs/'+imageJob+'/result';
  const href = 'https://example.org/winter.png';
  const routes = {[path]:intake(),[result]:{jobId:imageJob,files:[{...imageFile,url:href}]}};
  const mock = serve(routes);
  const resolve = createMediaResolver(mock);
  const current = {...door,status:'delivered',orderingTx:tx,resultUri:''};
  const art = await resolve(current);
  assert.equal(art.thumbnail,null);
  assert.deepEqual(art.externalLinks,[{kind:'image',href}]);
  assert.deepEqual(mock.requests,[path,result]);
  routes[result].files.push(imageFile);
  assert.equal((await resolve(current)).thumbnail,imageFile.url);
  routes[result].jobId='wrong-job';
  await assert.rejects(resolve(current));
  await assert.rejects(resolve({...current,requestId:'0x'+'c'.repeat(64)}));
  assert.ok(mock.requests.every(url=>url.startsWith(api)));
});

test('an allowed manifest cannot redirect its fetch to an external host', async () => {
  const uri=api+'intake-results/snapshot';
  const mock=serve({[uri]:Response.redirect('https://example.org/result.json')});
  await assert.rejects(createMediaResolver(mock)({...door,resultUri:uri}));
  assert.deepEqual(mock.requests,[uri]);
  for (const [key,url] of [['gateway','https://unrelated.example/ipfs/'],['apiBase','https://unrelated.example/']]) {
    assert.throws(()=>createMediaResolver({[key]:url}),/endpoint|origin/i);
  }
});

test('mainnet cannot opt into a loopback service and a localhost DNS alias is never offered as an outside link', async () => {
  assert.throws(()=>createMediaResolver({chainId:1,apiBase:'https://127.0.0.2:19400/'}),/endpoint|origin/i);
  const resolve = createMediaResolver(serve());
  await assert.rejects(resolve({...door,ownerMedia:{image:'https://localhost./private.png'}}));
});
