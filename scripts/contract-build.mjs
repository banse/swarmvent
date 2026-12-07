import {execFile} from 'node:child_process';
import {access, mkdir, mkdtemp, readFile, rename, rm} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {Interface, keccak256, toUtf8Bytes} from 'ethers';
import {createRuntimeReference} from './runtime-reference.mjs';

const run = promisify(execFile);
const repository = 'https://github.com/identity-md-launches/launch-3549-src-swarmventcalendar-sol';
const cacheRoot = fileURLToPath(new URL('../.cache/swarmvent-contract/',import.meta.url));
const calendarSource = 'src/SwarmventCalendar.sol';
const calendarTests = 'test/SwarmventCalendar.t.sol';
export const artifactName = 'SwarmventCalendar.sol/SwarmventCalendar.json';

export function validateSource(source) {
  if (source?.repository !== repository || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(source?.jobId || '') ||
      !/^[a-f0-9]{40}$/.test(source?.commit || '')) throw Error('The Swarmvent delivery has no verified source commit.');
  return source;
}

export async function readSource() {
  return validateSource(JSON.parse(await readFile(new URL('./swarmvent-source.json',import.meta.url),'utf8')));
}

export function artifactDirectory(source, root=cacheRoot) {
  return join(root,validateSource(source).commit,'out');
}

const abiHash = abi => keccak256(toUtf8Bytes(JSON.stringify(abi)));

export function bindArtifact(artifact,source) {
  validateSource(source);
  const settings = artifact?.metadata?.settings;
  if (artifact?.metadata?.compiler?.version !== '0.8.26+commit.8a97fa7a' ||
      settings?.compilationTarget?.[calendarSource] !== 'SwarmventCalendar' ||
      settings?.evmVersion !== 'cancun' || settings?.metadata?.bytecodeHash !== 'none' ||
      settings?.optimizer?.enabled !== true || settings?.optimizer?.runs !== 200 || settings?.viaIR) {
    throw Error('The compiler and settings must match the pinned Swarmvent Foundry project.');
  }
  const api = new Interface(artifact.abi);
  for (const name of ['doorInfo','elf','take','reclaim','retry','retryPrice','onResult','tokenDoor','paidBy','hasTaken','hasReclaimed',
    'canRetry','skippedWords','skipWord','reopened','reopenDoor','setDoorMedia','pendingOwner','acceptOwnership']) {
    if (!api.hasFunction(name)) throw Error('Calendar ABI is missing '+name+'.');
  }
  for (const name of ['DoorOrdered','Transfer','Elfed','Taken','DoorMediaSet','WordSkipped']) {
    if (!api.hasEvent(name)) throw Error('Calendar ABI is missing '+name+'.');
  }
  return {source, abiHash:abiHash(artifact.abi), ...createRuntimeReference(artifact)};
}

export function verifyBinding(reference,abi,source) {
  validateSource(source);
  if (reference?.source?.repository !== source.repository || reference.source.jobId !== source.jobId ||
      reference.source.commit !== source.commit) throw Error('The runtime fingerprint belongs to a different source commit or IMD job.');
  if (!Array.isArray(abi) || reference.abiHash !== abiHash(abi)) throw Error('The bundled ABI differs from the verified Swarmvent build.');
}

async function exists(path) {
  try { await access(path); return true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}

async function checkout(source, path) {
  if (!await exists(path)) {
    const root = dirname(path);
    await mkdir(root,{mode:0o700,recursive:true});
    const staging = await mkdtemp(join(root,'.fetch-'));
    try {
      await run('git',['init','-q',staging]);
      await run('git',['-C',staging,'fetch','--quiet','--depth=1',source.repository+'.git',source.commit]);
      await run('git',['-C',staging,'-c','advice.detachedHead=false','checkout','--quiet','--detach',source.commit]);
      try { await rename(staging,path); }
      catch (error) { if (!['EEXIST','ENOTEMPTY'].includes(error.code)) throw error; }
    } finally { await rm(staging,{recursive:true,force:true}); }
  }
  const [{stdout:head},{stdout:changes}] = await Promise.all([
    run('git',['-C',path,'rev-parse','HEAD']),run('git',['-C',path,'status','--porcelain','--untracked-files=normal']),
  ]);
  if (head.trim() !== source.commit || changes.trim()) throw Error('The private contract cache differs from the pinned Git tree. Move the modified checkout aside and run the build again.');
}

function compilerEnvironment() {
  // foundry.toml owns all compiler settings, also on machines with another
  // project’s FOUNDRY_PROFILE, remappings, optimizer or EVM target exported.
  return {...Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('FOUNDRY_') && !key.startsWith('DAPP_'))),FOUNDRY_PROFILE:'default'};
}

export async function ensureContractArtifacts() {
  const source = await readSource();
  const out = artifactDirectory(source);
  const path = dirname(out);
  await checkout(source,path);
  await run('forge',['build','--root',path,'--no-cache',calendarSource,calendarTests],{
    cwd:path, env:compilerEnvironment(), maxBuffer:4*1024*1024,
  });
  const contract = JSON.parse(await readFile(join(out,artifactName),'utf8'));
  bindArtifact(contract,source);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(await ensureContractArtifacts()); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
