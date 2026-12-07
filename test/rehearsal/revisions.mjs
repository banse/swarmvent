import assert from 'node:assert/strict';
import { id, parseEther, toUtf8String } from 'ethers';

async function confirmRetry({ dialog, ledger, until }, day, price, attempt, payer = ledger.addresses.alice) {
  const { calendar, token, addresses } = ledger;
  await dialog.getByRole('button', { name: 'Approve retry · ' + price + ' IMD', exact: true }).click();
  await until(
    async () => (await token.allowance(payer, addresses.calendar)) === parseEther(price),
    'exact live retry allowance'
  );
  await dialog.getByRole('button', { name: 'Retry order · ' + price + ' IMD', exact: true }).click();
  await until(
    async () => (await calendar.doorInfo(day)).orders === BigInt(attempt),
    'order attempt ' + attempt
  );
  assert.equal(await token.allowance(payer, addresses.calendar), 0n);
  const { requestId } = await calendar.doorInfo(day);
  const [ordered] = await calendar.queryFilter(
    calendar.filters.DoorOrdered(day, requestId),
    ledger.deploymentBlock
  );
  assert.equal((await ledger.provider.getTransactionReceipt(ordered.transactionHash)).from, payer);
  return requestId;
}

async function visibleImage(dialog, part) {
  await dialog.locator('.p-artwork img').filter({ visible: true }).waitFor();
  const image = dialog.locator('.p-artwork img');
  await image.page().waitForFunction(
    (fragment) => {
      const img = document.querySelector('#door-popup .p-artwork img');
      return img?.complete && img.naturalWidth > 0 && img.src.includes(fragment);
    },
    part,
    { timeout: 45000 }
  );
  return image.getAttribute('src');
}

async function skipFutureWord({ ledger, dialog, refresh }, day, words, slot, tokenIds) {
  const { calendar, intake } = ledger;
  const before = await calendar.doorInfo(day);
  const sentBody = toUtf8String(await intake.lastBody());
  const phrase = words.join(' ');
  const remaining = words.filter((_, index) => index !== slot - 1);
  assert.equal(sentBody.split(phrase).length, 2, 'the full paid phrase occurs once in this submitted order');
  const nextBody = sentBody.replace(phrase, remaining.join(' '));
  const readToken = async (id) => ({
    id,
    owner: await calendar.ownerOf(id),
    uri: await calendar.tokenURI(id)
  });
  const originals = await Promise.all(tokenIds.map(readToken));
  const paidWords = [];
  for (const { uri } of originals) {
    const { attributes } = JSON.parse(Buffer.from(uri.split(',')[1], 'base64').toString());
    assert.ok(attributes.find((attr) => attr.trait_type === 'phrase').value.includes(phrase));
    const word = attributes.find((attr) => attr.trait_type === 'word');
    if (word) paidWords.push(word.value);
  }
  assert.deepEqual(paidWords.sort(), [...words].sort());
  const receipt = await (await calendar.skipWord(day, slot)).wait();
  assert.equal(receipt.from, await calendar.owner());
  const [skipped] = await calendar.queryFilter(
    calendar.filters.WordSkipped(day),
    receipt.blockNumber,
    receipt.blockNumber
  );
  assert.equal(skipped.args.slot, BigInt(slot));
  assert.equal(await calendar.skippedWords(day), 1n << BigInt(slot - 1));
  const after = await calendar.doorInfo(day);
  for (const field of ['requestId', 'status', 'uri', 'resultHash', 'requestedAt', 'deliveredAt', 'orders']) {
    assert.equal(after[field], before[field], 'skipping a word preserves the existing door ' + field);
  }
  assert.equal(
    toUtf8String(await intake.lastBody()),
    sentBody,
    'the request already submitted keeps its exact body'
  );
  assert.equal(toUtf8String(await calendar.bodyOf(day)), nextBody);
  assert.deepEqual(
    await Promise.all(tokenIds.map(readToken)),
    originals,
    'every issued token keeps its owner and exact metadata'
  );
  await refresh();
  const skippedNote = dialog.locator('[data-skipped-words]').filter({ hasText: words[slot - 1] });
  await skippedNote.waitFor();
  const note = await skippedNote.innerText();
  assert.match(note, /future|later|next/i);
  assert.match(note, /NFT|souvenir/i);
  const wordsNote = await dialog.locator('[data-retry-words]').innerText();
  assert.match(wordsNote, /order/i);
  for (const word of remaining) assert.ok(wordsNote.includes(word));
  assert.equal(wordsNote.includes(words[slot - 1]), false);
  return nextBody;
}

