// Run in a browser on the served Swarmvent site.
async page => {
  return page.evaluate(async () => {
    const {renderPanel} = await import('./panels.mjs');
    const {mountFacade, updateFacade} = await import('./facade.mjs');
    const host = document.createElement('section');
    document.body.append(host);
    const opens = Date.UTC(2026,11,1), closes = opens + 86400000;
    const model = {scenario:'live',chainId:31337,wallet:'0x'+'12'.repeat(20),walletChainId:31337,
      deployedAt:opens + 2*3600000, nowMs:()=>opens+6*3600000,canPay:()=>false};
    const data = {day:1,status:'collecting',words:['fir','mist'],opensAt:opens,closesAt:closes,
      raised:0.2,raisedExact:'0.2',remaining:0.3,remainingExact:'0.3',canMint:false};
    let dispose;
    const show = (fields, view='door') => {
      dispose?.();
      model.door = () => ({...data,...fields});
      dispose = renderPanel({root:host,route:{view,day:1},model,doors:[{day:1,row:4,column:1}],scenario:'live',
        deployment:{chainId:31337,contractAddress:'0x'+'21'.repeat(20)},artwork:{status:()=> 'error'},isCurrent:()=>true});
    };
    const check = (expected, message) => { if (!expected) throw Error(message); };
    try {
      show({fillPriceBlocked:true,orderPriceExact:'0.7'});
      const form = host.querySelector('form');
      const amount = form.elements.amount, submit = form.querySelector('button[type="submit"]');
      check(host.querySelector('[data-price-warning]')?.textContent.includes('0.70 IMD'),'Show the price before approval');
      check(/another contribution/i.test(host.querySelector('[data-price-warning]').textContent),'A partial payment may become the final one before confirmation');
      check(!submit.disabled,'A partial payment is still available');
      amount.value='0.3'; amount.dispatchEvent(new Event('input',{bubbles:true}));
      check(submit.disabled && form.dataset.nextAction==='price-blocked','Filling an over-budget door must be blocked');
      amount.value='0.2'; amount.dispatchEvent(new Event('input',{bubbles:true}));
      check(!submit.disabled,'A changed partial amount must unlock the form');
      check(host.textContent.includes('02:00 UTC'),'Show the actual opening time for a shortened UTC day');

      show({status:'failed',failureStatus:1,failureReason:'content <declined>',canRetry:true,unchangedRefusal:true,
        retryPriceExact:'0.7',retryWords:['fir','mist'],skippedSlots:[]});
      check(host.querySelector('[data-failure-reason]')?.textContent.includes('content <declined>') && !host.querySelector('declined'),'Show the reported failure as text');
      check(host.querySelector('[data-refusal-warning]') && host.querySelector('[data-late-result-warning]'),'Explain both risks before approval');
      check(host.querySelector('[data-act="approve-retry"]')?.dataset.price === '0.7','Retry uses the exact price even above budget');
      const exactQuote = '9007199254740993.000000000000000001';
      show({status:'failed',canRetry:true,retryPriceExact:exactQuote});
      check(host.querySelector('[data-act="approve-retry"]')?.textContent.includes(exactQuote),'The displayed retry price matches every digit of the contract quote');

      const skip = {skippedSlots:[2],retryWords:['fir'],canRetry:false};
      const previewSelection = () => {
        check(host.querySelector('[data-skipped-words]')?.textContent.includes('“mist” (slot 2)'),'Identify the excluded contribution');
        const words = host.querySelector('[data-retry-words]')?.textContent;
        check(words?.includes('fir') && !words.includes('mist'),'Show the words a later order would use before any retry is available');
        check(!host.querySelector('[data-act="approve-retry"], [data-act="retry"]'),'A word selection does not enable a paid retry');
      };
      show({...skip,status:'funded'});
      previewSelection();
      const art = {image:'./assets/door-01-thumb.webp',alt:'Advent illustration'};
      show({...skip,status:'delivered',deliveredAt:opens+4*3600000,artwork:art});
      previewSelection();
      check(host.querySelector('.p-artwork img')?.getAttribute('src')===art.image && host.querySelector('.p-facts')?.textContent.includes('fir, mist'),'A delivered door shows its art and all paid words alongside later exclusions');

      show({status:'failed',failureStatus:2,failureReason:'reopened',reopened:true,canRetry:true,
        retryPriceExact:'0.5',retryWords:['fir'],skippedSlots:[2]});
      check(host.querySelector('[data-reopened]') && !host.querySelector('[data-act="mint"]'),'A reopened door keeps minting closed');
      check(host.querySelector('.p-state')?.textContent==='Reopened','Name a reopened door in the status readout');
      check(host.querySelector('[data-skipped-words]')?.textContent.includes('mist'),'Show omitted words');
      check(host.querySelector('[data-retry-words]')?.textContent.includes('fir') && !host.querySelector('[data-refusal-warning]'),'Show the effective order');

      show({status:'delivered',deliveredAt:opens+4*3600000,resultUri:'/intake-results/sample'});
      check(host.querySelector('a[href="https://api.imd.fun/intake-results/sample"]') && host.querySelector('[data-act="retry-art"]'),'Offer the confirmed delivery record and a free media reload');
      check(!host.querySelector('[data-act="retry"], [data-act="approve-retry"]'),'A missing file must not offer a paid retry');
      show({status:'delivered',deliveredAt:opens+4*3600000,ownerMedia:{image:'ipfs://sample/art.png',animation:''},
        artwork:{image:'./assets/door-01-thumb.webp',alt:'Advent illustration'}});
      check(host.querySelector('[data-owner-media]') && host.querySelector('.p-artwork img'),'Identify the owner’s media');
      model.deployedAt = closes+3600000;
      show({status:'closed',raised:0,raisedExact:'0'});
      check(/before the calendar (went live|launched)/i.test(host.textContent),'A date that elapsed before launch must explain why it was closed');
      show({},'how');
      check(/48 hours/.test(host.textContent) && /two steps/.test(host.textContent) && /skip/i.test(host.textContent),'The About view must explain the new retry and owner rules');
      check(/once a door has been ordered/i.test(host.textContent) && /after delivery/i.test(host.textContent),'About includes future skips from the first order through delivery');
      const facade = document.createElement('section');
      facade.innerHTML = '<div id="doors"></div>';
      const entry = {day:1,row:4,column:1,leafBox:[2,2,12,12]};
      mountFacade(facade.firstChild,{shutters:[entry],width:100,height:100},()=>{});
      const doorButton = facade.querySelector('button');
      for (const [status,reason,label] of [['failed','reopened','Reopened'],['delivered','','Delivered']]) {
        model.door = () => ({...data,status,failureReason:reason});
        updateFacade(facade,[entry],model,1,true);
        check(doorButton.querySelector('.door-words').textContent===label,'Show '+label+' in a frame without artwork');
        check(doorButton.getAttribute('aria-label').toLowerCase().includes(label.toLowerCase()),'Announce '+label+' on the house');
      }
      return 'Checked prices, retries, owner actions, media recovery and late deployment';
    } finally { dispose?.(); host.remove(); }
  });
}
