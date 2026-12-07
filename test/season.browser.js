// Run with playwright-cli run-code --filename=test/season.browser.js on the local preview.
async page => {
  const context = await page.context().browser().newContext({viewport:{width:1280, height:900}});
  try {
    const calendar = await context.newPage();
    const door = day => calendar.locator('#door-' + day);
    const popup = calendar.locator('#door-popup:modal');
    const check = (condition, message) => { if (!condition) throw Error(message); };
    async function visit(scenario) {
      await calendar.goto('http://127.0.0.1:4173/?preview=' + scenario + '#calendar');
      await door(24).waitFor();
    }
    const activeDays = selector => calendar.locator('#doors ' + selector).evaluateAll(doors =>
      doors.map(button => Number(button.dataset.day)).sort((a, b) => a - b).join(','));
    const closedShare = button => button.evaluate(el => {
      const style = getComputedStyle(el).getPropertyValue('--closed-share').trim();
      return style === '' ? NaN : Number(style);
    });
    const holdings = () => calendar.locator('.primary-nav a[href="#my-doors"]').click();
    async function close() {
      await calendar.keyboard.press('Escape');
      await popup.waitFor({state:'hidden'});
    }

    await calendar.goto('http://127.0.0.1:4173/?preview=eve#how');
    await calendar.getByRole('link', {name:'December 1 · add a word'}).click();
    await popup.waitFor();
    check(new URL(calendar.url()).searchParams.get('preview') === 'collecting',
      'The dated contribution link must switch to its December 1 scenario');
    await popup.getByLabel('Your word').waitFor();

    await visit('eve');
    check(await activeDays('.is-ajar') === '', 'All 24 wooden doors should be closed on the eve');
    check(await closedShare(door(1)) === 1, 'The first leaf should cover the whole frame on the eve');
    await visit('collecting');
    check(await activeDays('.is-ajar') === '1' && await activeDays('.has-art') === '', 'Collecting should show one partial door and no art');
    check(Math.abs(await closedShare(door(1)) - 0.2) < 0.001, 'A door funded to 0.40 of 0.50 should leave one fifth covered');
    await calendar.locator('#wallet-nav').click();
    await calendar.getByRole('button', {name:'Disconnect preview wallet'}).click();
    await calendar.getByRole('button', {name:'Return to previous page'}).click();
    await door(1).click();
    await popup.getByLabel('Your word').fill('fir');
    await popup.getByRole('button', {name:'Connect preview wallet'}).click();
    await calendar.getByRole('button', {name:'Use preview wallet'}).click();
    check(await popup.getByLabel('Your word').inputValue() === 'fir', 'Returning from the preview wallet must preserve the contribution draft');
    await popup.getByRole('button', {name:/Approve 0\.10 IMD/i}).click();
    await popup.getByRole('button', {name:/Add word.*0\.10 IMD/i}).click();
    await popup.getByText(/Your word was “fir”/).waitFor();
    await close();
    check(await closedShare(door(1)) === 0 && await activeDays('.has-art') === '', 'Funding opens the leaf while the artwork is still being made');
    await holdings();
    const paid = calendar.locator('#holding-elfed-1');
    check((await paid.textContent()).includes('fir'), 'The submitted word should appear in My doors');
    await paid.click();
    await popup.getByText(/Your word was “fir”/).waitFor();
    await close();
    check(await paid.evaluate(el => el === document.activeElement), 'Returning from the funded detail should focus the souvenir link');

    await visit('archive');
    check(await activeDays('.is-ajar') === '1,6,23,24', 'The archive must show three deliveries and the funded door');
    check(await activeDays('.has-art') === '1,6,24', 'The awaiting and refundable doors should not show artwork');
    check((await calendar.locator('.open-count').first().textContent()) === '4 of 24 doors funded', 'The archive funding count is wrong');
    for (const day of [6, 24]) {
      const poster = door(day).locator('img.door-art');
      await poster.evaluate(image => image.decode());
      check((await poster.getAttribute('src')).endsWith('/sample-film-poster.webp'), 'Door ' + day + ' needs its film poster');
      await door(day).click();
      const film = popup.locator('.p-artwork video');
      check(await film.isVisible(), 'The archive film should have a visible player');
      check(await film.evaluate(video => video.controls && [video.currentSrc,video.src,...Array.from(video.querySelectorAll('source'),source=>source.src)]
        .some(src => src.endsWith('/sample-film.mp4'))), 'The video player should use the delivered film');
      await film.evaluate(async video => { video.muted = true; await video.play(); });
      await calendar.waitForFunction(() => document.querySelector('#door-popup .p-artwork video')?.currentTime > 0.1, null, {timeout:5000});
      check(await film.evaluate(video => { video.pause(); return video.videoWidth > 0 && video.videoHeight > 0; }),
        'The archive film should decode and advance');
      if (day === 24) {
        await popup.getByRole('button', {name:/Mint free/}).click();
        await popup.getByText('Preview souvenir minted.').waitFor();
      }
      await close();
    }
    await door(2).click();
    await popup.getByRole('button', {name:/Reclaim 0\.15 IMD/}).click();
    await popup.getByText(/Your preview refund is complete/).waitFor();
    await close();
    await holdings();
    check((await calendar.locator('#holding-elfed-2').textContent()).includes('reclaimed'), 'A refund should retain the original souvenir');
    check((await calendar.locator('#holding-minted-24').textContent()).includes('Free mint'), 'The free mint should appear on its correct date');
  } finally {
    await context.close();
  }
}