export async function rehearseReopen(visit, first) {
  const { page, ledger, site, dialog, open, close, refresh, until, check } = visit;
  const { calendar, intake, addresses } = ledger;
  await page.evaluate((address) => window.rehearsalWallet.select(address), addresses.bob);
  await open(1);
  await dialog.locator('[data-act="mint"]').waitFor();
  assert.equal(await calendar.canRetry(1), false);
  const originalArt = await visibleImage(dialog, first.cid);
  const [paid, free] = await Promise.all([
    calendar.queryFilter(calendar.filters.Elfed(1), ledger.deploymentBlock),
    calendar.queryFilter(calendar.filters.Taken(1), ledger.deploymentBlock)
  ]);
  assert.equal(paid.length, 2);
  assert.equal(free.length, 1);
  const filtered = await skipFutureWord(
    visit,
    1,
    ['pine', 'lantern'],
    2,
    [...paid, ...free].map((event) => event.args.tokenId)
  );
  assert.equal(await visibleImage(dialog, first.cid), originalArt);
  assert.equal(
    await dialog.locator('.p-facts div').filter({ hasText: 'Paid words' }).locator('dd').innerText(),
    'pine, lantern'
  );
  const usedWords = dialog.locator('.p-facts div').filter({ hasText: 'Words used' }).locator('dd');
  assert.equal(await usedWords.innerText(), 'pine, lantern');
  assert.equal(await dialog.locator('[data-act="mint"]').isEnabled(), true);
  assert.equal(await dialog.locator('[data-act="approve-retry"],[data-act="retry"]').count(), 0);
  await (await calendar.reopenDoor(1)).wait();
  assert.equal((await calendar.doorInfo(1)).uri, first.uri);
  assert.equal(await calendar.reopened(1), true);
  await refresh();
  await dialog
    .locator('[data-failure-reason]')
    .filter({ hasText: /reopened/i })
    .waitFor();
  await dialog.locator('[data-reopened]').waitFor();
  assert.equal(await dialog.locator('[data-act="mint"]').count(), 0);
  assert.equal(await dialog.locator('.p-artwork img').count(), 0);
  await until(
    async () => !(await page.locator('#door-1').getAttribute('class')).includes('has-art'),
    'reopened shutter to stop showing stale art'
  );
  await page.evaluate((address) => window.rehearsalWallet.select(address), addresses.alice);
  await confirmRetry(visit, 1, '0.50', 2);
  assert.equal(toUtf8String(await intake.lastBody()), filtered);
  const replacement = await ledger.deliver(1, site);
  assert.notEqual(replacement.uri, first.uri);
  await refresh();
  await visibleImage(dialog, replacement.cid);
  assert.equal(await usedWords.innerText(), 'pine');
  await page.evaluate((address) => window.rehearsalWallet.select(address), addresses.bob);
  await dialog.locator('[data-act="mint"]').click();
  await until(() => calendar.hasTaken(1, addresses.bob), 'new mint after redelivery');
  assert.equal(await calendar.hasTaken(1, addresses.alice), true);
  await close();
  await page.evaluate((address) => window.rehearsalWallet.select(address), addresses.alice);
  check(
    'a reopened door hides its retained old URI, closes free minting, then shows the replacement edition and allows an eligible mint'
  );
  check(
    'a delivered-door skip preserves the displayed art and all three existing NFTs; its later reopened order uses only the selected word'
  );
  return replacement;
}

