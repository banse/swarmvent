import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validateDeployment, explicitPreview} from '../web/deployment.mjs';

const defaults = JSON.parse(await readFile(new URL('../web/deployment.json', import.meta.url)));
const address = '0x1111111111111111111111111111111111111111';
test('the shipped document restricts network and media requests to this site and its four configured origins', async () => {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/i)?.[1];
  assert.ok(policy);
  const sources = policy.split(';').map(directive => directive.trim().split(/\s+/));
  const allowed = ["'self'", ...[...defaults.rpcUrls, defaults.apiBase, defaults.gateway].map(url => new URL(url).origin)].sort();
  for (const kind of ['connect-src', 'img-src', 'media-src']) {
    assert.deepEqual(sources.find(rule => rule[0] === kind)?.slice(1).sort(), allowed, kind);
  }
});
test('a fresh site serves the preview and an address requires a deployment block', () => {
  const fresh = {...defaults, contractAddress:null, deploymentBlock:null, deploymentTx:null, runtimeCodeHash:null};
  assert.equal(validateDeployment(fresh, 'https://example.org').contractAddress, null);
  assert.throws(() => validateDeployment({...fresh,contractAddress:address}, 'https://example.org'), /block/i);
  assert.equal(validateDeployment({...fresh,contractAddress:address,deploymentBlock:42}, 'https://example.org').deploymentBlock, 42);
  assert.throws(() => validateDeployment({...fresh,contractAddress:'0x'+'0'.repeat(40),deploymentBlock:42}, 'https://example.org'));
});
test('only a named preview opts out of a configured live contract', () => {
  for (const name of ['eve','collecting','day1','archive','today']) assert.equal(explicitPreview('?preview='+name), name);
  assert.equal(explicitPreview(''), null);
  assert.equal(explicitPreview('?preview=invalid&contract='+address), null);
});
test('private rehearsals require a loopback origin and loopback services', () => {
  const local = {...defaults,chainId:31337,contractAddress:address,deploymentBlock:1,rpcUrls:['http://127.0.0.1:8545'],gateway:'http://localhost:4175/ipfs/',apiBase:'http://localhost:4175'};
  assert.equal(validateDeployment(local,'http://127.0.0.1:4173').chainId,31337);
  assert.throws(() => validateDeployment(local,'https://example.org'));
  assert.throws(() => validateDeployment({...local,rpcUrls:defaults.rpcUrls},'http://localhost:4173'));
  assert.throws(() => validateDeployment({...local,gateway:defaults.gateway},'http://localhost:4173'));
  assert.throws(() => validateDeployment({...defaults,rpcUrls:local.rpcUrls},'https://example.org'));
  assert.throws(() => validateDeployment({...defaults,chainId:99},'https://example.org'));
});
test('mainnet configuration pins the IMD token, Intake and Multicall3 identities', () => {
  const shipped = validateDeployment(defaults, 'https://example.org');
  assert.equal(shipped.chainId, 1);
  assert.match(shipped.contractAddress, /^0x[0-9a-f]{40}$/i);
  assert.match(shipped.deploymentTx, /^0x[0-9a-f]{64}$/i);
  assert.match(shipped.runtimeCodeHash, /^0x[0-9a-f]{64}$/i);
  for (const key of ['imdAddress','intakeAddress','multicallAddress']) {
    assert.throws(() => validateDeployment({...defaults,[key]:address}, 'https://example.org'));
  }
});
