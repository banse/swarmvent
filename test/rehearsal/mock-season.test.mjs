import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Contract, JsonRpcProvider, parseEther } from 'ethers';
import { chromium } from 'playwright-core';
import { startMockServer } from '../../scripts/mock-server.mjs';

const words = [
  'lantern',
  'ribbon',
  'moss',
  'biscuit',
  'moon',
  'frost',
  'candle',
  'evergreen',
  'copper',
  'starlight',
  'pine',
  'tinsel',
  'wreath',
  'sleigh',
  'mittens',
  'juniper',
  'chimney',
  'carol',
  'robin',
  'nutmeg',
  'ember',
  'solstice',
  'snow',
  'dawn'
];
const refundDay = 12;
const filmDays = [6, 24];
const archiveFile = fileURLToPath(new URL('../../output/playwright/mock-e2e/archive.png', import.meta.url));

async function json(url) {
  const res = await fetch(url);
  assert.equal(res.status, 200, url);
  return res.json();
}

async function visitControls(page, url) {
  await page.goto(url + '/mock/');
  await page.locator('#session').filter({ hasText: 'Anvil 31337' }).waitFor();
}

async function control(page, name) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/mock/action' && res.request().method() === 'POST'
    ),
    page.getByRole('button', { name, exact: true }).click()
  ]);
  const result = await response.json();
  assert.equal(response.status(), 200, result.error);
  await page.locator('output').filter({ hasText: 'Confirmed on the local chain.' }).waitFor();
  return result;
}

async function useWallet(page, account) {
  await page.getByLabel('Wallet for this tab').selectOption(account.address);
  await page.getByRole('link', { name: 'Open the calendar' }).click();
}

async function connectFromDoor(page, door) {
  await door.getByRole('button', { name: /connect.*wallet/i }).click();
  await page.locator('#main-content').getByRole('button', { name: 'Connect wallet', exact: true }).click();
}

async function inspectArt(page, door, day, directory) {
  if (!filmDays.includes(day)) {
    const picture = door.locator('.p-artwork img');
    await picture.waitFor();
    assert.equal(await picture.getAttribute('src'), directory + 'print.png');
    assert.deepEqual(
      await picture.evaluate(async (img) => {
        await img.decode();
        return [img.naturalWidth, img.naturalHeight];
      }),
      [1254, 1254],
      'illustration for door ' + day
    );
    return;
  }
  const film = door.locator('.p-artwork video');
  await film.waitFor();
  assert.equal(await film.getAttribute('poster'), directory + 'poster.png');
  assert.ok(await film.evaluate((v) => v.controls && v.muted && v.paused && Boolean(v.poster)));
  await film.press('Space');
  const metrics = () =>
    film.evaluate((v) => {
      const q = v.getVideoPlaybackQuality();
      return {
        time: v.currentTime,
        frames: q.totalVideoFrames - q.droppedVideoFrames,
        width: v.videoWidth,
        height: v.videoHeight
      };
    });
  const before = await metrics();
  await page.waitForFunction(
    (before) => {
      const v = document.querySelector('#door-popup .p-artwork video');
      if (!v || v.paused || v.currentTime <= before.time + 0.15) return false;
      const q = v.getVideoPlaybackQuality();
      return q.totalVideoFrames - q.droppedVideoFrames > before.frames + 1;
    },
    before,
    { timeout: 8_000 }
  );
  const after = await metrics();
  assert.deepEqual([after.width, after.height], [1080, 1080]);
  assert.equal(await film.evaluate((v) => v.currentSrc), directory + 'video.mp4');
  console.log(
    'Door ' +
      day +
      ' played ' +
      after.frames +
      ' displayed frames at ' +
      after.width +
      '×' +
      after.height +
      '.'
  );
}