export async function rehearseRetryOrders(visit) {
  const { page, ledger, site, dialog, open, close, refresh, until, check } = visit;
  const { calendar, token, intake, addresses, alice, bob } = ledger;
  await ledger.elf(bob, 3, 'candle', '0.25');
  const souvenir = await ledger.elf(alice, 3, 'mist', '0.25');
  assert.match(toUtf8String(await intake.lastBody()), /mist/);
  await ledger.fail(3, 1, 'refused');
  await ledger.setPrice('0.65');
  await refresh();
  await open(3);
  await dialog.locator('[data-refusal-warning]').waitFor();
  assert.match(await dialog.locator('[data-failure-reason]').innerText(), /refused/i);
  await dialog.locator('[data-late-result-warning]').waitFor();
  await (await calendar.skipWord(3, 2)).wait();
  assert.equal(await calendar.skippedWords(3), 2n);
  await refresh();
  await dialog.locator('[data-skipped-words]').waitFor();
  assert.match(await dialog.locator('[data-skipped-words]').innerText(), /mist/);
  const retryWords = await dialog.locator('[data-retry-words]').innerText();
  assert.match(retryWords, /candle/);
  assert.doesNotMatch(retryWords, /mist/);
  assert.equal(await dialog.locator('[data-refusal-warning]').isVisible(), false);
  const metadata = JSON.parse(
    Buffer.from((await calendar.tokenURI(souvenir)).split(',')[1], 'base64').toString()
  );
  assert.equal(metadata.attributes.find((trait) => trait.trait_type === 'word')?.value, 'mist');
  const phrase = metadata.attributes.find((trait) => trait.trait_type === 'phrase')?.value;
  assert.match(phrase, /candle/);
  assert.match(phrase, /mist/);
  assert.equal(await calendar.ownerOf(souvenir), addresses.alice);
  assert.equal(await calendar.paidBy(3, addresses.alice), parseEther('0.25'));
  await confirmRetry(visit, 3, '0.65', 2);
  const body = toUtf8String(await intake.lastBody());
  assert.match(body, /candle/);
  assert.doesNotMatch(body, /\bmist\b/);
  assert.equal(await calendar.canRetry(3), false);
  await ledger.unanswered(3);
  const stillOnThird = await ledger.provider.getBlock('latest');
  assert.ok(BigInt(stillOnThird.timestamp) < (await calendar.doorInfo(3)).requestedAt + 172800n);
  await refresh();
  const winningRequest = await confirmRetry(visit, 3, '0.65', 3);
  const requestedAt = (await calendar.doorInfo(3)).requestedAt;
  const clockWindow = await calendar.RETRY_AFTER();
  assert.equal(clockWindow, 172800n);
  await ledger.at(requestedAt + 86400n);
  assert.equal(await calendar.canRetry(3), false);
  await refresh();
  await until(
    async () => !(await dialog.locator('[data-act="approve-retry"],[data-act="retry"]').count()),
    '24-hour timeout must remain unavailable'
  );
  await ledger.at(requestedAt + clockWindow - 1n);
  assert.equal(await calendar.canRetry(3), false);
  await ledger.at(requestedAt + clockWindow);
  assert.equal(await calendar.canRetry(3), true);
  await refresh();
  const newestRequest = await confirmRetry(visit, 3, '0.65', 4);
  assert.notEqual(winningRequest, newestRequest);
  const late = await ledger.deliver(3, site, {
    requestId: winningRequest,
    gatewayFailure: true,
    delayedApi: true,
    intakeResult: true
  });
  assert.equal((await calendar.doorInfo(3)).requestId, winningRequest);
  await refresh();
  const retryArtwork = dialog.getByRole('button', { name: 'Retry artwork', exact: true });
  await retryArtwork.waitFor({ timeout: 45000 });
  const record = await fetch(late.uri);
  assert.equal(record.status, 200);
  assert.deepEqual((await record.json()).files, []);
  const receiptUrl = site.apiUrl + '/api/intake/31337/' + late.transactionHash;
  const readableByNode = await fetch(receiptUrl, { headers: { Origin: site.url } });
  assert.equal(readableByNode.status, 200);
  assert.equal(readableByNode.headers.get('access-control-allow-origin'), null);
  const browserCanRead = await page.evaluate(async (url) => {
    try {
      return (await fetch(url)).ok;
    } catch {
      return false;
    }
  }, receiptUrl);
  assert.equal(browserCanRead, false, 'Chromium enforces the missing cross-origin response header');
  assert.ok(
    await dialog
      .locator('a')
      .evaluateAll(
        (anchors, uri) => anchors.some((link) => link.href === uri && link.textContent.trim()),
        late.uri
      )
  );
  const signatures = () =>
    page.evaluate(() => window.rehearsalWallet.requests.filter((m) => m === 'eth_sendTransaction').length);
  const signaturesBefore = await signatures();
  late.publishResult();
  await retryArtwork.click();
  const image = dialog.locator('.p-artwork img');
  await image.waitFor({ timeout: 45000 });
  await until(
    async () =>
      image.evaluate(async (el) => {
        try {
          await el.decode();
          return el.naturalWidth === 1254;
        } catch {
          return false;
        }
      }),
    'fallback image from winning older order'
  );
  assert.match(await image.getAttribute('src'), /\/api\/artifacts\/|^blob:/);
  assert.ok(site.requests.includes('/api/intake/31337/' + late.transactionHash));
  assert.ok(site.requests.includes('/api/jobs/' + late.jobId + '/result'));
  assert.equal(await signatures(), signaturesBefore);
  assert.equal(await dialog.locator('[data-act="mint"]').count(), 0);
  assert.equal(await token.allowance(addresses.alice, addresses.calendar), 0n);
  await close();
  check(
    'refused words warn before payment, skipped words stay on the original NFT and are omitted from later purchased orders'
  );
  check(
    'unanswered completed requests retry immediately, stalled requests retry exactly at 48 hours, and an earlier winner recovers media from its own Intake receipt'
  );
}

