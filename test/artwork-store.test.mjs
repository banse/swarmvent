import test from 'node:test';
import assert from 'node:assert/strict';
import {createArtworkStore} from '../web/artwork-store.mjs';
const turn = () => new Promise(resolve=>setImmediate(resolve));
const door = {day:1,status:'delivered',requestId:'req1',resultUri:'ipfs://result',chainId:31337};

test('only an opened door looks up its job and repeated views share the winning request', async () => {
  const requests = [];
  const store = createArtworkStore(async()=>({image:'art'}),()=>{},async current=>{
    requests.push(current.requestId);
    return 'job-'+current.requestId;
  });
  store.artworkFor(door);
  await turn();
  assert.deepEqual(requests,[]);
  assert.deepEqual(await Promise.all([store.jobFor(door),store.jobFor(door)]),['job-req1','job-req1']);
  assert.equal(await store.jobFor(door),'job-req1');
  assert.equal(await store.jobFor({...door,requestId:'earlier-winner'}),'job-earlier-winner');
  assert.equal(await store.jobFor({...door,status:'funded'}),null);
  assert.deepEqual(requests,['req1','earlier-winner']);
});

test('a replaced delivery discards an outstanding job lookup and an unavailable job can be retried', async () => {
  let finish;
  let calls = 0;
  const store = createArtworkStore(async()=>({image:'art'}),()=>{},async current=>{
    if (current.requestId === 'req1') return new Promise(resolve=>{finish=resolve;});
    if (++calls === 1) throw Error('Temporary outage');
    return 'verified';
  });
  const pending = store.jobFor(door);
  await turn();
  const replacement = {...door,requestId:'req2'};
  assert.equal(await store.jobFor(replacement),null);
  finish('stale');
  assert.equal(await pending,null);
  assert.equal(await store.jobFor(replacement),'verified');
});

test('owner corrections replace cached artwork even when the delivery receipt stays unchanged', async () => {
  const store = createArtworkStore(async d => ({image:d.ownerMedia?.image || 'initial',video:d.ownerMedia?.animation}),()=>{});
  store.artworkFor(door); await turn();
  const fixed = {...door,ownerMedia:{image:'corrected',animation:'film'}};
  assert.equal(store.artworkFor(fixed),null);
  await turn();
  assert.deepEqual(store.artworkFor(fixed),{image:'corrected',video:'film'});
  const changed = {...fixed,ownerMedia:{...fixed.ownerMedia,animation:'different-film'}};
  assert.equal(store.artworkFor(changed),null);
  await turn();
  assert.equal(store.artworkFor(changed).video,'different-film');
});
test('a browser load failure uses alternate media, and manual retry starts with the gateway', async () => {
  const calls = [];
  const store = createArtworkStore(async (d,{failedUrls})=>{
    calls.push([...failedUrls]);
    if (failedUrls.length>1) throw Error('No artwork available.');
    const url = failedUrls.length ? 'https://api.test/file' : 'https://ipfs.test/file';
    return {image:url, thumbnail:url, alt:'Advent artwork'};
  },()=>{});
  assert.equal(store.artworkFor(door),null);
  await turn();
  const first = store.artworkFor(door);
  store.failed(1, first.image); store.failed(1, first.image);
  await turn();
  const next = store.artworkFor(door);
  assert.notEqual(first.image,next.image);
  store.failed(1,next.image); await turn();
  assert.equal(store.status(1),'error');
  store.retry(1); await turn();
  assert.equal(store.artworkFor(door).image,first.image);
  assert.deepEqual(calls,[[],[first.image],[first.image,next.image],[]]);
});
test('a late response cannot overwrite a newer onchain delivery', async () => {
  const finish = new Map();
  const store = createArtworkStore(d=>new Promise(resolve=>finish.set(d.requestId,resolve)),()=>{});
  store.artworkFor(door);
  const next = {...door,requestId:'req2',resultUri:'ipfs://new'};
  store.artworkFor(next); await turn();
  finish.get('req2')({image:'new'}); await turn();
  finish.get('req1')({image:'old'}); await turn();
  assert.equal(store.artworkFor(next).image,'new');
});

test('an external-only delivery is ready and a new request replaces its manual link', async () => {
  const store = createArtworkStore(async d => ({externalLinks:[{kind:'record',href:d.resultUri}]}),()=>{});
  const original = {...door,resultUri:'https://first.example/art.json'};
  store.artworkFor(original);
  await turn();
  assert.equal(store.status(door.day),'ready');
  assert.equal(store.artworkFor(original).externalLinks[0].href,original.resultUri);
  const current = {...door,requestId:'req2',resultUri:'https://second.example/art.json'};
  assert.equal(store.artworkFor(current),null);
  await turn();
  assert.equal(store.artworkFor(current).externalLinks[0].href,current.resultUri);
});
