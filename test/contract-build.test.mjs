import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Interface} from 'ethers';
import {bindArtifact, verifyBinding, validateSource, artifactDirectory, readSource} from '../scripts/contract-build.mjs';

const source = {repository:'https://github.com/identity-md-launches/launch-3549-src-swarmventcalendar-sol',
  jobId:'bf8fcd2c-1bf9-4fe0-82e0-08abafaaadc6', commit:'a'.repeat(40)};
const abi = JSON.parse(new Interface([
  ...['doorInfo','elf','take','reclaim','retry','retryPrice','onResult','tokenDoor','paidBy','hasTaken','hasReclaimed',
    'canRetry','skippedWords','skipWord','reopened','reopenDoor','setDoorMedia','pendingOwner','acceptOwnership'].map(n=>'function '+n+'()'),
  ...['DoorOrdered','Transfer','Elfed','Taken','DoorMediaSet','WordSkipped'].map(n=>'event '+n+'()'),
]).formatJson());
const metadata = {compiler:{version:'0.8.26+commit.8a97fa7a'},settings:{
  compilationTarget:{'src/SwarmventCalendar.sol':'SwarmventCalendar'}, optimizer:{enabled:true,runs:200},
  evmVersion:'cancun',metadata:{bytecodeHash:'none'},
}};
const artifact={abi,metadata,deployedBytecode:{object:'0x7f'+'00'.repeat(32)+'5000',linkReferences:{},
  immutableReferences:{1:[{start:1,length:32}]}}};

test('a checkout is always identified by the delivered full SHA and expected public project',()=>{
  assert.deepEqual(validateSource(source),source);
  assert.equal(artifactDirectory(source,'/isolated'),'/isolated/'+source.commit+'/out');
  for (const bad of [{...source,commit:null},{...source,commit:'latest'},{...source,repository:'https://other.invalid/repo'},
    {...source,jobId:'incorrect'}]) assert.throws(()=>validateSource(bad),/source|commit|delivery/i);
});

test('build and activation require the pinned Swarmvent compiler settings, calendar ABI and matching provenance',()=>{
  const ref = bindArtifact(artifact,source);
  assert.deepEqual(ref.source,source);
  assert.doesNotThrow(()=>verifyBinding(ref,abi,source));
  assert.throws(()=>verifyBinding(ref,abi,{...source,commit:'b'.repeat(40)}),/commit|source/i);
  assert.throws(()=>verifyBinding(ref,abi.slice(1),source),/ABI/i);
  assert.throws(()=>verifyBinding({...ref,source:undefined},abi,source),/source|commit/i);
  assert.throws(()=>bindArtifact({...artifact,abi:abi.filter(x=>x.name!=='skippedWords')},source),/skippedWords/i);
  assert.throws(()=>bindArtifact({...artifact,metadata:{...metadata,settings:{...metadata.settings,metadata:{bytecodeHash:'ipfs'}}}},source),/compiler|settings/i);
});

test('the shipped website and activation fingerprint belong to the final fix-v6 IMD delivery',async()=>{
  const release=await readSource();
  assert.equal(release.jobId,'bf8fcd2c-1bf9-4fe0-82e0-08abafaaadc6');
  const installed=JSON.parse(await readFile(new URL('../web/assets/swarmvent-abi.json',import.meta.url),'utf8'));
  const reference=JSON.parse(await readFile(new URL('../scripts/swarmvent-runtime.json',import.meta.url),'utf8'));
  verifyBinding(reference,installed,release);
  const api=new Interface(installed);
  assert.ok(api.hasFunction('skipWord(uint256,uint8)'));
  assert.ok(api.hasEvent('WordSkipped(uint256,uint8)'));
});