async function rehearseOutstandingSkip(visit) {
  const { ledger, page, open, close, dialog, refresh, check } = visit;
  const { calendar, intake, token, bob, alice, addresses } = ledger;
  await ledger.date(11);
  const firstToken = await ledger.elf(bob, 11, 'cocoa', '0.25');
  const nextToken = await ledger.elf(alice, 11, 'nutmeg', '0.25');
  const ordered = await calendar.doorInfo(11);
  assert.equal(ordered.status, 1n);
  assert.equal((await intake.requests(ordered.requestId)).completed, false);
  assert.equal(await calendar.canRetry(11), false);
  await refresh();
  await open(11);
  await dialog.getByRole('heading', { name: /swarm is making/i }).waitFor();
  const filtered = await skipFutureWord(visit, 11, ['cocoa', 'nutmeg'], 2, [firstToken, nextToken]);
  assert.equal((await intake.requests(ordered.requestId)).completed, false);
  assert.equal(await calendar.canRetry(11), false);
  assert.equal(await dialog.locator('[data-act="approve-retry"],[data-act="retry"]').count(), 0);

  await ledger.fail(11, 1, 'refused');
  await refresh();
  await dialog
    .locator('[data-failure-reason]')
    .filter({ hasText: /refused/i })
    .waitFor();
  assert.equal(
    await dialog.locator('[data-refusal-warning]').isVisible(),
    false,
    'the refused original selected both words; the next order selects only cocoa'
  );
  const guest = addresses.guest;
  assert.notEqual(guest, await calendar.owner());
  assert.equal(await calendar.paidBy(11, guest), 0n);
  assert.equal(await calendar.balanceOf(guest), 0n);
  const before = await token.balanceOf(guest);
  await page.evaluate((address) => window.rehearsalWallet.select(address), guest);
  await confirmRetry(visit, 11, '0.50', 2, guest);
  assert.equal(await token.balanceOf(guest), before - parseEther('0.50'));
  assert.equal(toUtf8String(await intake.lastBody()), filtered);
  assert.equal(await calendar.ownerOf(firstToken), addresses.bob);
  assert.equal(await calendar.ownerOf(nextToken), addresses.alice);

  await ledger.fail(11, 1, 'refused');
  await refresh();
  await dialog.locator('[data-refusal-warning]').waitFor();
  assert.match(await dialog.locator('[data-retry-words]').innerText(), /cocoa/);
  assert.doesNotMatch(await dialog.locator('[data-retry-words]').innerText(), /nutmeg/);
  assert.equal(await calendar.paidBy(11, guest), 0n);
  assert.equal(await calendar.balanceOf(guest), 0n);
  await close();
  await page.evaluate((address) => window.rehearsalWallet.select(address), addresses.alice);
  check(
    'an owner skip during an outstanding order preserves its submitted body and NFTs; a new wallet buys the filtered retry, and only the matching refusal warns'
  );
}

