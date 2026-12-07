// Run with node --test test/rehearsal/mock-server.test.mjs to exercise a normal browser against disposable Anvil.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { startMockServer } from '../../scripts/mock-server.mjs';
import { rehearseMissingTransaction } from './journey.mjs';

test(
  'a normal browser pays, receives, mints and reopens on the local calendar with a real deployment in its source folder',
  { timeout: 120_000 },
  async (t) => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'swarmvent-mock-test-'));
    t.after(() => rm(tmp, { recursive: true, force: true }));
    const webRoot = path.join(tmp, 'web');
    await cp(new URL('../../web/', import.meta.url), webRoot, { recursive: true });
    const realConfig = path.join(webRoot, 'deployment.json');
    const fixture = JSON.stringify({
      ...JSON.parse(await readFile(realConfig, 'utf8')),
      chainId: 1,
      contractAddress: '0x' + '66'.repeat(20),
      deploymentBlock: 1,
      rpcUrls: ['https://example.invalid/never-used']
    });
    await writeFile(realConfig, fixture);
    const mock = await startMockServer({ port: 0, webRoot });
    t.after(() => mock.close());
    const home = mock.url;
    const config = await (await fetch(home + '/deployment.json')).json();
    assert.equal(config.chainId, 31337);
    assert.match(config.runtimeCodeHash, /^0x[0-9a-f]{64}$/);
    assert.ok(
      [...config.rpcUrls, config.gateway, config.apiBase].every(
        (url) => new URL(url).hostname === '127.0.0.1'
      )
    );
    const state = () => fetch(home + '/mock/state').then((r) => r.json());
    const initial = await state();
    assert.equal(initial.day, 1);
    assert.equal(initial.price, '0.5');
    assert.deepEqual(
      initial.accounts.map((a) => a.balance),
      ['10.0', '10.0', '10.0']
    );
    const denied = await fetch(home + '/mock/action', {
      method: 'POST',
      headers: { Origin: 'https://example.invalid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'advance', hours: 24 })
    });
    assert.equal(denied.status, 403);
    assert.equal((await state()).day, 1);
    await assert.rejects(startMockServer({ port: Number(new URL(home).port) }), { code: 'EADDRINUSE' });
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 1360, height: 940 } });
    const faults = [];
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === '127.0.0.1' || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
      faults.push(url.href);
      return route.abort();
    });
    // A normal installed wallet may own window.ethereum and also announce itself via EIP-6963.
    await context.addInitScript(() => {
      const installed = {
        request() {
          throw Error('An installed wallet was used for local funds');
        }
      };
      Object.defineProperty(window, 'ethereum', { value: installed });
      window.addEventListener('eip6963:requestProvider', () =>
        window.dispatchEvent(
          new CustomEvent('eip6963:announceProvider', {
            detail: { info: { uuid: crypto.randomUUID(), name: 'Installed wallet' }, provider: installed }
          })
        )
      );
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => faults.push(error.message));
    await page.goto(home);
    await page.locator('#door-1').click();
    const door = page.locator('#door-popup:modal');
    await door.getByLabel('Your word').fill('cinnamon');
    await door.locator('input[name=amount]').fill('0.5');
    await door.getByRole('button', { name: /connect.*wallet/i }).click();
    assert.equal(await page.getByText('Installed wallet', { exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
    await door.getByRole('button', { name: /approve.*0\.50.*imd/i }).click();
    await door.getByRole('button', { name: /add word.*0\.50.*imd/i }).click();
    await door.getByRole('heading', { name: /swarm is making/i }).waitFor();
    assert.equal((await state()).doors[0].status, 'ordered');
    const firstState = Promise.withResolvers();
    await page.route('**/mock/state', async route => {
      await firstState.promise;
      await route.continue();
    }, {times: 1});
    const reading = page.waitForRequest(request => new URL(request.url()).pathname === '/mock/state');
    await page.goto(home + '/mock/', {waitUntil: 'commit'});
    await reading;
    const deliver = page.getByRole('button', {name: 'Deliver artwork'});
    const waitingForDoor = await deliver.isDisabled();
    firstState.resolve();
    assert.equal(waitingForDoor, true, 'Intake controls must wait for the initial list of ordered doors.');
    await deliver.click();
    await page.locator('output').filter({ hasText: 'Confirmed on the local chain.' }).waitFor();
    assert.equal((await state()).doors[0].status, 'delivered');
    await page.getByLabel('Wallet for this tab').selectOption(initial.accounts[1].address);
    await page.getByRole('link', { name: 'Open the calendar' }).click();
    const artwork = door.locator('.p-artwork img');
    await artwork.waitFor();
    assert.equal(
      await artwork.evaluate(async (img) => {
        await img.decode();
        return img.naturalWidth;
      }),
      1254
    );
    // Consent is explicit when the app loads. The normal Connect button now chooses Bob.
    await page.goto(home + '/#wallet');
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
    await page.goto(home + '/#door/1');
    await door.locator('[data-act=mint]').click();
    await door.getByText('This wallet has minted this door.', { exact: true }).waitFor();
    await page.goto(home + '/mock/');
    await page.getByRole('button', { name: 'Reopen door as owner' }).click();
    await page.locator('output').filter({ hasText: 'Confirmed on the local chain.' }).waitFor();
    assert.equal((await state()).doors[0].status, 'failed');
    await page.goto(home + '/#wallet');
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
    await page.goto(home + '/#door/1');
    await door.getByRole('button', { name: /approve retry.*0\.50/i }).click();
    await door.getByRole('button', { name: /retry order.*0\.50/i }).click();
    await door.getByRole('heading', { name: /swarm is making/i }).waitFor();
    await page.goto(home + '/mock/');
    await page.getByRole('button', { name: 'Refuse order' }).click();
    await page.locator('output').filter({ hasText: 'Confirmed on the local chain.' }).waitFor();
    assert.equal((await state()).doors[0].status, 'failed');
    await page.getByLabel('Hours to advance').fill('24');
    await page.getByRole('button', { name: 'Advance time' }).click();
    await page.locator('#session').filter({ hasText: '2026-12-02' }).waitFor();
    await page.getByLabel('Test IMD per order or retry').fill('0.65');
    await page.getByRole('button', { name: 'Set price' }).click();
    await page.locator('#session').filter({ hasText: '0.65 IMD per order' }).waitFor();
    const finalState = await state();
    assert.equal(finalState.day, 2);
    assert.equal(finalState.price, '0.65');
    assert.equal(finalState.accounts[0].balance, '9.5');
    assert.equal(finalState.accounts[1].balance, '9.5');
    await page.goto(home + '/#calendar');
    await rehearseMissingTransaction(page, config.contractAddress, initial.accounts[1].address);
    assert.deepEqual(faults, []);
    assert.equal(await readFile(realConfig, 'utf8'), fixture);
  }
);
