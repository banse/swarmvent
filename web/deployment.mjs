const previewNames = new Set(['eve', 'collecting', 'day1', 'archive', 'today']);
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const mainnet = {
  multicallAddress: '0xca11bde05977b3631167028862be2a173976ca11',
  imdAddress: '0xd34a99bc0f67ae1bbd63c660e6d0b0dd03e263b7',
  intakeAddress: '0xa43e6f75ee006411f79ac1c84120606c2330de82',
};

export function explicitPreview(search) {
  const value = new URLSearchParams(search).get('preview');
  return previewNames.has(value) ? value : null;
}

export function validateDeployment(config, siteOrigin) {
  const local = config?.chainId === 31337;
  if (!local && config?.chainId !== 1) throw Error('Choose the Ethereum mainnet or local rehearsal chain.');
  if (local && !loopback.has(new URL(siteOrigin).hostname)) throw Error('A rehearsal requires a loopback site.');
  for (const key of [...Object.keys(mainnet), 'contractAddress']) {
    if (key === 'contractAddress' && config[key] === null) continue;
    if (!/^0x[\da-f]{40}$/i.test(config[key]) || /^0x0{40}$/i.test(config[key])) throw Error('Invalid deployment address for ' + key + '.');
    if (!local && key in mainnet && config[key].toLowerCase() !== mainnet[key]) throw Error('Unexpected Ethereum mainnet address for ' + key + '.');
  }
  if (config.contractAddress && (!Number.isSafeInteger(config.deploymentBlock) || config.deploymentBlock < 0)) throw Error('Set the verified deployment block.');
  if (!Array.isArray(config.rpcUrls) || !config.rpcUrls.length) throw Error('Configure at least one public RPC endpoint.');
  if (config.logRpcUrls != null && (!Array.isArray(config.logRpcUrls) || !config.logRpcUrls.length)) throw Error('Configure at least one event history RPC endpoint.');
  for (const raw of [...config.rpcUrls, ...(config.logRpcUrls || []), config.gateway, config.apiBase]) {
    const url = new URL(raw);
    const secure = url.protocol === 'https:';
    const allowed = local ? loopback.has(url.hostname) && (secure || url.protocol === 'http:') : secure && !loopback.has(url.hostname);
    if (!allowed || url.username || url.password || url.hash) throw Error('Check the public RPC and media endpoints in deployment.json.');
  }
  return config;
}
