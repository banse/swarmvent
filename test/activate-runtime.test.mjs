import test from 'node:test';
import assert from 'node:assert/strict';
import {keccak256} from '../web/assets/ethers.mjs';
import {createRuntimeReference, verifyRuntime} from '../scripts/runtime-reference.mjs';

const word = '00'.repeat(32);
const template = '0x7f'+word+'507f'+word+'507f'+word+'5000';
const metadata = {compiler:{version:'0.8.26+commit.8a97fa7a'}, settings:{compilationTarget:{'src/SwarmventCalendar.sol':'SwarmventCalendar'}}};
const code = (first, second, third) => '0x7f'+first.repeat(32)+'507f'+second.repeat(32)+'507f'+third.repeat(32)+'5000';
const artifact = {metadata, deployedBytecode:{object:template, linkReferences:{},
  immutableReferences:{12:[{start:1,length:32},{start:69,length:32}], 20:[{start:35,length:32}]}}};

test('the canonical reference keeps compiler-declared immutable groups and fingerprints every other byte', () => {
  const reference=createRuntimeReference(artifact);
  assert.equal(reference.compiler,metadata.compiler.version);
  assert.equal(reference.byteLength,(template.length-2)/2);
  assert.equal(reference.templateHash,keccak256(template));
  assert.deepEqual(reference.immutableOffsets,[[1,69],[35]]);
  for (const deployed of [code('11','22','11'),code('e2','a5','e2')]) assert.equal(verifyRuntime(deployed,reference),keccak256(deployed));

  assert.throws(()=>verifyRuntime(code('11','22','33'),reference),/immutable/i);
  assert.throws(()=>verifyRuntime(code('11','22','11').slice(0,-2)+'fe',reference),/canonical|reference/i);
  assert.throws(()=>verifyRuntime('0x00',reference),/canonical|length/i);
});

test('malformed embedded references and incomplete or unrelated compiler artifacts fail closed', () => {
  const reference=createRuntimeReference(artifact);
  const badReferences=[null,{}, {...reference,templateHash:'0x1234'}, {...reference,immutableOffsets:[]},
    {...reference,immutableOffsets:[[]]}, {...reference,immutableOffsets:[[1,1]]},
    {...reference,immutableOffsets:[[1,2]]}, {...reference,immutableOffsets:[[1.5]]},
    {...reference,immutableOffsets:[[2]]}, {...reference,immutableOffsets:[[150]]}];
  for (const broken of badReferences) assert.throws(()=>verifyRuntime(template,broken),/reference|immutable/i);
  for (const broken of [[],{...artifact,metadata:null},
    {...artifact,metadata:{...metadata,settings:{compilationTarget:{'src/Other.sol':'Other'}}}},
    {...artifact,deployedBytecode:{...artifact.deployedBytecode,object:code('11','22','11')}},
    {...artifact,deployedBytecode:{...artifact.deployedBytecode,immutableReferences:{1:[{start:1,length:80}]}}},
    {...artifact,deployedBytecode:{...artifact.deployedBytecode,linkReferences:{library:{}}}}]) {
    assert.throws(()=>createRuntimeReference(broken));
  }
});