async function rehearseExternalArtwork({ledger, page, dialog, open, close, refresh, check}) {
  const uri = 'https://example.org/result.json', image = 'https://example.org/print.png';
  const document = JSON.stringify({files:[{path:'print.png', url:image, mediaType:'image/png'}]});
  const outbound = [];
  const destination = async route => {
    outbound.push({url:route.request().url(),navigation:route.request().isNavigationRequest()});
    await route.fulfill({contentType:'application/json',body:document});
  };
  const pattern = 'https://example.org/**';
  await page.context().route(pattern,destination);
  try {
    await ledger.date(12);
    await ledger.elf(ledger.bob,12,'ember','0.5');
    await ledger.deliver(12,{record:()=>({uri,hash:id(document)})});
    await refresh();
    await open(12);
    const record = dialog.getByRole('link',{name:'Open delivery record on example.org',exact:true});
    await record.waitFor();
    assert.equal(await record.getAttribute('href'),uri);
    assert.equal(await dialog.locator('.p-state-delivered').innerText(),'Delivered');
    assert.equal(await page.locator('#door-12 img').getAttribute('src'),null);
    assert.equal(await page.locator('#door-12 .door-words').innerText(),'Delivered');
    assert.equal(await dialog.locator('.p-artwork img,.p-artwork video,[data-act="enlarge"]').count(),0);
    assert.deepEqual(outbound,[]);

    const [visitorTab] = await Promise.all([page.context().waitForEvent('page'),record.click()]);
    await visitorTab.waitForURL(uri);
    assert.ok(outbound.some(request=>request.url===uri && request.navigation));
    assert.ok(await visitorTab.evaluate(()=>window.opener === null && !document.referrer));
    await visitorTab.close();
    outbound.length=0;
    await (await ledger.calendar.setDoorMedia(12,image,'')).wait();
    await page.reload();
    const replacement = dialog.getByRole('link',{name:'Open artwork on example.org',exact:true});
    await replacement.waitFor();
    assert.equal(await replacement.getAttribute('href'),image);
    assert.equal(await record.count(),0);
    assert.equal(await dialog.locator('.p-artwork img,.p-artwork video').count(),0);
    assert.equal(await page.locator('#door-12 img').getAttribute('src'),null);
    assert.deepEqual(outbound,[]);
    await close();
    check('the external result and owner artwork stay click-only in the real delivered door and house; an explicit visit opens a separate tab');
  } finally {
    await page.context().unroute(pattern,destination);
  }
}

