import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { ensureContractArtifacts } from './contract-build.mjs';
import { deployFixtures, startAnvil } from '../test/rehearsal/contracts.mjs';
import { injectWallet, serveStagedSite } from '../test/rehearsal/site.mjs';
import { rehearseCalendar } from '../test/rehearsal/journey.mjs';

const { values } = parseArgs({
  options: { artifacts: { type: 'string' }, browser: { type: 'string' }, help: { type: 'boolean' } }
});
if (values.help) {
  console.log('npm run rehearse -- [--artifacts <Foundry out directory>] [--browser <Chromium executable>]');
  console.log('Requires Anvil, forge with solc 0.8.26, and Chromium (npx playwright-core install chromium).');
  console.log(
    'The default builds the pinned swarm repository. An explicit Foundry out directory must include SwarmIntake and SwarmIMD.'
  );
  console.log('The browser, API fixtures, gateway and wallet run on temporary loopback servers.');
  process.exit(0);
}
const root = fileURLToPath(new URL('../', import.meta.url));
const run = promisify(execFile);

async function localContext(browser, site, ledger, faults) {
  const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    serviceWorkers: 'block'
  });
  const origins = new Set([site.url, site.apiUrl, ledger.rpcUrl]);
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (origins.has(url.origin) || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    faults.push('Unexpected outbound request ' + url.origin);
    return route.abort();
  });
  context.on('page', (page) =>
    page.on('pageerror', (error) => faults.push(page.url() + ' — ' + error.message))
  );
  return context;
}

async function verifyActivation(file, ledger) {
  const blank = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(blank.contractAddress, null);
  const command = async (args) => {
    const { stdout } = await run(process.execPath, [
      path.join(root, 'scripts', 'activate.mjs'),
      '--config',
      file,
      ...args
    ]);
    return JSON.parse(stdout);
  };
  const dry = await command(['--tx', ledger.deploymentHash, '--dry-run']);
  assert.equal(dry.status, 'dry-run');
  const discovered = await command(['--address', ledger.addresses.calendar, '--dry-run']);
  assert.equal(discovered.status, 'dry-run');
  assert.equal(discovered.deploymentTx, ledger.deploymentHash);
  assert.equal(discovered.deploymentBlock, dry.deploymentBlock);
  assert.equal(discovered.runtimeCodeHash, dry.runtimeCodeHash);
  assert.deepEqual(
    JSON.parse(await readFile(file, 'utf8')),
    blank,
    'dry-run must preserve the current configuration'
  );
  await command(['--tx', ledger.deploymentHash]);
  const verified = await command(['--check']);
  assert.equal(verified.status, 'verified');
  assert.equal(verified.contractAddress.toLowerCase(), ledger.addresses.calendar.toLowerCase());
  assert.equal(verified.deploymentBlock, ledger.deploymentBlock);
  assert.equal(verified.runtimeCodeHash, dry.runtimeCodeHash);
  console.log('PASS receipt-based and address-only activation agree, with a verified read-only launch check');
}

const artifacts = values.artifacts ? path.resolve(values.artifacts) : await ensureContractArtifacts();
const shippingConfig = path.join(root, 'web', 'deployment.json');
const shippingBytes = await readFile(shippingConfig);
const staging = await mkdtemp(path.join(tmpdir(), 'swarmvent-rehearsal-'));
let chain, site, browser, page;
try {
  chain = await startAnvil();
  const ledger = await deployFixtures(chain, artifacts, staging);
  console.log(
    'PASS deployed canonical SwarmventCalendar and local token, Intake and batch reader at block ' +
      ledger.deploymentBlock
  );
  site = await serveStagedSite(path.join(root, 'web'), staging, ledger);
  await verifyActivation(site.configFile, ledger);
  site.requests.length = 0;
  browser = await chromium.launch({ headless: true, executablePath: values.browser });
  const faults = [];
  const context = await localContext(browser, site, ledger, faults);
  await context.addInitScript(injectWallet, {
    siteOrigin: site.url,
    rpcUrl: ledger.rpcUrl,
    account: ledger.addresses.alice,
    accounts: [ledger.addresses.alice, ledger.addresses.bob, ledger.addresses.guest],
    contracts: [ledger.addresses.calendar, ledger.addresses.token]
  });
  page = await context.newPage();
  page.setDefaultTimeout(30000);
  await rehearseCalendar(page, ledger, site);
  await context.close();
  page = undefined;
  await site.close();
  site = undefined;
  chain.close();
  chain = undefined;
  chain = await startAnvil(Date.UTC(2026, 11, 2, 12, 15) / 1000);
  const lateStage = path.join(staging, 'midday-launch');
  const late = await deployFixtures(chain, artifacts, lateStage);
  site = await serveStagedSite(path.join(root, 'web'), lateStage, late);
  await run(process.execPath, [
    path.join(root, 'scripts', 'activate.mjs'),
    '--config',
    site.configFile,
    '--tx',
    late.deploymentHash
  ]);
  const publicContext = await localContext(browser, site, late, faults);
  page = await publicContext.newPage();
  await page.goto(site.url + '/#door/1');
  const dialog = page.locator('#door-popup:modal');
  await dialog.getByText(/date ended before the calendar went live/i).waitFor();
  await dialog.locator('[data-act="close-door"]').click();
  await page.locator('#door-2').click();
  const timing = await dialog.locator('.p-timing').innerText();
  const birth = await late.provider.getBlock(late.deploymentBlock);
  const launchMinute = new Date(birth.timestamp * 1000).toISOString().slice(11, 16);
  assert.ok(timing.includes('Opened at launch, ' + launchMinute + ' UTC.'));
  assert.match(timing, /closes 0?3 Dec at 00:00 UTC/i);
  console.log(
    'PASS an actual December 2 midday deployment identifies missed dates and the shortened collecting window'
  );
  if (faults.length) throw Error(faults.join('\n'));
  assert.deepEqual(
    await readFile(shippingConfig),
    shippingBytes,
    'the rehearsal must preserve the project deployment settings byte for byte'
  );
  console.log(
    'PASS all site, wallet and media requests stayed on loopback and project deployment settings stayed byte-identical'
  );
} catch (error) {
  if (page) {
    console.error('Page:', page.url());
    console.error(
      'Visible calendar:',
      (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-1600)
    );
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await site?.close();
  chain?.close();
  await rm(staging, { recursive: true, force: true });
}
