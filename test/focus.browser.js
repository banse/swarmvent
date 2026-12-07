// Run with playwright-cli run-code --filename=test/focus.browser.js on the local preview.
async page => {
  const calendar = page.getByRole('heading', { name: 'Swarmvent Calendar', exact: true });
  const details = page.getByRole('heading', { name: 'Door 12', exact: true });
  const popup = page.locator('#door-popup:modal');
  const assertFocus = async locator => {
    const focused = await locator.evaluate(node => document.activeElement === node);
    if (!focused) throw Error('Expected focus on ' + await locator.evaluate(node => node.id || node.getAttribute('aria-label') || node.textContent.trim()));
  };

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('http://127.0.0.1:4173/?preview=eve');
  const leaf = page.locator('#door-12');
  await leaf.waitFor();
  if (await page.locator('.monitor:visible, #inline-panel:visible, #door-popup:modal').count()) throw Error('The desktop initially shows only the house');
  await page.locator('#door-1').focus();
  await page.keyboard.press('ArrowRight');
  await assertFocus(page.locator('#door-9'));
  await page.keyboard.press('ArrowUp');
  await assertFocus(page.locator('#door-13'));
  await leaf.focus();
  await page.keyboard.press('Enter');
  await details.waitFor();
  await popup.waitFor({ timeout: 2000 });
  if (!await page.locator('.facade-image').isVisible()) throw Error('The house should be visible behind the popup');
  if (!await popup.evaluate(node => node.matches(':modal') && node.contains(document.activeElement))) throw Error('Door details should take modal focus');
  const close = popup.getByRole('button', { name: 'Close door details' });
  const guide = popup.getByRole('link', { name: 'How contributions work' });
  await guide.focus();
  await page.keyboard.press('Tab');
  await assertFocus(close);
  await page.keyboard.press('Shift+Tab');
  await assertFocus(guide);
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  await calendar.waitFor();
  await assertFocus(leaf);

  await leaf.click();
  await popup.waitFor();
  await popup.getByRole('button', { name: 'Close door details' }).click();
  await popup.waitFor({ state: 'hidden' });
  await calendar.waitFor();
  await assertFocus(leaf);

  const listButton = page.getByRole('button', {name:'Door list', exact:true});
  await listButton.click();
  await popup.getByRole('heading', {name:'Door list', exact:true}).waitFor();
  const dateName = /^(?:Door\s+)?12\b/i;
  const pickerDate = popup.getByRole('button', {name:dateName}).or(popup.getByRole('link', {name:dateName}));
  await pickerDate.click();
  await details.waitFor();
  await page.keyboard.press('Escape');
  await popup.waitFor({state:'hidden'});
  await assertFocus(listButton);

  await page.goto('http://127.0.0.1:4173/?preview=eve#list');
  const entry = page.locator('.p-door-list a[href="#door/12"]');
  await entry.click();
  await popup.waitFor();
  if (!await page.locator('.p-door-list').isVisible()) throw Error('The door list should stay behind its popup');
  await page.goBack();
  await popup.waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: 'Door list', exact: true }).waitFor();
  await assertFocus(entry);
  await page.goForward();
  await popup.waitFor();
  await page.mouse.click(5, 5);
  await popup.waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: 'Door list', exact: true }).waitFor();
  await assertFocus(entry);

  await page.goto('http://127.0.0.1:4173/?preview=collecting#door/1');
  const collecting = page.getByRole('dialog', { name: 'Door 01', exact: true });
  await collecting.waitFor();
  await collecting.getByLabel('Your word').fill('holly');
  await page.setViewportSize({ width: 390, height: 844 });
  await collecting.waitFor({ state: 'hidden' });
  const word = page.getByLabel('Your word');
  if (!await calendar.isVisible() || !await page.locator('.facade-image').isVisible()) throw Error('Phone detail must stay with its house');
  if (!await word.isVisible() || await word.inputValue() !== 'holly') throw Error('Phone detail lost the draft');
  await page.setViewportSize({ width: 1280, height: 900 });
  await collecting.waitFor();
  if (await collecting.getByLabel('Your word').inputValue() !== 'holly') throw Error('Desktop popup lost the draft');
  await page.keyboard.press('Escape');
  await collecting.waitFor({ state: 'hidden' });
  await calendar.waitFor();
  await assertFocus(page.locator('#door-1'));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:4173/?preview=eve');
  await leaf.click();
  await details.waitFor();
  if (await popup.count() || !await calendar.isVisible()) throw Error('Phone details should be inline beneath the house');
  const first = page.locator('#door-1');
  await first.click();
  await page.getByRole('heading', {name:'Door 01', exact:true}).waitFor();
  if (!await page.locator('.facade-image').isVisible()) throw Error('Selecting another phone door must preserve the house');

  const isolated = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const archive = await isolated.newPage();
    await archive.goto('http://127.0.0.1:4173/?preview=archive#door/24');
    const door = archive.getByRole('dialog', { name: 'Door 24', exact: true });
    await door.getByRole('button', { name: /Enlarge|View full-size (artwork|film)/i }).click();
    const sibling = await isolated.newPage();
    await sibling.goto('http://127.0.0.1:4173/?preview=archive#door/2');
    const receipt = archive.waitForEvent('console', {predicate: message => message.text() === 'door 2 refund received'});
    await archive.evaluate(() => window.addEventListener('storage', event => {
      if (event.key?.endsWith(':refund-2')) console.info('door 2 refund received');
    }));
    await sibling.getByRole('button', {name:/Reclaim 0\.15 IMD/}).click();
    await receipt;
    if (!await door.locator('.p-art-dialog:modal video').isVisible()) throw Error('Another door’s activity must keep the current film open');
    await sibling.close();
    await archive.keyboard.press('Escape');
    await door.locator('.p-art-dialog').waitFor({ state: 'hidden' });
    await door.getByRole('button', { name: 'Mint free · preview' }).click();
    await assertFocus(door.locator('[data-feedback]'));
  } finally {
    await isolated.close();
  }
}
