import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';
import {validateDeployment} from '../web/deployment.mjs';
import {artifactName, bindArtifact, ensureContractArtifacts, readSource, verifyBinding} from './contract-build.mjs';

const root = new URL('../', import.meta.url);
const assets = new URL('web/assets/', root);
await mkdir(assets,{recursive:true});
await copyFile(new URL('node_modules/ethers/dist/ethers.min.js',root),new URL('ethers.mjs',assets));
await copyFile(new URL('node_modules/ethers/LICENSE.md',root),new URL('ethers-LICENSE.md',assets));
const abiPath = new URL('web/assets/swarmvent-abi.json',root);
const referencePath = new URL('scripts/swarmvent-runtime.json',root);
const source = await readSource();
const supplied = process.argv[2];
if (process.argv.length>3 || (supplied?.startsWith('-') && supplied!=='--from-source')) throw Error('Use npm run build or npm run build -- --from-source.');
if (supplied === '--from-source') {
  const out = await ensureContractArtifacts();
  const artifact = JSON.parse(await readFile(join(out,artifactName),'utf8'));
  const reference = bindArtifact(artifact,source);
  await writeFile(abiPath, JSON.stringify(artifact.abi,null,2)+'\n');
  await writeFile(referencePath,JSON.stringify(reference,null,2)+'\n');
}
const abi = JSON.parse(await readFile(abiPath,'utf8'));
const reference = JSON.parse(await readFile(referencePath,'utf8'));
verifyBinding(reference,abi,source);
if (supplied && supplied !== '--from-source') {
  const candidate = bindArtifact(JSON.parse(await readFile(supplied,'utf8')),source);
  if (!isDeepStrictEqual(candidate,reference)) throw Error('The supplied artifact differs from the pinned IMD delivery.');
}
const config = JSON.parse(await readFile(new URL('web/deployment.json',root),'utf8'));
validateDeployment(config, config.chainId === 31337 ? 'http://localhost' : 'https://example.org');
console.log('Static site ready in '+fileURLToPath(new URL('web/',root)));
