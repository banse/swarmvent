// Measure browser access from the site's origin without requesting a wallet or placing an order.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {chromium} from 'playwright-core';

const api = 'https://api.imd.fun';
const samples = {
  snapshot: api + '/intake-results/16f55699-008c-4125-8d9f-c5500328ae25',
  order: api + '/intake/1/0x20a4ca4ad41bdcafcae7a740d75d7d298c215459bf85213ef400bb695d26501c',
  imageJob: api + '/jobs/c10499b5-b489-4efe-b2cc-584b3fee1c16/result',
  image: api + '/artifacts/b94aac60dc41cdbd3059ac7410a3d2bef94f751b7d0fe6041a0c2160a0beab41',
};
let server, browser;
try {
  let site = process.argv[2];
  if (!site) {
    server = createServer((_,response) => response.writeHead(200,{'Content-Type':'text/html'}).end('<title>Swarmvent media check</title>'));
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    site = 'http://127.0.0.1:' + server.address().port;
  }
  browser = await chromium.launch({headless:true});
  const page = await browser.newPage();
  const errors = new Set();
  const allowedOrigins = {};
  page.on('response',async response => {
    const sample = Object.keys(samples).find(name=>samples[name] === response.url());
    if (sample) allowedOrigins[sample] = await response.headerValue('access-control-allow-origin');
  });
  page.on('console',message => {
    if (/CORS policy|Access-Control-Allow-Origin|Content Security Policy/i.test(message.text()) && message.text().includes(api)) errors.add(message.text());
  });
  await page.goto(site,{waitUntil:'domcontentloaded'});
  const results = await page.evaluate(async samples => {
    const output = {};
    for (const [name,url] of Object.entries(samples)) {
      try {
        if (name === 'image') {
          const image = new Image();
          image.src = url;
          await Promise.race([image.decode(),new Promise((_,reject) => setTimeout(()=>reject(Error('Timed out loading image')),12000))]);
          output[name] = {width:image.naturalWidth,height:image.naturalHeight};
        } else {
          const response = await fetch(url,{credentials:'omit',headers:{Accept:'application/json'},signal:AbortSignal.timeout(12000)});
          if (!response.ok) throw Error('HTTP ' + response.status);
          const data = await response.json();
          output[name] = {status:response.status,type:response.type,entries:data.entries?.length,files:data.files?.length};
        }
      } catch (error) { output[name] = {error:error.message}; }
    }
    return output;
  },samples);
  console.log(JSON.stringify({origin:new URL(page.url()).origin,browser:browser.version(),results,allowedOrigins,diagnostics:[...errors]},null,2));
  if (Object.values(results).some(result => result.error) || !results.image?.width || !results.image?.height) process.exitCode = 1;
} finally {
  try { await browser?.close(); }
  finally { if (server) await new Promise(resolve=>server.close(resolve)); }
}