export async function rehearseOwnerMedia(visit) {
  const { ledger, site, open, close, dialog, refresh, check, until, page } = visit;
  const { calendar, bob, alice, addresses } = ledger;
  const editions = new Map();
  async function publish(day, film = false) {
    const art = await site.ownerArtwork(day, film);
    await (await calendar.setDoorMedia(day, art.image, art.animation)).wait();
    editions.set(day, art);
    assert.equal((await calendar.doorInfo(day)).status, 3n);
    await refresh();
    await dialog.locator('[data-owner-media]').waitFor();
    if (film) {
      await page.waitForFunction((path) => {
        const video = document.querySelector('#door-popup .p-artwork video');
        return (
          video?.poster.includes(path + 'owner.webp') &&
          video.querySelector('source')?.src.includes(path + 'owner.mp4')
        );
      }, art.path);
    } else await visibleImage(dialog, art.path);
    return art;
  }
  await open(6);
  await publish(6, true);
  await close();
  await ledger.date(7);
  await ledger.elf(bob, 7, 'star', '0.30');
  await ledger.setPrice('0.75');
  await refresh();
  await open(7);
  await dialog.getByLabel('Your word').fill('ice');
  const amount = dialog.getByLabel('Your contribution', { exact: true });
  await amount.fill('0.20');
  await dialog.locator('[data-price-warning]').waitFor();
  assert.match(await dialog.locator('[data-price-warning]').innerText(), /0\.75/);
  const blocked = dialog.locator('form[data-next-action="price-blocked"] button[type="submit"]');
  assert.equal(await blocked.isDisabled(), true);
  assert.equal(await calendar.paidBy(7, addresses.alice), 0n);
  await amount.fill('0.10');
  assert.equal(await dialog.getByRole('button', { name: 'Approve 0.10 IMD', exact: true }).isEnabled(), true);
  await amount.fill('0.20');
  await ledger.setPrice('0.5');
  await refresh();
  await until(
    async () => !(await dialog.locator('[data-price-warning]').isVisible()),
    'price warning to clear at budget'
  );
  await ledger.elf(alice, 7, 'ice', '0.2');
  await ledger.invalidResult(7);
  await refresh();
  await dialog
    .locator('[data-failure-reason]')
    .filter({ hasText: /bad result uri/i })
    .waitFor();
  await publish(7);
  await close();
  await ledger.date(8);
  await ledger.elf(bob, 8, 'holly', '0.5');
  const ordered = await calendar.doorInfo(8);
  assert.equal(await calendar.canRetry(8), false);
  await ledger.at(ordered.requestedAt + (await calendar.RETRY_AFTER()));
  assert.equal(await calendar.canRetry(8), true);
  await refresh();
  await open(8);
  await dialog.locator('[data-act="approve-retry"],[data-act="retry"]').first().waitFor();
  const pinned = await publish(8);
  assert.equal(await calendar.canRetry(8), false);
  await ledger.deliver(8, site, { expectIgnored: true });
  await refresh();
  await visibleImage(dialog, pinned.path);
  await close();

  await rehearseOutstandingSkip(visit);
  await rehearseExternalArtwork(visit);
  await ledger.date(24);
  await ledger.elf(bob, 24, 'evergreen', '0.5');
  const otherRequest = (await calendar.doorInfo(6)).requestId;
  const finale = await ledger.deliver(24, site, {
    intakeResult: true,
    gatewayFailure: true,
    receiptRequestId: otherRequest
  });
  await refresh();
  await open(24);
  await dialog.getByRole('button', { name: 'Retry artwork', exact: true }).waitFor();
  assert.equal(await dialog.locator('.p-artwork video, .p-artwork img').count(), 0);
  assert.ok(site.requests.includes('/api/intake/31337/' + finale.transactionHash));
  assert.equal(
    site.requests.includes('/api/jobs/' + finale.jobId + '/result'),
    false,
    'a usable film from a different Intake request must never be displayed'
  );
  const job = await (await fetch(site.apiUrl + '/api/jobs/' + finale.jobId + '/result')).json();
  assert.deepEqual(
    job.files.map((file) => file.name),
    ['poster', 'video']
  );
  const fixed = await publish(24, true);
  await dialog.getByRole('button', { name: 'View full-size film', exact: true }).click();
  const full = dialog.locator('dialog:modal video');
  await visit.play(full);
  await until(
    () => full.evaluate((v) => v.videoWidth > 0 && v.currentTime > 0.1),
    'full-size owner finale to decode and play'
  );
  assert.ok(
    await full.evaluate(
      (video, part) =>
        video.currentSrc.includes(part + 'owner.mp4') && video.poster.includes(part + 'owner.webp'),
      fixed.path
    )
  );
  await page.keyboard.press('Escape');
  await close();
  check(
    'an unrelated API receipt never displays another job’s film; the onchain owner poster and film repair the finale and play full-size'
  );
  check(
    'owner media replaces a cached film, delivers a FAILED door and a retryable ORDERED door, and keeps precedence over a later callback'
  );
  check(
    'a price above the 0.50 IMD funding budget blocks the closing payment before signing and recovers when the price returns'
  );
  return editions;
}
