import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { startMockServer } from '../../scripts/mock-server.mjs';

test('public visits use the staged contract without a connected wallet', { timeout: 120_000 }, async (t) => {
  const mock = await startMockServer({ port: 0, day: 0 });
  t.after(() => mock.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  async function visit(t, viewport = { width: 390, height: 844 }) {
    const context = await browser.newContext({ viewport });
    t.after(() => context.close());
    await context.route('**/mock/wallet.js', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
    return context.newPage();
  }

  await t.test('an empty keyboard scan announces the next step and retains focus', async (t) => {
    const page = await visit(t);
    await page.goto(mock.url + '/#wallet');
    const scan = page.getByRole('button', { name: 'Check for wallets' });
    await scan.focus();
    await page.keyboard.press('Enter');
    const state = await page.locator('#main-content').evaluate(root => ({
      focused: document.activeElement.dataset.act || document.activeElement.tagName,
      announcement: root.querySelector('[role=status][data-feedback]').textContent
    }));
    assert.match(state.announcement, /no (ethereum )?wallet (was )?found/i);
    assert.match(state.announcement, /(enable|install|open).*(wallet|extension)/i);
    assert.equal(state.focused, 'discover');
  });

  for (const timing of ['during', 'after']) {
    await t.test('a wallet announced ' + timing + ' a scan receives connect focus', async (t) => {
      const page = await visit(t);
      await page.goto(mock.url + '/#wallet');
      const scan = page.getByRole('button', { name: 'Check for wallets' });
      await scan.focus();
      await page.evaluate(timing => {
        window.addEventListener('eip6963:requestProvider', () => {
          const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
            detail: {
              info: { uuid: 'local-test-wallet', name: 'Local test wallet' },
              provider: { request: () => { throw Error('A scan must not access the account'); } }
            }
          }));
          if (timing === 'during') announce();
          else setTimeout(announce, 70);
        }, { once: true });
      }, timing);
      await page.keyboard.press('Enter');
      const connect = page.getByRole('button', { name: 'Connect wallet', exact: true });
      await connect.waitFor();
      assert.equal(await connect.evaluate(node => node === document.activeElement), true);
    });
  }

  await t.test('retry fetches startup data again and opens the original deep link', async (t) => {
    const page = await visit(t, { width: 1280, height: 900 });
    let attempts = 0;
    await page.route('**/assets/doors.json', route => {
      if (++attempts === 1) return route.fulfill({ status: 503, body: '' });
      return route.continue();
    });
    const url = mock.url + '/?visit=repeat#door/5';
    await page.goto(url);
    await page.getByRole('alert').getByText('Try again', { exact: true }).click();
    await page.getByRole('dialog', { name: 'Door 05' }).waitFor({ timeout: 5000 });
    assert.equal(page.url(), url);
    assert.equal(attempts, 2);
  });

  await t.test('both counters report funded doors and the eve countdown describes collection', async (t) => {
    const page = await visit(t);
    await page.goto(mock.url);
    await page.locator('#door-1').waitFor();
    assert.match(await page.locator('.live-today:visible').innerText(), /^Door 01 starts collecting in /);
    for (const [mode, count] of [['eve', 0], ['collecting', 0], ['day1', 1], ['archive', 4]]) {
      await page.goto(mock.url + '/?preview=' + mode);
      await page.locator('#door-1').waitFor();
      const label = count + ' of 24 doors funded';
      assert.deepEqual(await page.locator('.open-count').allTextContents(), [label, label]);
      await page.getByRole('button', { name: 'Door list', exact: true }).click();
      assert.ok((await page.locator('#inline-panel .p-face').innerText()).includes(label), mode);
    }
  });

  await t.test('the document stops redirects from loading media on an unlisted origin', async (t) => {
    const page = await visit(t);
    const hits = [];
    const unlisted = createServer((req, res) => {
      hits.push(req.url);
      res.writeHead(200, { 'Access-Control-Allow-Origin': '*' }).end();
    });
    await new Promise(resolve => unlisted.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => unlisted.close(resolve)));
    const destination = 'http://127.0.0.1:' + unlisted.address().port;
    await page.route('**/redirect-test/*', route =>
      route.fulfill({ status: 302, headers: { location: destination + new URL(route.request().url()).pathname } })
    );
    await page.goto(mock.url + '/?preview=eve');
    await page.evaluate(async () => {
      const redirects = ['img', 'video'].map(tag => new Promise(resolve => {
        const element = document.createElement(tag);
        element.onerror = element.onload = element.onloadedmetadata = resolve;
        if (tag === 'video') element.preload = 'metadata';
        element.src = '/redirect-test/' + tag;
        document.body.append(element);
      }));
      await Promise.all([...redirects, fetch('/redirect-test/manifest').catch(() => {})]);
    });
    assert.deepEqual(hits, []);
  });

  await t.test('each dated preview loads and both archive films play with their original-sized posters', async (t) => {
    const page = await visit(t, { width: 1280, height: 900 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    for (const mode of ['eve', 'collecting', 'day1', 'archive', 'today']) {
      await page.goto(mock.url + '/?preview=' + mode);
      await page.locator('#door-24').waitFor();
      assert.equal(await page.locator('#doors button').count(), 24, mode);
      if (mode === 'day1') {
        await page.locator('#door-1.has-art').click();
        const dimensions = await page.locator('#door-popup .p-artwork img').evaluate(async image => {
          await image.decode();
          return [image.naturalWidth, image.naturalHeight];
        });
        assert.deepEqual(dimensions, [1254, 1254]);
      }
      if (mode === 'archive') {
        for (const day of [6, 24]) {
          await page.locator('#door-' + day + '.has-art').click();
          const film = page.locator('#door-popup .p-artwork video');
          const dimensions = await film.evaluate(async video => {
            const poster = new Image();
            poster.src = video.poster;
            await poster.decode();
            await video.play();
            if (!video.currentTime) await new Promise(resolve => video.addEventListener('timeupdate', resolve, { once: true }));
            video.pause();
            return [poster.naturalWidth, poster.naturalHeight, video.videoWidth, video.videoHeight, video.currentTime];
          });
          assert.deepEqual(dimensions.slice(0, 4), [1080, 1080, 1080, 1080]);
          assert.ok(dimensions[4] > 0, 'Door ' + day + ' played a decoded frame');
          await page.getByRole('button', { name: 'Close door details' }).click();
        }
      }
    }
    assert.deepEqual(errors, []);
  });

  await t.test('both site URL layouts serve the same official share card', async (t) => {
    const page = await visit(t);
    const roots = ['https://swarmvent.imd.site/', 'https://imd.vibingco.de/swarmvent/'];
    const html = await readFile(new URL('../../web/index.html', import.meta.url), 'utf8');
    const unexpected = [];
    // Serve the candidate at the two real URL shapes without contacting either publisher.
    await page.route('https://**/*', async route => {
      const requestUrl = route.request().url();
      const root = roots.find(base => requestUrl.startsWith(base));
      if (!root) { unexpected.push(requestUrl); return route.abort(); }
      const relativePath = requestUrl.slice(root.length).split('?')[0];
      if (!relativePath) return route.fulfill({ contentType: 'text/html', body: html });
      return route.fulfill({ response: await page.request.get(mock.url + '/' + relativePath) });
    });
    const meta = selector => page.locator('head meta[' + selector + ']').getAttribute('content', { timeout: 1500 });
    const description = 'An onchain advent calendar on Ethereum mainnet where the IMD swarm makes every door.';
    for (const root of roots) {
      await page.goto(root + '?preview=eve');
      await page.locator('#door-24').waitFor();
      assert.equal(await meta('name="description"'), description);
      for (const [attribute, prefix] of [['property', 'og:'], ['name', 'twitter:']]) {
        assert.equal(await meta(attribute + '="' + prefix + 'title"'), 'Swarmvent Calendar');
        assert.equal(await meta(attribute + '="' + prefix + 'description"'), description);
      }
      assert.equal(await meta('name="twitter:card"'), 'summary_large_image');
      const url = await meta('property="og:image"');
      assert.equal(await meta('name="twitter:image"'), url);
      assert.equal(new URL(url).origin + '/', roots[0]);
      assert.equal(await meta('property="og:image:width"'), '1200');
      assert.equal(await meta('property="og:image:height"'), '630');
      const response = await page.goto(url);
      assert.equal(response.status(), 200);
      assert.equal(response.headers()['content-type'], 'image/jpeg');
      assert.deepEqual(await page.locator('img').evaluate(async image => {
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      }), [1200, 630]);
    }
    assert.deepEqual(unexpected, []);
  });
});
