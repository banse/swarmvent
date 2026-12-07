import test from 'node:test';
import assert from 'node:assert/strict';
import {updateFacade} from '../web/facade.mjs';
import {renderPanel} from '../web/panels.mjs';

const slot = {day:6,row:1,column:1};
const opensAt = Date.UTC(2026,11,6);
function doorModel(artwork,fields) {
  const record = {day:6,status:'delivered',isVideo:true,words:[],opensAt,closesAt:opensAt+86400000,
    deliveredAt:opensAt+3600000,raised:0.5,artwork,...fields};
  return {scenario:'live',door:()=>record,nowMs:()=>opensAt+86400000};
}

function mountPanel(artwork, deployment, fields, {jobFor, modelFields} = {}) {
  const jobLink = {hidden:true};
  const root = {dataset:{},ownerDocument:{defaultView:{AbortController}},
    querySelector(selector) {
      return selector === '[data-artwork-job]' && this.innerHTML?.includes('data-artwork-job') ? jobLink : null;
    },
    querySelectorAll:()=>[],addEventListener(){}};
  const model = {...doorModel(artwork,fields), ...modelFields};
  const dispose = renderPanel({root,model,route:{view:'door',day:6},doors:[slot],deployment,
    artwork:jobFor ? {jobFor,status:()=>null} : undefined});
  return {html:root.innerHTML,jobLink,dispose};
}

function panel(artwork, deployment, fields) {
  const {html,dispose} = mountPanel(artwork,deployment,fields);
  dispose();
  return html;
}

test('door details show the submitted words and distinguish contributions before an order', () => {
  const submitted = {words:['fir','mist','bell'],usedWords:['fir','bell'],skippedSlots:[2]};
  for (const status of ['delivered','funded','failed']) {
    const html = panel(null,undefined,{...submitted,status});
    assert.match(html, /<dt>Words used<\/dt><dd>fir, bell<\/dd>/);
    assert.match(html, /<dt>Paid words<\/dt><dd>fir, mist, bell<\/dd>/);
  }
  for (const status of ['collecting','refundable']) {
    const html = panel(null,undefined,{status,words:['pine','lantern'],usedWords:null,contributed:true});
    assert.match(html, /<dt>Contributed words<\/dt><dd>pine, lantern<\/dd>/);
    assert.doesNotMatch(html, /<dt>Words used/);
  }
  assert.match(panel(null,undefined,{status:'upcoming',usedWords:null}), /<dt>Contributed words<\/dt><dd>None yet<\/dd>/);
  assert.match(panel(null,undefined,{...submitted,ownerMedia:{image:'ipfs://sample/pic.png'}}), /<dt>Order words<\/dt><dd>fir, bell<\/dd>/);
});

test('delivered doors link to their verified artwork job below OpenSea, including while minting is open', async () => {
  const deployment = {chainId:1,contractAddress:'0x'+'1'.repeat(40)};
  const jobId = '8128468f-61fd-4fab-9d13-4ab2f2c6e7e8';
  for (const activeMint of [false,true]) {
    const modelFields = activeMint ? {nowMs:()=>opensAt+7200000} : {};
    const view = mountPanel(null,deployment,{tokenId:'7'}, {jobFor:async()=>jobId,modelFields});
    assert.ok(view.html.includes('View job on IMD Explorer'));
    assert.equal(view.html.includes('View on OpenSea'),!activeMint);
    if (!activeMint) assert.ok(view.html.indexOf('View on OpenSea') < view.html.indexOf('data-artwork-job'));
    await Promise.resolve();
    assert.equal(view.jobLink.hidden,false);
    assert.equal(view.jobLink.href,'https://explorer.imd.fun/jobs/'+jobId);
    view.dispose();
  }
});

test('unverified jobs, previews and a late response for a closed door do not expose an Explorer link', async () => {
  const deployment = {chainId:1,contractAddress:'0x'+'1'.repeat(40)};
  const unresolved = mountPanel(null,deployment,{}, {jobFor:async()=>null});
  await Promise.resolve();
  assert.equal(unresolved.jobLink.hidden,true);
  unresolved.dispose();
  let finish;
  const closing = mountPanel(null,deployment,{}, {jobFor:()=>new Promise(resolve=>{finish=resolve;})});
  closing.dispose();
  finish('8128468f-61fd-4fab-9d13-4ab2f2c6e7e8');
  await Promise.resolve();
  assert.equal(closing.jobLink.hidden,true);
  const preview = mountPanel(null,undefined,{}, {modelFields:{scenario:'archive'}});
  assert.doesNotMatch(preview.html,/data-artwork-job/);
  preview.dispose();
});

