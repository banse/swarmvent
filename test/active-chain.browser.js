// Open the activated site or the local mock, then run this file with playwright-cli run-code.
async page => {
  const base = new URL('./', page.url());
  const config = await (await page.request.get(new URL('deployment.json', base).href)).json();
  if (!config.contractAddress) throw Error('Open an activated calendar to run the browser check.');
  const endpoints = new Set(config.rpcUrls.map(url => new URL(url).href));
  const methods = new Set(), faults = [];
  function observe(request) {
    if (!endpoints.has(request.url()) || request.method() !== 'POST') return;
    for (const message of [request.postDataJSON()].flat()) methods.add(message.method);
  }
  const onError = error => faults.push(error.message);
  page.on('request', observe);
  page.on('pageerror', onError);
  try {
    const network = config.chainId === 1 ? 'Ethereum mainnet' : 'Local Ethereum rehearsal';
    await page.setViewportSize({width: 1360, height: 900});
    await page.goto('about:blank');
    await page.goto(base.href + '#calendar');
    await page.locator('#door-24').waitFor({timeout: 60000});
    const days = await page.locator('#doors button[data-day]').evaluateAll(buttons =>
      buttons.map(button => Number(button.dataset.day)).sort((a, b) => a - b));
    if (days.length !== 24 || days.some((day, i) => day !== i + 1)) throw Error('Expected one door for each Advent date.');
    if (await page.locator('#site-mode').textContent() !== network) throw Error('The calendar did not enter the configured chain mode.');
    await page.locator('#door-1').click();
    const popup = page.locator('#door-popup:modal');
    await popup.getByRole('heading', {name: 'Door 01', exact: true}).waitFor();
    await popup.getByRole('button', {name: 'Close door details'}).click();
    await page.locator('#site-mode').click();
    const address = await page.locator('.p-address').innerText();
    if (address.toLowerCase() !== config.contractAddress.toLowerCase()) throw Error('The site displays a different contract address.');
    await page.locator('.calendar-nav').click();
    await page.setViewportSize({width: 390, height: 844});
    await page.locator('#door-6').click();
    await page.locator('#inline-panel').getByRole('heading', {name: 'Door 06', exact: true}).waitFor();
    if (await page.locator('#door-popup:modal').count()) throw Error('The phone opened the desktop dialog.');
    if (!methods.has('eth_getCode') || !methods.has('eth_call')) throw Error('Expected live bytecode and contract reads.');
    if ([...methods].some(method => /sign|sendTransaction|sendRawTransaction/i.test(method))) throw Error('Browsing requested a wallet write.');
    if (faults.length) throw Error(faults.join('\n'));
    return {network, address, doors: days.length, desktop: 'Door 01 popup', phone: 'Door 06 inline', rpcMethods: [...methods].sort()};
  } finally {
    page.off('request', observe);
    page.off('pageerror', onError);
  }
}
