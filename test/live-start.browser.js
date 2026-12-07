// Run with playwright-cli run-code --filename=test/live-start.browser.js against npm start.
async page => {
  const context = await page.context().browser().newContext();
  const base = 'http://127.0.0.1:4173';
  const rpc = 'https://ethereum-rpc.publicnode.com';
  let reads = 0, configReads = 0;
  try {
    await context.addInitScript(() => {
      window.walletRequests = [];
      window.ethereum = {request: ({method}) => { window.walletRequests.push(method); throw Error('Unexpected wallet access'); }};
    });
    await context.route(base + '/deployment.json', async route => {
      configReads++;
      const original = await route.fetch();
      const config = await original.json();
      await route.fulfill({json:{...config,contractAddress:'0x'+'ab'.repeat(20),deploymentBlock:1,rpcUrls:[rpc]}});
    });
    await context.route(rpc + '/**', async route => {
      const {id,method} = route.request().postDataJSON();
      const values = {eth_chainId:'0x1',eth_getBlockByNumber:{number:'0x56',timestamp:'0x6b0b8270',hash:'0x'+'12'.repeat(32)},eth_getCode:'0x'};
      if (!Object.hasOwn(values,method)) throw Error('Unexpected RPC request ' + method);
      reads++;
      await route.fulfill({json:{id,jsonrpc:'2.0',result:values[method]},headers:{'access-control-allow-origin':'*'}});
    });
    const browserPage = await context.newPage();
    await browserPage.goto(base + '/#calendar');
    await browserPage.getByRole('alert').filter({hasText:'bytecode is missing'}).waitFor();
    if (await browserPage.locator('#doors button').count() || await browserPage.locator('#site-mode').textContent() !== 'Ethereum mainnet') throw Error('An invalid configured contract must show its live startup error.');
    if (!reads || configReads !== 1 || await browserPage.evaluate(() => window.walletRequests.length)) throw Error('Live startup should use only the public read adapter.');
    const previousReads = reads;
    await browserPage.goto(base + '/?preview=day1#calendar');
    await browserPage.locator('#door-1.has-art').waitFor();
    if (await browserPage.locator('#doors button').count() !== 24 || await browserPage.locator('#site-mode').textContent() !== 'Local preview') throw Error('The dated review must remain available after activation.');
    if (reads !== previousReads || configReads !== 1 || await browserPage.evaluate(() => window.walletRequests.length)) throw Error('Opening a dated preview accessed the configured contract or wallet.');
    return {liveFailure:'shown with retry',preview:'24 doors, no RPC or wallet access'};
  } finally {
    await context.close();
  }
}
