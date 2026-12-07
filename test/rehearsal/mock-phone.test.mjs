import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Contract, JsonRpcProvider, parseEther } from 'ethers';
import { devices, webkit } from 'playwright-core';
import { startMockServer } from '../../scripts/mock-server.mjs';

const screenshot = new URL('../../output/playwright/mock-e2e/phone.png', import.meta.url);
const abi = JSON.parse(await readFile(new URL('../../web/assets/swarmvent-abi.json', import.meta.url)));
const word = 'starlight';
const amount = parseEther('0.5');

async function checkImage(image) {
  await image.waitFor();
  return image.evaluate(async (element) => {
    await element.decode();
    return { width: element.naturalWidth, height: element.naturalHeight, url: element.currentSrc };
  });
}

test(
  'a phone contributes a word, opens its artwork and reconnects to the minted souvenirs',
  { timeout: 120_000 },
  async (t) => {
    const mock = await startMockServer({ port: 0 });
    t.after(() => mock.close());
    const config = await fetch(mock.url + '/deployment.json').then((r) => r.json());
    const state = await fetch(mock.url + '/mock/state').then((r) => r.json());
    assert.equal(config.chainId, 31337);
    assert.equal(state.day, 1);
    assert.equal(state.doors[0].status, 'collecting');
    assert.ok(
      [...config.rpcUrls, config.gateway, config.apiBase].every(
        (url) => new URL(url).hostname === '127.0.0.1'
      )
    );
    const provider = new JsonRpcProvider(config.rpcUrls[0], undefined, { cacheTimeout: -1 });
    t.after(() => provider.destroy());
    assert.equal((await provider.getNetwork()).chainId, 31337n);
    const calendar = new Contract(config.contractAddress, abi, provider);
    const token = new Contract(
      config.imdAddress,
      [
        'function allowance(address,address) view returns(uint256)',
        'function balanceOf(address) view returns(uint256)'
      ],
      provider
    );
    const [alice, bob] = state.accounts.map((account) => account.address);
    const browser = await webkit.launch();
    t.after(() => browser.close());
    const context = await browser.newContext(devices['iPhone 13']);
    const faults = [];
    await context.route('**/*', (route) => {
      const { hostname, protocol } = new URL(route.request().url());
      if (hostname === '127.0.0.1' || ['data:', 'blob:'].includes(protocol)) return route.continue();
      faults.push('Unexpected request outside the local fixture: ' + hostname);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (error) => {
      const message = page.url() + ' ' + error.message + '\n' + error.stack;
      faults.push(message);
      t.diagnostic(message);
    });
    const inline = page.locator('#inline-panel');
    const connect = page.getByRole('button', { name: 'Connect wallet', exact: true });
    const holdings = page.locator('.p-holdings');
    const goToHoldings = () =>
      page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'My doors' }).tap();
    async function connectFrom(section) {
      await section.getByRole('button', { name: 'Connect wallet', exact: true }).tap();
      await page.getByRole('heading', { name: 'Connect a wallet', exact: true }).waitFor();
      await connect.tap();
    }

    await page.goto(mock.url);
    await inline.getByRole('heading', { name: 'Door 01', exact: true }).waitFor();
    assert.equal(await inline.getAttribute('data-door-layout'), 'inline');
    assert.equal(await page.locator('#door-popup:modal').count(), 0);
    assert.equal(await page.locator('#doors button[data-day]').count(), 24);
    assert.equal(
      await page.evaluate(() => matchMedia('(pointer:coarse)').matches && innerWidth === 390),
      true
    );
    const house = await page.locator('.facade-image').boundingBox();
    const detail = await inline.boundingBox();
    assert.ok(detail.y >= house.y + house.height - 1, 'phone opens today’s door below the house');

    const [touch] = await Promise.all([
      page.evaluate(
        () =>
          new Promise((resolve) =>
            document.addEventListener(
              'pointerdown',
              (event) => resolve([event.pointerType, event.isTrusted]),
              { once: true }
            )
          )
      ),
      inline.getByLabel('Your word').tap()
    ]);
    assert.deepEqual(touch, ['touch', true]);
    await inline.getByLabel('Your word').fill(word);
    await inline.locator('input[name=amount]').fill('0.5');
    await connectFrom(inline);
    assert.equal(await inline.getByLabel('Your word').inputValue(), word);
    await inline.getByRole('button', { name: /approve.*0\.50.*imd/i }).tap();
    const pay = inline.getByRole('button', { name: /add word.*0\.50.*imd/i });
    await pay.waitFor();
    assert.equal(await token.allowance(alice, config.contractAddress), amount);
    await pay.tap();
    await inline.getByRole('heading', { name: /swarm is making/i }).waitFor();
    const funded = await calendar.doorInfo(1);
    assert.equal(funded.status, 1n);
    assert.equal(funded.raised, amount);
    assert.equal(funded.words[0], word);
    assert.equal(await calendar.paidBy(1, alice), amount);
    assert.equal(await token.balanceOf(alice), parseEther('9.5'));

    await page.getByRole('link', { name: 'Local test controls' }).tap();
    await page.getByLabel('Ordered door').selectOption({ label: 'Door 01' });
    await page.getByRole('button', { name: 'Deliver artwork' }).tap();
    await page.locator('output').filter({ hasText: 'Confirmed on the local chain.' }).waitFor();
    const delivered = await calendar.doorInfo(1);
    assert.equal(delivered.status, 3n);
    assert.equal(delivered.requestId, funded.requestId);
    await page.getByLabel('Wallet for this tab').selectOption(bob);
    await page.getByRole('link', { name: 'Open the calendar' }).tap();
    const frame = page.locator('#door-1 img.door-art');
    const preview = await checkImage(frame);
    assert.deepEqual([preview.width, preview.height], [1254, 1254]);
    assert.match(new URL(preview.url).pathname, /^\/ipfs\/[^/]+\/artifacts\/print\.png$/);
    const bounds = await page.locator('#door-1').boundingBox();
    const art = await frame.boundingBox();
    assert.ok(
      art.x >= bounds.x - 1 &&
        art.y >= bounds.y - 1 &&
        art.x + art.width <= bounds.x + bounds.width + 1 &&
        art.y + art.height <= bounds.y + bounds.height + 1
    );
    assert.deepEqual(await checkImage(inline.locator('.p-artwork img')), preview);
    await mkdir(new URL('./', screenshot), { recursive: true });
    await page.screenshot({
      path: fileURLToPath(screenshot),
      fullPage: true,
      scale: 'css',
      animations: 'disabled'
    });
    await inline.getByRole('button', { name: 'View full-size artwork' }).tap();
    const viewer = inline.getByRole('dialog', { name: 'Advent illustration' });
    assert.deepEqual(await checkImage(viewer.locator('img')), preview);
    await viewer.getByRole('button', { name: 'Close', exact: true }).tap();
    await viewer.waitFor({ state: 'hidden' });
    assert.equal(await inline.locator('.p-artwork img').isVisible(), true);

    await connectFrom(inline);
    await inline.getByRole('button', { name: 'Mint free', exact: true }).tap();
    await inline.getByText('This wallet has minted this door.', { exact: true }).waitFor();
    const [mint] = await calendar.queryFilter(calendar.filters.Taken(1, bob), config.deploymentBlock);
    assert.equal(await calendar.ownerOf(mint.args.tokenId), bob);
    assert.equal(await calendar.hasTaken(1, bob), true);
    assert.equal(await token.balanceOf(bob), parseEther('10'));
    await goToHoldings();
    const minted = holdings.getByRole('link', { name: /Door 01.*Free mint/i });
    await minted.waitFor();
    assert.match(await minted.innerText(), new RegExp('Token #' + mint.args.tokenId));
    await page.reload();
    await connectFrom(page.locator('main'));
    await minted.waitFor();
    assert.equal(await holdings.getByRole('link').count(), 1);

    await page.getByRole('link', { name: 'Local test controls' }).tap();
    await page.getByLabel('Wallet for this tab').selectOption(alice);
    await page.getByRole('link', { name: 'Open the calendar' }).tap();
    await goToHoldings();
    await connectFrom(page.locator('main'));
    const souvenir = holdings.getByRole('link', { name: /Door 01.*Elfed.*starlight/i });
    await souvenir.waitFor();
    const [elf] = await calendar.queryFilter(calendar.filters.Elfed(1, null, alice), config.deploymentBlock);
    assert.equal(elf.args.paid, amount);
    assert.equal(await calendar.ownerOf(elf.args.tokenId), alice);
    assert.match(await souvenir.innerText(), new RegExp('Token #' + elf.args.tokenId));
    assert.equal(await holdings.getByRole('link').count(), 1);
    assert.deepEqual(faults, []);
    t.diagnostic(
      'WebKit ' +
        browser.version() +
        ', iPhone 13 touch profile. Door 1 local payment ' +
        elf.transactionHash +
        ', delivery request ' +
        delivered.requestId +
        ', mint ' +
        mint.transactionHash
    );
  }
);
