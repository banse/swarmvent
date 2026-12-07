import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalendar, quoteAmount } from '../web/calendar.mjs';

const start = Date.UTC(2026, 11, 1);
const dayMs = 86_400_000;
function memory() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test('UTC boundaries select the right day through the end of the Advent calendar', () => {
  let time = start - 1;
  const c = createCalendar({ now: () => time, storage: null });
  assert.equal(c.today(), 1);
  assert.equal(c.door(1).status, 'upcoming');
  time++;
  assert.equal(c.door(1).status, 'collecting');
  assert.equal(c.door(1).closesAt, start + dayMs);
  time += dayMs;
  assert.equal(c.today(), 2);
  assert.equal(c.door(1).status, 'closed');
  assert.equal(c.door(2).status, 'collecting');
  time = start + 24 * dayMs;
  assert.equal(c.today(), 24);
  assert.equal(c.door(24).status, 'closed');
  for (const day of [0, 25, 1.5, NaN]) assert.throws(() => c.door(day));
});

test('the eve and collecting scenarios match the approved design fixtures', () => {
  let time = 100;
  const eve = createCalendar({ scenario: 'eve', now: () => time, storage: null });
  assert.equal(eve.wallet, null);
  assert.equal(eve.door(1).opensAt - eve.nowMs(), 3 * 60 * 60 * 1000);
  time += 60_000;
  assert.equal(eve.door(1).opensAt - eve.nowMs(), 179 * 60_000);
  const active = createCalendar({ scenario: 'collecting', storage: null });
  assert.match(active.wallet, /^0x[a-f0-9]{40}$/);
  assert.equal(active.today(), 1);
  assert.equal(active.door(1).raised, 0.4);
  assert.equal(active.door(1).remaining, 0.1);
  assert.equal(active.door(1).artwork, null);
  assert.equal(active.door(1).usedWords, null);
});

test('the December 1 evening preview opens only the delivered door and its free mint', () => {
  let elapsed = 0;
  const calendar = createCalendar({ scenario: 'day1', now: () => elapsed, storage: null });
  assert.equal(calendar.scenario, 'day1');
  assert.equal(calendar.nowMs(), Date.UTC(2026, 11, 1, 18));
  assert.equal(calendar.today(), 1);
  const first = calendar.door(1);
  assert.equal(first.status, 'delivered');
  assert.deepEqual(first.usedWords, ['lantern', 'pine']);
  assert.equal(first.raisedExact, '0.5');
  assert.equal(first.remainingExact, '0');
  assert.equal(first.deliveredAt, Date.UTC(2026, 11, 1, 16));
  assert.equal(first.artwork.image, './assets/door-01-artwork.png');
  assert.equal(first.artwork.thumbnail, './assets/door-01-thumb.webp');
  assert.equal(first.artwork.video, null);
  assert.match(first.artwork.alt, /Pepe.*red Santa hat/);
  assert.match(first.artwork.alt, /candy-cane sword/);
  assert.match(first.artwork.alt, /star.*shield/);
  assert.match(first.artwork.alt, /black hole/);
  for (let day = 2; day <= 24; day++) {
    const next = calendar.door(day);
    assert.equal(next.status, 'upcoming');
    assert.equal(next.raisedExact, '0');
    assert.equal(next.artwork, null);
    assert.equal(next.deliveredAt, null);
    assert.equal(next.canMint, false);
  }
  assert.equal(first.canMint, true);
  assert.equal(calendar.mint(1).minted, true);
  assert.throws(() => calendar.mint(1));
  assert.throws(() => calendar.approve(1, 'snow', .1));
  elapsed += 6 * 60 * 60 * 1000;
  assert.equal(calendar.today(), 2);
  assert.equal(calendar.door(1).status, 'delivered');
  assert.equal(calendar.door(1).canMint, false);
});

test('Door 1 reveals its supplied artwork at delivery and retains it in the archive', () => {
  let elapsed = 0;
  const evening = createCalendar({ scenario: 'day1', now: () => elapsed, storage: null });
  elapsed = -2 * 60 * 60 * 1000 - 1;
  assert.equal(evening.door(1).status, 'funded');
  assert.equal(evening.door(1).artwork, null);
  assert.equal(evening.door(1).canMint, false);
  elapsed++;
  const delivered = evening.door(1);
  const archived = createCalendar({ scenario: 'archive', storage: null }).door(1);
  assert.equal(delivered.status, 'delivered');
  assert.deepEqual(archived.artwork, delivered.artwork);
  assert.deepEqual(archived.words, delivered.words);
  assert.equal(archived.deliveredAt, delivered.deliveredAt);
  assert.equal(archived.raisedExact, delivered.raisedExact);
  assert.equal(archived.canMint, false);
  const eve = createCalendar({ scenario: 'eve', storage: null });
  assert.equal(eve.door(1).artwork, null);
});

