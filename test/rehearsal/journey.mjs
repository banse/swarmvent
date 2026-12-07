import assert from 'node:assert/strict';
import { parseEther } from 'ethers';
import { setTimeout as delay } from 'node:timers/promises';
import { rehearseReopen, rehearseRetryOrders, rehearseOwnerMedia } from './revisions.mjs';

const missingHash = '0x' + '9d'.repeat(32);

async function until(check, title, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(120);
  }
  throw new Error('Timed out waiting for ' + title);
}

async function clickNativeMediaButton(page, film, buttonName) {
  // Chromium exposes its native media controls through the accessibility tree.
  await film.scrollIntoViewIfNeeded();
  await film.hover();
  const session = await page.context().newCDPSession(page);
  try {
    const { nodes } = await session.send('Accessibility.getFullAXTree');
    const button = nodes.find((node) => node.role?.value === 'button' && node.name?.value === buttonName);
    assert.ok(button, 'Missing native media control ' + buttonName);
    const { model } = await session.send('DOM.getBoxModel', { backendNodeId: button.backendDOMNodeId });
    const [left, top, , , right, bottom] = model.content;
    await page.mouse.click((left + right) / 2, (top + bottom) / 2);
  } finally {
    await session.detach();
  }
}

export async function rehearseCalendar(page, ledger, site) {
  const { alice, bob, calendar, token, intake, addresses } = ledger;
  const dialog = page.locator('#door-popup:modal');
  const heading = (day) =>
    dialog.getByRole('heading', { name: 'Door ' + String(day).padStart(2, '0'), exact: true });
  const status = (day) => page.locator('#door-' + day);
  const open = async (day) => {
    if (await dialog.count()) await close();
    await status(day).click();
    await heading(day).waitFor();
  };
  const close = async () => {
    await dialog.locator('[data-act="close-door"]').click();
    await dialog.waitFor({ state: 'hidden' });
  };
  const check = (message) => console.log('PASS ' + message);
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const visit = {
    page,
    ledger,
    site,
    dialog,
    open,
    close,
    refresh,
    until,
    check,
    play: (film) => clickNativeMediaButton(page, film, 'play')
  };
  const expectRaised = async (day, amount) =>
    until(
      async () => (await calendar.doorInfo(day)).raised === parseEther(amount),
      'contract funding for Door ' + day
    );
  const checkAmount = async (wallet, amount) =>
    until(
      async () => (await token.allowance(wallet, addresses.calendar)) === parseEther(amount),
      'exact ' + amount + ' IMD allowance'
    );

  await page.goto(site.url + '/#calendar');
  await status(1).waitFor();
  assert.equal(await page.locator('#doors button').count(), 24);
  assert.equal(
    await page.evaluate(() => window.rehearsalWallet.requests.includes('eth_requestAccounts')),
    false
  );
  await open(1);
  await dialog.getByText('Upcoming', { exact: true }).waitFor();
  await close();
  assert.ok(site.requests.includes('/offline-rpc'));
  check('24 pre-Advent doors browsed without requesting a wallet, with the first RPC unavailable');

  await page.locator('.how-nav').click();
  const ownerRule = await page
    .locator('#main-content p')
    .filter({ hasText: /skip paid words/i })
    .innerText();
  assert.match(ownerRule, /once a door has been ordered/i);
  assert.match(ownerRule, /being made/i);
  assert.match(ownerRule, /after a failure/i);
  assert.match(ownerRule, /after delivery/i);
  assert.match(ownerRule, /every NFT keeps all the paid words/i);
  await page.locator('.calendar-nav').click();
  check(
    'the public About view explains that paid words can be skipped for later orders while being made, after failure or after delivery'
  );

  await ledger.date(1);
  await page.reload();
  await status(1).waitFor();
  await open(1);
  await dialog.getByLabel('Your word').fill('lantern');
  const connectFromDoor = dialog.getByRole('button', { name: /connect.*wallet/i });
  const connect = page.getByRole('button', { name: 'Connect wallet', exact: true });
  await connectFromDoor.click();
  await page.evaluate(() => window.rehearsalWallet.delayConnection());
  await connect.click();
  await until(
    () => page.evaluate(() => window.rehearsalWallet.requests.includes('eth_requestAccounts')),
    'the pending wallet connection'
  );
  await page.getByRole('button', { name: 'Return to previous page', exact: true }).click();
  await heading(1).waitFor();
  assert.equal(await connectFromDoor.isDisabled(), true);
  await page.evaluate(() => window.rehearsalWallet.declineConnection());
  await until(
    () => connectFromDoor.isEnabled(),
    'contribution controls to unlock after declining a connection away from the wallet page',
    5000
  );
  assert.equal(await dialog.getByLabel('Your word').inputValue(), 'lantern');
  check('a declined wallet request releases the current door form after navigating away');
  await connectFromDoor.click();
  await connect.click();
  // Wallet consent and the network switch are distinct user gestures.
  await page
    .getByRole('button', { name: /switch.*(network|chain|ethereum|anvil|31337)/i })
    .first()
    .click();
  await heading(1).waitFor();
  assert.equal(await dialog.getByLabel('Your word').inputValue(), 'lantern');
  await until(
    () => page.evaluate(() => window.ethereum.chainId === '0x7a69'),
    'wallet confirmation of the rehearsal network'
  );
  assert.ok(
    await page.evaluate(() => window.rehearsalWallet.requests.includes('wallet_switchEthereumChain'))
  );
  const approve = dialog.getByRole('button', { name: /approve.*0\.10.*IMD/i });
  await page.evaluate(() => window.rehearsalWallet.rejectNext());
  await approve.click();
  await dialog
    .getByText(/reject|declin|cancel/i)
    .first()
    .waitFor();
  assert.equal(await dialog.getByLabel('Your word').inputValue(), 'lantern');
  await checkAmount(addresses.alice, '0');
  await approve.click();
  await checkAmount(addresses.alice, '0.1');
  const ordinaryGas = await calendar.connect(alice).elf.estimateGas(1, 'lantern', parseEther('0.1'));
  await page.evaluate(() => window.rehearsalWallet.holdNextTransaction());
  await dialog.getByRole('button', { name: /add word.*0\.10.*IMD/i }).click();
  await until(
    () => page.evaluate(() => Boolean(window.rehearsalWallet.heldTransaction)),
    'the already reviewed partial contribution'
  );
  const quoted = await page.evaluate(() => window.rehearsalWallet.heldTransaction);
  assert.ok(
    BigInt(quoted.gas || 0) > ordinaryGas,
    'an ordinary payment must reserve gas for a possible order'
  );
  await ledger.elf(bob, 1, 'pine', '0.4');
  await page.evaluate(() => window.rehearsalWallet.confirmHeldTransaction());
  await expectRaised(1, '0.5');
  await dialog.getByRole('heading', { name: /swarm is making/i }).waitFor();
  assert.equal(await calendar.paidBy(1, addresses.alice), parseEther('0.1'));
  assert.equal((await calendar.doorInfo(1)).orders, 1n);
  const [placed] = await calendar.queryFilter(calendar.filters.DoorOrdered(1), ledger.deploymentBlock);
  const orderedReceipt = await ledger.provider.getTransactionReceipt(placed.transactionHash);
  assert.equal(orderedReceipt.from, addresses.alice);
  assert.ok(orderedReceipt.gasUsed > ordinaryGas && orderedReceipt.gasUsed <= BigInt(quoted.gas));
  await checkAmount(addresses.alice, '0');
  check(
    'a reviewed partial payment becomes the order after another wallet funds first (' +
      ordinaryGas +
      ' gas estimated for the ordinary path, ' +
      orderedReceipt.gasUsed +
      ' used to order)'
  );

  const dayOne = await ledger.deliver(1, site);
  await dialog.getByRole('button', { name: /view full-size artwork/i }).waitFor({ timeout: 50000 });
  const image = dialog.locator('.p-artwork img');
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
    'gateway image decoding'
  );
  assert.ok((await image.getAttribute('src')).includes('/ipfs/' + dayOne.cid + '/'));
  await dialog.getByRole('button', { name: /view full-size artwork/i }).click();
  await dialog.locator('dialog:modal img').waitFor();
  await page.keyboard.press('Escape');
  await ledger.provider.send('evm_setAutomine', [false]);
  try {
    await dialog.locator('[data-act="mint"]').click();
    const waiting = dialog.getByText(/waiting for confirmation/i).first();
    await waiting.waitFor();
    assert.equal(await calendar.hasTaken(1, addresses.alice), false);
    await page.reload();
    await waiting.waitFor();
    assert.equal(
      await page.evaluate(() => window.rehearsalWallet.requests.includes('eth_requestAccounts')),
      false
    );
    await ledger.provider.send('evm_mine', []);
  } finally {
    await ledger.provider.send('evm_setAutomine', [true]);
  }
  await until(() => calendar.hasTaken(1, addresses.alice), 'free NFT mint');
  await dialog
    .getByText(/door 01[^.]*confirmed|confirmed[^.]*door 01/i)
    .first()
    .waitFor({ timeout: 25000 });
  assert.equal(
    await page.evaluate(() => window.rehearsalWallet.requests.includes('eth_sendTransaction')),
    false,
    'reload must resume the existing receipt without resubmission'
  );
  assert.equal(await calendar.ownerOf(3), addresses.alice);
  await close();
  assert.equal(await page.locator('#doors .has-art').count(), 1);
  await page.locator('#wallet-nav').click();
  await connect.click();
  await status(1).waitFor();
  await open(1);
  await dialog.getByText('This wallet has minted this door.', { exact: true }).waitFor();
  assert.equal(await dialog.locator('[data-act="mint"]').count(), 0);
  await close();
  check(
    'the canonical Intake callback updates the open popup, and the signed free mint survives a reload and confirms once'
  );
  const replacement = await rehearseReopen(visit, dayOne);

  await ledger.date(2);
  const dayTwoToken = await ledger.elf(alice, 2, 'holly', '0.15');
  await (await calendar.connect(alice).transferFrom(addresses.alice, addresses.bob, dayTwoToken)).wait();
  await ledger.date(3);
  await until(
    async () => (await status(2).getAttribute('data-status')) === 'refundable',
    'underfunded door at the UTC boundary'
  );
  await page.locator('.primary-nav a[href="#my-doors"]').click();
  await page.getByRole('heading', { name: 'My doors', exact: true }).waitFor();
  const list = page.locator('#main-content');
  assert.ok((await list.innerText()).includes('lantern'));
  assert.ok(
    (await list.innerText()).match(/refund|reclaim/i),
    'My doors exposes the transferred contributor’s outstanding claim'
  );
  const claim = list.locator('a[href="#door/2"]').first();
  await claim.click();
  const balanceBefore = await token.balanceOf(addresses.alice);
  await dialog.locator('[data-act="reclaim"]').click();
  await until(() => calendar.hasReclaimed(2, addresses.alice), 'confirmed refund');
  assert.equal(await token.balanceOf(addresses.alice), balanceBefore + parseEther('0.15'));
  assert.equal(await calendar.ownerOf(dayTwoToken), addresses.bob);
  await close();
  await page.evaluate((addr) => window.rehearsalWallet.select(addr), addresses.bob);
  await until(
    async () => (await list.innerText()).includes('holly'),
    'transferred word in recipient holdings'
  );
  await page.evaluate((addr) => window.rehearsalWallet.select(addr), addresses.alice);
  await page.locator('.primary-nav a[href="#calendar"]').click();
  await status(2).waitFor();
  assert.match(await status(2).getAttribute('aria-label'), /return|reclaim|refund|closed/i);
  check(
    'transferred NFTs follow their holder while the original payer reclaims the exact underfunded amount'
  );

  await rehearseRetryOrders(visit);

  await ledger.date(6);
  await ledger.setPrice('0.5');
  await ledger.elf(bob, 6, 'silver', '0.5');
  await ledger.deliver(6, site);
  await open(6);
  const film = dialog.locator('.p-artwork video');
  await film.waitFor({ timeout: 50000 });
  assert.ok(await film.evaluate((v) => v.paused && v.muted && v.controls && Boolean(v.poster)));
  await clickNativeMediaButton(page, film, 'play');
  await until(async () => film.evaluate((v) => v.currentTime > 0.1 && v.videoWidth > 0), 'film playback');
  assert.equal(
    await film.evaluate((v) => v.muted),
    false,
    'Play should enable sound on the first user gesture'
  );
  await clickNativeMediaButton(page, film, 'mute');
  await until(() => film.evaluate((v) => v.muted), 'manual mute');
  await clickNativeMediaButton(page, film, 'pause');
  await until(() => film.evaluate((v) => v.paused), 'manual pause');
  await clickNativeMediaButton(page, film, 'play');
  await until(() => film.evaluate((v) => !v.paused), 'film to resume');
  assert.equal(await film.evaluate((v) => v.muted), true, 'resume must preserve the viewer’s mute choice');
  assert.equal((await calendar.doorInfo(6)).status, 3n);
  assert.equal((await intake.requests((await calendar.doorInfo(6)).requestId)).completed, true);
  await close();
  check('the film starts quietly, plays with sound on the first native click, and respects a later mute');

  const editions = await rehearseOwnerMedia(visit);

  await ledger.date(25);
  await page.reload();
  await page.getByText('Advent archive', { exact: true }).first().waitFor();
  const thumbs = page.locator('#doors .has-art img.door-art');
  await until(async () => (await thumbs.count()) === 6, 'six delivered previews in the archive');
  assert.ok(
    await thumbs.evaluateAll(async (images) => {
      await Promise.all(images.map((image) => image.decode()));
      return images.every((image) => image.naturalWidth > 0);
    })
  );
  for (const [day, art] of editions) {
    assert.ok(
      (await status(day).locator('img.door-art').getAttribute('src')).includes(art.path),
      'the archived frame uses the owner media for Door ' + day
    );
  }
  assert.ok((await status(1).locator('img.door-art').getAttribute('src')).includes(replacement.cid));
  assert.match(await status(3).locator('img.door-art').getAttribute('src'), /\/api\/artifacts\/|^blob:/);
  await page.locator('#calendar-list').click();
  assert.equal(await dialog.locator('.p-door-list a').count(), 24);
  await dialog.locator('#list-door-3').click();
  await heading(3).waitFor();
  await dialog.getByText(/the mint window has closed/i).waitFor();
  assert.match(await dialog.innerText(), /candle/);
  assert.equal(
    await page.evaluate(() => window.rehearsalWallet.requests.includes('eth_requestAccounts')),
    false
  );
  check(
    'a public archive visitor can browse all dates, decoded gallery previews and past editions after the mint cutoff'
  );

  await close();
  await open(11);
  await dialog.locator('[data-refusal-warning]').waitFor();
  assert.match(await dialog.locator('[data-skipped-words]').innerText(), /nutmeg/);
  assert.doesNotMatch(await dialog.locator('[data-retry-words]').innerText(), /nutmeg/);
  await close();
  await open(1);
  assert.equal(
    await dialog.locator('.p-facts div').filter({ hasText: 'Paid words' }).locator('dd').innerText(),
    'pine, lantern'
  );
  assert.match(await dialog.locator('[data-retry-words]').innerText(), /pine/);
  assert.doesNotMatch(await dialog.locator('[data-retry-words]').innerText(), /lantern/);
  await close();
  assert.equal(await ledger.provider.getTransactionReceipt(missingHash), null);
  await rehearseMissingTransaction(page, addresses.calendar, addresses.alice);
  check(
    'the matching wallet can review and clear a missing receipt without losing its place when another wallet appears'
  );
}

