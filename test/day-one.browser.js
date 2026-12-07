// Run with playwright-cli run-code --filename=test/day-one.browser.js on the local site.
async page => {
  const base = 'http://127.0.0.1:4173/';
  const check = (condition, message) => { if (!condition) throw Error(message); };
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await page.setViewportSize({width, height});
    await page.goto(base + '?preview=eve#how');
    const previewLink = page.getByRole('link', {name: 'December 1 · Door 1 artwork delivered'});
    await previewLink.waitFor({timeout: 2500});
    await previewLink.click();
    const door = page.getByRole('button', {name: /^Door 1,.*Artwork delivered/});
    await door.waitFor();
    const geometry = () => page.locator('#doors button[data-day]').evaluateAll(doors => doors.map(el => {
      const r = el.getBoundingClientRect();
      return [el.dataset.day, r.left + scrollX, r.top + scrollY, r.width, r.height];
    }));
    const before = await geometry();
    check(before.length === 24 && before.every(([, , , w, h]) => Math.abs(w - h) < 0.3 && Math.abs(w - before[0][3]) < 0.3),
      'All 24 calendar doors need equal square footprints');
    check(await page.getByRole('button', {name: /Artwork delivered/i}).count() === 1, 'Only the first door should be delivered');
    check(await page.locator('.open-count').first().textContent() === '1 of 24 doors funded', 'The funding count is wrong');
    const framed = door.locator('img.door-art');
    await framed.evaluate(image => image.decode());
    check(/\/door-01-(artwork\.png|thumb\.webp)$/u.test(await framed.getAttribute('src')),
      'The bay should frame the supplied illustration');
    const bay = await door.boundingBox();
    const art = await framed.boundingBox();
    check(art && Math.abs(art.width - art.height) < 1 && art.x >= bay.x - 0.5 && art.y >= bay.y - 0.5 &&
      art.x + art.width <= bay.x + bay.width + 0.5 && art.y + art.height <= bay.y + bay.height + 0.5,
      'The entire square artwork must fit inside its own bay');
    const readerImage = page.locator('img[src$="/door-01-artwork.png"]:visible');
    if (width > 720) {
      check(!await readerImage.count() && !await page.locator('#door-popup:modal, .monitor:visible').count(),
        'The full desktop reader should appear only on request');
    } else {
      await readerImage.waitFor();
      const scene = await page.locator('.facade-image').boundingBox();
      const image = await readerImage.boundingBox();
      check(image.y >= scene.y + scene.height - 1, 'The phone artwork should be beneath the house on first load');
      await page.locator('#door-2').click();
      await page.getByRole('heading', {name:'Door 02', exact:true}).waitFor();
      check(await page.locator('.facade-image').isVisible() && !await readerImage.count(),
        'The inline detail should follow the selected future date');
    }
    await door.click();
    const detail = width > 720 ? page.locator('#door-popup:modal') : page.locator('main');
    if (width > 720) {
      const panel = await detail.boundingBox();
      check(Math.abs(panel.x + panel.width / 2 - width / 2) <= 9 &&
        Math.abs(panel.y + panel.height / 2 - height / 2) <= 2, 'The desktop detail must open in the center');
    }
    const full = detail.locator('img[src$="/door-01-artwork.png"]:visible');
    await full.evaluate(image => image.decode());
    const source = await full.getAttribute('src');
    check(source === './assets/door-01-artwork.png', 'The detail should use the original PNG');
    check(await full.evaluate(image => image.naturalWidth === 1254 && image.naturalHeight === 1254), 'The original illustration should be square and full resolution');
    const after = await geometry();
    check(before.length === after.length && before.every((a,i) => a[0] === after[i][0] &&
      a.slice(1).every((value,j) => Math.abs(value - after[i][j+1]) < 1)),
      'Selecting a door must keep every house bay in the same position');
    await detail.getByRole('button', {name:/Enlarge|View full-size (artwork|film)/i}).click();
    const enlarged = detail.locator('.p-art-dialog[open] img');
    await enlarged.evaluate(image => image.decode());
    check(await enlarged.getAttribute('src') === source, 'The lightbox should show the same original');
    await page.keyboard.press('Escape');
    await enlarged.waitFor({state: 'hidden'});
    check(await full.isVisible(), 'Closing the nested artwork should return to the selected door');
  }
  await page.goto(base + '?preview=day1#calendar');
  await page.locator('#inline-panel img[src$="/door-01-artwork.png"]').waitFor();
  await page.setViewportSize({width:1280, height:900});
  await page.locator('#inline-panel').waitFor({state:'hidden'});
  check(!await page.locator('#door-popup:modal').count(), 'The default phone detail should not open an unsolicited desktop popup on resize');
}