test('amounts clip to the remainder with exact decimal arithmetic', () => {
  assert.equal(quoteAmount('.5', '.1'), '0.1');
  assert.equal(quoteAmount('0.15', '0.35'), '0.15');
  assert.equal(quoteAmount('0.01', '0.01'), '0.01');
  assert.equal(quoteAmount('0.1', '0.000000000000000001'), '0.000000000000000001');
  for (const amount of ['0.500000000000000001', '0', '-0.1', '0.03', '1e-1', 'nan', '0.1234567890123456789']) {
    assert.throws(() => quoteAmount(amount, '.4'));
  }
});

test('words and approval are validated on every write', () => {
  const c = createCalendar({ scenario:'collecting', storage:null });
  for (const word of ['', 'pepe', 'PEPE', '雪', 'a b', 'sleigh!', 'a'.repeat(21), 'a\n']) {
    assert.throws(() => c.approve(1, word, '.1'));
  }
  assert.throws(() => c.contribute(1,'lantern',.1), /approv/i);
  c.approve(1,'lantern','.20');
  assert.equal(c.allowance(), .1);
  assert.equal(c.canPay(1, .1, 'lantern'), true);
  assert.equal(c.canPay(1, .1, 'candle'), false);
  assert.throws(() => c.contribute(1,'candle',.1), /approv/i);
  const result = c.contribute(1,'lantern',.1);
  assert.equal(result.status, 'funded');
  assert.deepEqual(result.usedWords, ['snow', 'starlight', 'lantern']);
  assert.equal(result.raised, .5);
  assert.equal(result.myWord, 'lantern');
  assert.equal(result.amountPaid, .1);
  assert.equal(c.allowance(), 0);
  assert.throws(() => c.contribute(1,'more',.1));
  assert.equal(c.holdings().filter(item => item.kind==='elfed').length, 1);
  c.disconnect();
  assert.equal(c.door(1).contributed, false);
  assert.deepEqual(c.holdings(), []);
  assert.equal(c.door(1).raised, .5);
});

test('one word per wallet per day, even before a door is funded', () => {
  let time = start;
  const c = createCalendar({ now:() => time, storage:null });
  assert.throws(() => c.approve(1,'winter',.2), /connect/i);
  c.connect();
  c.approve(1,'winter','0.199999999999999999');
  assert.throws(() => c.contribute(1,'winter',.2));
  c.contribute(1,'winter','0.199999999999999999');
  assert.equal(c.door(1).status, 'collecting');
  assert.equal(c.door(1).raisedExact, '0.199999999999999999');
  assert.equal(c.door(1).amountPaidExact, '0.199999999999999999');
  assert.equal(c.door(1).remainingExact, '0.300000000000000001');
  assert.throws(() => c.approve(1,'snow',.1), /word/i);
  time += dayMs;
  c.approve(2, 'snow', .1);
  assert.equal(c.canPay(2,.1,'snow'), true);
  time += dayMs;
  assert.equal(c.canPay(2,.1,'snow'), false);
  assert.throws(() => c.contribute(2,'snow',.1));
});

test('archive refunds preserve the paid souvenir; minting is once within the delivered day', () => {
  let time = 0;
  const c = createCalendar({scenario:'archive', now:()=>time, storage:null});
  assert.ok(c.door(1).artwork.sample);
  assert.match(c.door(1).artwork.alt, /snowy village/);
  assert.equal(c.door(1).canMint, false);
  assert.throws(()=>c.mint(1));
  assert.equal(c.door(6).artwork.video, './assets/sample-film.mp4');
  assert.match(c.door(24).artwork.alt, /brass knob/);
  assert.equal(c.door(2).canRefund, true);
  assert.equal(c.door(2).amountPaid, .15);
  assert.equal(c.reclaim(2).reclaimed, true);
  assert.throws(()=>c.reclaim(2));
  assert.ok(c.holdings().some(item=>item.day === 2 && item.kind === 'elfed' && item.reclaimed));
  assert.equal(c.door(24).canMint, true);
  assert.equal(c.mint(24).minted, true);
  assert.throws(()=>c.mint(24));
  assert.ok(c.holdings().some(item=>item.day === 24 && item.kind === 'minted'));
  time = 6 * 60 * 60 * 1000;
  assert.equal(c.door(24).canMint, false);
});

test('two views read the latest preview receipts and scenarios retain separate ledgers', () => {
  const storage = memory();
  const first = createCalendar({scenario:'collecting', storage});
  const second = createCalendar({scenario:'collecting', storage});
  first.approve(1,'lantern',.1);
  second.contribute(1,'lantern',.1);
  assert.equal(first.door(1).raised,.5);
  assert.equal(first.door(1).contributed,true);
  assert.throws(()=>first.contribute(1,'lantern',.1));
  const other = createCalendar({scenario:'eve',storage});
  assert.equal(other.door(1).raised,0);
  assert.equal(other.wallet,null);
});

test('corrupt or unavailable web storage still allows a local preview', () => {
  const storage = {getItem(){return 'broken JSON'},setItem(){throw Error('Storage is full')}};
  const c = createCalendar({scenario:'collecting',storage});
  c.approve(1,'lantern',.1);
  const d = c.contribute(1,'lantern',.1);
  assert.equal(d.raised,.5);
  assert.equal(d.contributed,true);
});
