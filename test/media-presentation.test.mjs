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

function panel(artwork, deployment, fields) {
  const root = {dataset:{},ownerDocument:{defaultView:{AbortController}},querySelector:()=>null,
    querySelectorAll:()=>[],addEventListener(){}};
  const dispose = renderPanel({root,model:doorModel(artwork,fields),route:{view:'door',day:6},doors:[slot],deployment});
  dispose();
  return root.innerHTML;
}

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