test('all 24 Advent dates from a fresh eve to the public archive', { timeout: 900_000 }, async (t) => {
  const started = Date.now();
  const mock = await startMockServer({ port: 0, day: 0 });
  t.after(() => mock.close());
  const config = await json(mock.url + '/deployment.json');
  assert.equal(config.chainId, 31337);
  for (const url of [mock.url, ...config.rpcUrls, config.apiBase, config.gateway]) {
    assert.equal(new URL(url).hostname, '127.0.0.1');
  }
  const state = () => json(mock.url + '/mock/state');
  const eve = await state();
  assert.equal(eve.day, 0);
  assert.equal(eve.price, '0.5');
  assert.equal(eve.doors.length, 24);
  assert.ok(eve.doors.every((d) => d.status === 'upcoming' && d.raised === '0.0'));
  const { accounts } = eve;
  assert.deepEqual(
    accounts.map((a) => a.name),
    ['alice', 'bob', 'guest']
  );
  const payer = (day) => accounts[(day - 1) % accounts.length];
  const receiver = (day) => accounts[day % accounts.length];
  const provider = new JsonRpcProvider(config.rpcUrls[0], 31337, { staticNetwork: true, cacheTimeout: -1 });
  t.after(() => provider.destroy());
  const calendar = new Contract(
    config.contractAddress,
    await json(mock.url + '/assets/swarmvent-abi.json'),
    provider
  );
  const token = new Contract(
    config.imdAddress,
    ['function balanceOf(address) view returns (uint256)'],
    provider
  );
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const origins = new Set([mock.url, new URL(config.rpcUrls[0]).origin, new URL(config.apiBase).origin]);
  const faults = [];
  async function newVisitor() {
    const context = await browser.newContext({
      viewport: { width: 1600, height: 1100 },
      serviceWorkers: 'block'
    });
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (origins.has(url.origin) || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
      faults.push('Unexpected request to ' + url.origin);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on('pageerror', (e) => faults.push(e.message));
    return page;
  }
  const page = await newVisitor();
  const door = page.locator('#door-popup:modal');
  const previewUrls = new Map();
  await page.goto(mock.url);
  await page.locator('#door-24[data-status=upcoming]').waitFor();
  assert.equal(await page.locator('#doors button[data-status=upcoming]').count(), 24);
  await page.locator('#door-1').click();
  await door.getByText('Upcoming', { exact: true }).waitFor();
  assert.equal(await door.locator('input[name=word]').count(), 0);

  for (let day = 1; day <= 24; day++) {
    try {
      const word = words[day - 1],
        amount = day === refundDay ? '0.20' : '0.50';
      await visitControls(page, mock.url);
      await page.getByLabel('Hours to advance').fill(day === 1 ? '13' : '24');
      const next = await control(page, 'Advance time');
      assert.equal(next.day, day);
      assert.equal(next.doors[day - 1].status, 'collecting');
      assert.ok(next.doors.slice(day).every((d) => d.status === 'upcoming'));
      if (day > refundDay) assert.equal(next.doors[refundDay - 1].status, 'closed');
      await useWallet(page, payer(day));
      await door.getByLabel('Your word').fill(word);
      await door.locator('input[name=amount]').fill(amount);
      await connectFromDoor(page, door);
      await door
        .getByRole('button', { name: new RegExp('approve.*' + amount.replace('.', '\\.') + '.*IMD', 'i') })
        .click();
      await door
        .getByRole('button', { name: new RegExp('add word.*' + amount.replace('.', '\\.') + '.*IMD', 'i') })
        .click();
      await door
        .getByRole('heading', {
          name: day === refundDay ? 'Your word is in' : 'The swarm is making this door',
          exact: true
        })
        .waitFor();
      const paid = (await state()).doors[day - 1];
      assert.equal(paid.raised, day === refundDay ? '0.2' : '0.5');
      assert.equal(await calendar.paidBy(day, payer(day).address), parseEther(amount));
      if (day === refundDay) {
        assert.equal(paid.status, 'collecting');
        assert.equal(await door.locator('[data-act=mint]').count(), 0);
        console.log('Door ' + day + ' retained its 0.20 IMD contribution below the goal.');
        continue;
      }
      assert.equal(paid.status, 'ordered');
      await visitControls(page, mock.url);
      await page.getByLabel('Ordered door').selectOption(String(day));
      const delivered = await control(page, 'Deliver artwork');
      assert.equal(delivered.doors[day - 1].status, 'delivered');
      const { uri } = await calendar.doorInfo(day);
      assert.match(uri, /^ipfs:\/\/[a-z0-9]+\/result\.json$/);
      const directory = new URL('artifacts/', uri.replace('ipfs://', config.gateway)).href;
      previewUrls.set(day, directory + (filmDays.includes(day) ? 'poster.png' : 'print.png'));
      await useWallet(page, receiver(day));
      await inspectArt(page, door, day, directory);
      await connectFromDoor(page, door);
      await door.locator('[data-act=mint]').click();
      await door.getByText('This wallet has minted this door.', { exact: true }).waitFor();
      assert.equal(await calendar.hasTaken(day, receiver(day).address), true);
      console.log('Door ' + day + ' confirmed its paid word, delivery and free mint.');
    } catch (error) {
      throw new Error('Season rehearsal stopped on December ' + day + ' at ' + page.url(), { cause: error });
    }
  }

  await visitControls(page, mock.url);
  await page.getByLabel('Hours to advance').fill('24');
  const archive = await control(page, 'Advance time');
  assert.equal(archive.day, 0);
  assert.equal(new Date(archive.timestamp * 1000).getUTCDate(), 25);
  assert.equal(archive.doors.filter((d) => d.status === 'delivered').length, 23);
  const claimant = payer(refundDay);
  await useWallet(page, claimant);
  await page.locator('#door-' + refundDay).click();
  await door.getByRole('button', { name: /check my refund/i }).click();
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  const [souvenir] = await calendar.queryFilter(calendar.filters.Elfed(refundDay), config.deploymentBlock);
  assert.equal(await calendar.ownerOf(souvenir.args.tokenId), claimant.address);
  const balance = await token.balanceOf(claimant.address);
  await door.getByRole('button', { name: /reclaim 0\.20 IMD/i }).click();
  await door.getByText(/you reclaimed 0\.20 imd/i).waitFor();
  assert.equal(await token.balanceOf(claimant.address), balance + parseEther('0.2'));
  assert.equal(await calendar.hasReclaimed(refundDay, claimant.address), true);
  assert.equal(await calendar.ownerOf(souvenir.args.tokenId), claimant.address);
  const metadata = JSON.parse(
    Buffer.from((await calendar.tokenURI(souvenir.args.tokenId)).split(',')[1], 'base64').toString()
  );
  assert.ok(metadata.attributes.some((a) => a.trait_type === 'word' && a.value === words[refundDay - 1]));
  await door.getByRole('link', { name: 'My doors' }).first().click();
  await page
    .locator('#main-content')
    .getByText(new RegExp(words[refundDay - 1], 'i'))
    .first()
    .waitFor();

  const [elves, orders, deliveries, taken, refunds] = await Promise.all(
    ['Elfed', 'DoorOrdered', 'DoorDelivered', 'Taken', 'Reclaimed'].map((name) =>
      calendar.queryFilter(name, config.deploymentBlock)
    )
  );
  assert.deepEqual(
    [elves.length, orders.length, deliveries.length, taken.length, refunds.length],
    [24, 23, 23, 23, 1]
  );
  assert.equal(await calendar.totalSupply(), 47n);
  assert.equal(
    elves.reduce((sum, e) => sum + e.args.paid, 0n),
    parseEther('11.7')
  );
  assert.equal(
    orders.reduce((sum, e) => sum + e.args.price, 0n),
    parseEther('11.5')
  );
  assert.equal(refunds[0].args.amount, parseEther('0.2'));
  assert.equal(refunds[0].args.day, BigInt(refundDay));
  assert.equal(refunds[0].args.wallet, claimant.address);
  const wantedHoldings = new Map(accounts.map((a) => [a.address, 0]));
  for (const entry of [...elves, ...taken]) {
    const { day, wallet, tokenId } = entry.args;
    const expected = entry.fragment.name === 'Elfed' ? payer(Number(day)) : receiver(Number(day));
    assert.equal(wallet, expected.address);
    assert.equal(await calendar.ownerOf(tokenId), expected.address);
    wantedHoldings.set(wallet, wantedHoldings.get(wallet) + 1);
    if (entry.fragment.name === 'Elfed') assert.equal(entry.args.word, words[Number(day) - 1]);
  }
  assert.deepEqual(
    deliveries.map((e) => e.args.requestId),
    orders.map((e) => e.args.requestId)
  );
  const orderedDays = Array.from({ length: 24 }, (_, i) => i + 1).filter((d) => d !== refundDay);
  assert.deepEqual(
    orders.map((e) => Number(e.args.day)),
    orderedDays
  );
  assert.deepEqual(
    deliveries.map((e) => Number(e.args.day)),
    orderedDays
  );
  assert.equal(new Set(orders.map((e) => e.args.requestId)).size, 23);
  for (const { args } of orders) {
    assert.equal(args.price, parseEther('0.5'));
    assert.equal(args.attempt, 1n);
    assert.equal(args.payer, payer(Number(args.day)).address);
  }
  assert.deepEqual(
    (await state()).accounts.map((a) => a.balance),
    ['6.0', '6.0', '6.5']
  );
  for (const [account, count] of wantedHoldings)
    assert.equal(await calendar.balanceOf(account), BigInt(count));
  await page.context().close();

  const publicPage = await newVisitor();
  await publicPage.goto(mock.url);
  await publicPage.getByText('Advent archive', { exact: true }).first().waitFor();
  await publicPage.waitForFunction(() => document.querySelectorAll('#doors .has-art img[src]').length === 23);
  const thumbs = publicPage.locator('#doors .has-art img.door-art');
  assert.ok(
    await thumbs.evaluateAll(async (images) => {
      await Promise.all(images.map((img) => img.decode()));
      return images.every((img) => img.naturalWidth > 0);
    })
  );
  assert.match(await publicPage.locator('#door-' + refundDay).getAttribute('aria-label'), /returned/i);
  assert.equal(new Set(previewUrls.values()).size, 23);
  for (const [day, expected] of previewUrls) {
    assert.equal(await publicPage.locator('#door-' + day + ' .door-art').getAttribute('src'), expected);
  }
  await publicPage.locator('#door-1').click();
  const publicDoor = publicPage.locator('#door-popup:modal');
  await publicDoor.getByText(/the mint window has closed/i).waitFor();
  assert.equal(await publicDoor.locator('[data-act=mint]').count(), 0);
  assert.equal(await calendar.hasTaken(1, payer(1).address), false);
  await publicDoor.locator('[data-act=close-door]').click();
  await publicPage.locator('#calendar-list').click();
  assert.equal(await publicDoor.locator('.p-door-list a').count(), 24);
  await publicDoor.locator('[data-act=close-door]').click();
  await publicPage.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
  });
  await mkdir(path.dirname(archiveFile), { recursive: true });
  await publicPage.screenshot({ path: archiveFile, fullPage: true, animations: 'disabled' });
  assert.deepEqual(faults, []);
  console.log(
    'Verified 24 paid words, 23 deliveries, 21 illustrations, 2 played films, 23 free mints, 1 refund and the ownership of all 47 NFTs across three wallets in ' +
      ((Date.now() - started) / 1000).toFixed(1) +
      ' s.'
  );
});