test('an open door retries a missing job once and closing the door cancels that retry', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const deployment = {chainId:1,contractAddress:'0x'+'1'.repeat(40)};
  const jobId = '8128468f-61fd-4fab-9d13-4ab2f2c6e7e8';
  let attempts = 0;
  const open = mountPanel(null,deployment,{}, {jobFor:async()=>++attempts === 1 ? null : jobId});
  await Promise.resolve();
  assert.equal(open.jobLink.hidden,true);
  t.mock.timers.tick(15000);
  await Promise.resolve();
  assert.equal(open.jobLink.href,'https://explorer.imd.fun/jobs/'+jobId);
  open.dispose();
  let unavailable = 0;
  const missing = mountPanel(null,deployment,{}, {jobFor:async()=>{unavailable++; return null;}});
  await Promise.resolve();
  t.mock.timers.tick(15000);
  await Promise.resolve();
  t.mock.timers.tick(60000);
  assert.equal(unavailable,2);
  missing.dispose();
  const closed = mountPanel(null,deployment,{}, {jobFor:async()=>{unavailable++; return null;}});
  await Promise.resolve();
  closed.dispose();
  t.mock.timers.tick(15000);
  assert.equal(unavailable,3);
});

test('off-site delivery links are labeled by host and never rendered as an automatic image, poster or film', () => {
  const href = 'https://outside.example.com/film.mp4';
  const poster = 'https://outside.example.com/poster.png';
  const record = 'https://another.example.com/result.json';
  const art = {image:poster,thumbnail:poster,video:href,externalLinks:[{kind:'record',href:record},
    {kind:'video',href},{kind:'image',href:poster},{kind:'record',href:'javascript:alert(1)'}]};
  const html = panel(art);
  assert.match(html,/Delivered/);
  assert.doesNotMatch(html,/\b(?:src|poster)="https?:\/\/|javascript:|data-act="enlarge"/);
  for (const [label, url] of [['delivery record',record],['film',href],['poster',poster]]) {
    const link = html.split('<a ').find(a=>a.startsWith('class="p-text-link"') && a.includes('href="'+url+'"'));
    assert.ok(link && link.includes(label) && link.includes('on '+new URL(url).hostname),label);
    assert.ok(link.includes('target="_blank"') && link.includes('noopener noreferrer'));
  }
});

test('allowed assets still embed if an independently supplied video or poster is off-site', () => {
  const image = 'https://imd-ipfs.xyz/ipfs/sample/poster.webp';
  const video = 'https://outside.example.com/movie.mp4';
  let html = panel({image,video,externalLinks:[{kind:'video',href:video}]});
  assert.ok(html.includes('src="'+image+'"') && !html.includes('src="'+video+'"'));
  const mediaOrigin = 'http://127.0.0.1:19023';
  const cfg = {gateway:'http://127.0.0.1:19022/ipfs/',apiBase:mediaOrigin+'/api/'};
  html = panel({image:'https://outside.example.com/poster.png',video:mediaOrigin+'/film',alt:'Advent film'},cfg);
  assert.ok(html.includes('src="'+mediaOrigin+'/film"') && !html.includes('poster="'));
  assert.ok(panel({image:'./assets/door-01-thumb.webp'}).includes('src="./assets/door-01-thumb.webp"'));
});

test('a direct source whose embed fails, including a blocked redirect, remains available for an explicit visit', () => {
  const video = 'https://api.imd.fun/artifacts/redirect.mp4';
  const poster = 'ipfs://sample/poster.png';
  for (const fields of [{resultUri:video},{ownerMedia:{image:poster,animation:video}}]) {
    const html = panel(null,undefined,fields);
    assert.ok(html.includes('href="'+video+'"') && html.includes('Open film on api.imd.fun'));
    assert.doesNotMatch(html,/<img|<video|<source/);
    assert.ok(html.includes('Retry artwork'));
    if (fields.ownerMedia) assert.ok(html.includes('href="https://imd-ipfs.xyz/ipfs/sample/poster.png"'));
  }
});

test('the facade drops a previous source when a new thumbnail is hosted elsewhere', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:{activeElement:null}});
  t.after(()=>{ if (previous) Object.defineProperty(globalThis,'document',previous); else delete globalThis.document; });
  const picture={getAttribute(key){return this[key];},removeAttribute(key){delete this[key];}};
  const classList={toggle(){}}, caption={classList};
  const parts={'.door-art':picture,'.door-words':caption,'.refund-ribbon':{}};
  const button={dataset:{},style:{setProperty(){}},classList,querySelector:key=>parts[key],setAttribute(){},removeAttribute(){}};
  const main={querySelector:key=>key==='#doors'?{contains:()=>false}:button,querySelectorAll:()=>[]};
  const trusted='https://imd-ipfs.xyz/ipfs/sample/poster.webp';
  const foreign='https://outside.example.com/preview.png';
  updateFacade(main,[slot],doorModel({image:trusted}),6,true);
  assert.equal(picture.src,trusted);
  updateFacade(main,[slot],doorModel({image:foreign,thumbnail:foreign}),6,true);
  assert.equal(picture.src,undefined);
  assert.equal(caption.textContent,'Delivered');
  updateFacade(main,[slot],doorModel({image:trusted,thumbnail:foreign}),6,true);
  assert.equal(picture.src,trusted);
});
