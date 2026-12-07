import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverWallets} from '../web/wallets.mjs';

test('wallet discovery exposes each announced provider once without requesting an account', () => {
  const target = new EventTarget();
  const one = {request:() => assert.fail('Discovery requested a wallet method')};
  const two = {request:() => assert.fail('Discovery requested a wallet method')};
  const announce = (id,name,provider) => target.dispatchEvent(Object.assign(new Event('eip6963:announceProvider'),{detail:{info:{uuid:id,name},provider}}));
  let updates = 0;
  target.addEventListener('eip6963:requestProvider',() => announce('a','First wallet',one));
  const list = discoverWallets(target,() => updates++);
  announce('a','Duplicate',two);
  announce('b','Second wallet',two);
  announce('c','Unavailable',{});
  assert.deepEqual(list(),[{id:'a',name:'First wallet',provider:one},{id:'b',name:'Second wallet',provider:two}]);
  assert.equal(updates,2);
});

test('a browser with no announcements can expose its injected wallet after the page opens', () => {
  const target = new EventTarget();
  const list = discoverWallets(target,()=>{});
  assert.deepEqual(list(),[]);
  target.ethereum = {request:() => assert.fail('Discovery requested a wallet method')};
  assert.deepEqual(list(),[{id:'browser',name:'Browser wallet',provider:target.ethereum}]);
});
