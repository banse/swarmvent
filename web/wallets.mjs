// EIP-6963 announcements are read-only. Account access starts with the Connect button.
export function discoverWallets(target, onChange) {
  const wallets = new Map();
  const announced = event => {
    const {info,provider} = event.detail || {};
    if (typeof provider?.request !== 'function' || typeof info?.uuid !== 'string' || wallets.has(info.uuid)) return;
    wallets.set(info.uuid, {id:info.uuid, name:String(info.name || 'Browser wallet').slice(0,80), provider});
    onChange();
  };
  target.addEventListener('eip6963:announceProvider',announced);
  target.dispatchEvent(new Event('eip6963:requestProvider'));
  return () => {
    const choices = [...wallets.values()];
    if (!choices.length && typeof target.ethereum?.request === 'function') {
      choices.push({id:'browser',name:'Browser wallet',provider:target.ethereum});
    }
    return choices;
  };
}