export async function rehearseMissingTransaction(page, calendarAddress, account) {
  const pendingKey = 'swarmvent:transaction:31337:' + calendarAddress;
  await page.evaluate(({ key, record }) => localStorage.setItem(key, JSON.stringify(record)), {
    key: pendingKey,
    record: { stage: 'confirming', action: 'mint', day: 1, account, hash: missingHash }
  });
  await page.reload();
  await page.locator('#wallet-nav').click();
  await page
    .getByText(/waiting for confirmation/i)
    .first()
    .waitFor();
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  await page.locator('[data-act="disconnect"]:enabled').waitFor();
  const review = page.getByText('Review missing transaction', { exact: true });
  await review.click();
  await page.getByText(missingHash, { exact: true }).waitFor();
  await page.evaluate(async () => {
    let provider = window.ethereum;
    const remember = (event) => {
      provider = event.detail.provider;
    };
    window.addEventListener('eip6963:announceProvider', remember);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    window.removeEventListener('eip6963:announceProvider', remember);
    window.dispatchEvent(
      new CustomEvent('eip6963:announceProvider', {
        detail: { info: { uuid: crypto.randomUUID(), name: 'Additional local wallet' }, provider }
      })
    );
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(
    await page.getByText(missingHash, { exact: true }).isVisible(),
    true,
    'the same hash must stay visible when another wallet announcement refreshes the open review'
  );
  await page.getByRole('button', { name: /stop tracking this hash/i }).click();
  await page.getByText(/tracking cleared for this hash/i).waitFor();
  assert.equal(await review.count(), 0);
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), pendingKey), null);
  assert.equal(
    await page.evaluate(() => window.rehearsalWallet.requests.includes('eth_sendTransaction')),
    false
  );
}
