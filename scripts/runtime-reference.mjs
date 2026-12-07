import {keccak256} from 'ethers';

const hashPattern = /^0x[0-9a-f]{64}$/i;
const compilerPattern = /^\d+\.\d+\.\d+(?:[-+][0-9a-z.+-]+)?$/i;

function runtimeBytes(code) {
  if (typeof code !== 'string' || !/^0x(?:[0-9a-f]{2})+$/i.test(code)) throw Error('No deployed runtime code was found.');
  return Buffer.from(code.slice(2), 'hex');
}

function maskedHash(bytes, groups, placeholders = false) {
  if (!Array.isArray(groups) || !groups.length) throw Error('Missing compiler immutable reference groups.');
  const offsets = [];
  for (const group of groups) {
    if (!Array.isArray(group) || !group.length) throw Error('Empty immutable reference group.');
    let firstValue;
    for (const offset of group) {
      if (!Number.isSafeInteger(offset) || offset < 1 || offset + 32 > bytes.length ||
          bytes[offset-1] !== 0x7f) throw Error('An immutable reference is outside a PUSH32 operand.');
      const value = bytes.subarray(offset, offset+32);
      if (placeholders && value.some(byte => byte !== 0)) throw Error('The Foundry immutable placeholder must be zero.');
      if (firstValue && !firstValue.equals(value)) throw Error('Different uses of one immutable have inconsistent values.');
      firstValue = value;
      offsets.push(offset);
    }
  }
  offsets.sort((a,b)=>a-b);
  let end = 0;
  for (const offset of offsets) {
    if (offset < end) throw Error('Overlapping compiler immutable references.');
    end = offset+32;
    bytes.fill(0,offset,end);
  }
  return keccak256(bytes);
}

// Only compiler-declared PUSH32 data are variable. Solidity's metadata is part
// of the fingerprint. References to the same constructor value stay grouped.
export function createRuntimeReference(artifact) {
  const meta = artifact?.metadata;
  const target = Object.values(meta?.settings?.compilationTarget || {});
  const compiler = meta?.compiler?.version;
  if (target.length !== 1 || target[0] !== 'SwarmventCalendar' || !compilerPattern.test(compiler || '')) {
    throw Error('Supply the full SwarmventCalendar Foundry build artifact.');
  }
  const runtime = artifact.deployedBytecode;
  if (Object.keys(runtime?.linkReferences || {}).length) throw Error('The calendar build contains unresolved library references.');
  const bytes = runtimeBytes(runtime?.object);
  const immutableOffsets = Object.values(runtime.immutableReferences || {}).map(group => {
    if (!Array.isArray(group) || group.some(ref => ref?.length !== 32)) throw Error('Invalid compiler immutable references.');
    return group.map(ref => ref.start).sort((a,b)=>a-b);
  }).sort((a,b)=>a[0]-b[0]);
  return {compiler, byteLength:bytes.length, templateHash:maskedHash(bytes,immutableOffsets,true), immutableOffsets};
}

// Return the instance-specific hash as well. Site visitors pin those exact
// bytes, including the chain's actual token, Intake and action ID.
export function verifyRuntime(code, reference) {
  if (!compilerPattern.test(reference?.compiler || '') || !hashPattern.test(reference?.templateHash || '') ||
      !Number.isSafeInteger(reference?.byteLength) || reference.byteLength <= 0) throw Error('Invalid canonical runtime reference.');
  const bytes = runtimeBytes(code);
  if (bytes.length !== reference.byteLength) throw Error('The runtime code length differs from the canonical calendar build.');
  if (maskedHash(bytes,reference.immutableOffsets) !== reference.templateHash.toLowerCase()) {
    throw Error('The runtime code differs from the canonical calendar build.');
  }
  return keccak256(code);
}
