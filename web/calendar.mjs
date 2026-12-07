// This local preview follows the dates and payment rules of the 2026 Advent calendar.
const START = Date.UTC(2026, 11, 1);
const DAY = 86_400_000;
const WEI = 10n ** 18n;
const TARGET = WEI / 2n;
const MINIMUM = WEI / 10n;
const DEMO_WALLET = '0x7100000000000000000000000000000000004e2a';
const DAY_ONE = {
  1: {
    raised: TARGET, words: ['lantern', 'pine'], deliveredAt: Date.UTC(2026, 11, 1, 16),
    artwork: {
      image: './assets/door-01-artwork.png',
      thumbnail: './assets/door-01-thumb.webp',
      alt: 'Pepe wears a red Santa hat and carries a candy-cane sword and a star shield. A glowing black hole hangs above a well in a snowy village.',
      video: null, sample: true, supplied: true,
    },
  },
};
const SAMPLE_FILM = {
  image: './assets/sample-film-poster.webp',
  alt: 'A terrier waits beside a lantern as Pepe reaches for the brass knob of a red door decorated for Advent.',
  video: './assets/sample-film.mp4', sample: true,
};
const FIXTURES = {
  eve: { start: Date.UTC(2026, 10, 30, 21), connected: false, doors: {} },
  collecting: {
    start: Date.UTC(2026, 11, 1, 12), connected: true,
    doors: { 1: { raised: 4n * MINIMUM, words: ['snow', 'starlight'] } },
  },
  day1: { start: Date.UTC(2026, 11, 1, 18), connected: true, doors: DAY_ONE },
  archive: {
    start: Date.UTC(2026, 11, 24, 18), connected: true,
    doors: {
      ...DAY_ONE,
      2: { raised: WEI / 5n, words: ['frost'], payment: { amount: '0.15', word: 'holly' } },
      6: { raised: TARGET, words: ['boots', 'silver'], deliveredAt: Date.UTC(2026, 11, 6, 14), artwork: SAMPLE_FILM },
      23: { raised: TARGET, words: ['candle', 'star'] },
      24: { raised: TARGET, words: ['garland', 'bells'], deliveredAt: Date.UTC(2026, 11, 24, 15), artwork: SAMPLE_FILM },
    },
  },
};

function units(value) {
  let text = typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '';
  if (typeof value === 'number' && /^[\d.]+e-\d+$/.test(text)) {
    const [digits, exponent] = text.split('e-');
    text = '0.' + '0'.repeat(Number(exponent) - 1) + digits.replace('.', '');
  }
  const match = /^(\d{1,3})?(?:\.(\d{1,18}))?$/.exec(text);
  if (!match || !text) throw Error('Enter an IMD amount with up to 18 decimal places.');
  return BigInt(match[1] || 0) * WEI + BigInt((match[2] || '').padEnd(18, '0'));
}

function decimal(wei) {
  const fraction = String(wei % WEI).padStart(18, '0').replace(/0+$/, '');
  return String(wei / WEI) + (fraction ? '.' + fraction : '');
}

export function quoteAmount(amount, remaining) {
  const offered = units(amount);
  const missing = units(remaining);
  if (!offered || offered > TARGET || !missing || missing > TARGET) {
    throw Error('Choose an amount above zero and up to 0.50 IMD.');
  }
  const due = offered < missing ? offered : missing;
  if (due < MINIMUM && due !== missing) throw Error('Add at least 0.10 IMD or the exact remainder.');
  return decimal(due);
}

function validWord(word) {
  return typeof word === 'string' && word.length >= 1 && word.length <= 20 && !/[^a-z]/.test(word);
}

function localRecords(scenario, storage) {
  const memory = new Map();
  try {
    if (storage === undefined) storage = globalThis.window?.localStorage;
  } catch { storage = null; }
  const prefix = 'swarmvent:preview:v1:' + scenario + ':';
  return {
    get(key, fallback) {
      if (storage) {
        try { memory.set(key, storage.getItem(prefix + key)); }
        catch { storage = null; }
      }
      const raw = memory.get(key);
      if (raw == null) return fallback;
      try { return JSON.parse(raw); }
      catch { return fallback; }
    },
    set(key, value) {
      const raw = JSON.stringify(value);
      memory.set(key, raw);
      if (storage) {
        try { storage.setItem(prefix + key, raw); }
        catch { storage = null; }
      }
    },
  };
}

export function createCalendar({ scenario = 'today', now = Date.now, storage } = {}) {
  if (!Object.hasOwn(FIXTURES, scenario)) scenario = 'today';
  const fixture = FIXTURES[scenario];
  const records = localRecords(scenario, storage);
  const seeds = fixture?.doors ?? {};
  const started = now();
  // Returning to an explicit review scene starts its clock at least as late as its last receipt.
  const lastAction = records.get('actionTime', 0);
  const anchor = Math.max(fixture?.start ?? started, Number.isFinite(lastAction) ? lastAction : 0);
  const nowMs = () => scenario === 'today' ? now() : anchor + (now() - started);
  const connected = () => records.get('connected', fixture?.connected ?? false) === true;

  function receipt(day, seed) {
    const payment = records.get('payment-' + day, seed.payment);
    if (!payment || !validWord(payment.word) || payment.word === 'pepe') return seed.payment;
    try {
      const paid = units(payment.amount);
      if (paid > 0n && paid <= TARGET - (seed.raised || 0n)) return payment;
    } catch { /* An unreadable preview receipt falls back to the scenario fixture. */ }
    return seed.payment;
  }

  function door(day) {
    if (!Number.isInteger(day) || day < 1 || day > 24) throw RangeError('Choose a door from 1 to 24.');
    const seed = seeds[day] || {};
    const payment = receipt(day, seed);
    const personal = connected() ? payment : null;
    const value = units(payment?.amount || 0) + (seed.raised || 0n);
    const raisedExact = decimal(value);
    const remainingExact = decimal(TARGET - value);
    const opensAt = START + (day - 1) * DAY;
    const closesAt = opensAt + DAY;
    const at = nowMs();
    const deliveredAt = seed.deliveredAt && seed.deliveredAt <= at ? seed.deliveredAt : null;
    let status = 'collecting';
    if (at < opensAt) status = 'upcoming';
    else if (deliveredAt) status = 'delivered';
    else if (value === TARGET) status = 'funded';
    else if (at >= closesAt) status = value ? 'refundable' : 'closed';
    const isVideo = day === 6 || day === 24;
    const minted = connected() && records.get('mint-' + day, false) === true;
    const reclaimed = !!personal && records.get('refund-' + day, false) === true;
    const words = [...(seed.words || []), ...(payment ? [payment.word] : [])];
    return {
      day, status, opensAt, closesAt, deliveredAt, isVideo,
      raised: Number(raisedExact), raisedExact, remaining: Number(remainingExact), remainingExact,
      contributed: !!personal, amountPaid: Number(personal?.amount || 0),
      amountPaidExact: personal?.amount || '0', myWord: personal?.word || '',
      words,
      usedWords: status === 'funded' || status === 'delivered' ? words : null,
      minted, reclaimed, canRefund: !!personal && status === 'refundable' && !reclaimed,
      canMint: connected() && status === 'delivered' && at < closesAt && !minted,
      artwork: status === 'delivered' ? { ...seed.artwork } : null,
    };
  }

  function quote(day, word, amount) {
    if (!connected()) throw Error('Connect the preview wallet first.');
    const d = door(day);
    if (d.contributed) throw Error('You already added a word to this door.');
    if (d.status !== 'collecting') throw Error('This door is no longer collecting, or its day has not started.');
    if (!validWord(word)) throw Error('Use one word of 1–20 lowercase letters.');
    if (word === 'pepe') throw Error('The prompt already includes pepe. Choose another word.');
    return quoteAmount(amount, d.remainingExact);
  }

  function canPay(day, amount, word) {
    const approval = records.get('approval', null);
    if (!approval || approval.day !== day) return false;
    try {
      const due = quote(day, word ?? approval.word, amount);
      return due === approval.amount && (word === undefined || approval.word === word);
    } catch { return false; }
  }

  function saveAction(key, value) {
    records.set(key, value);
    if (scenario !== 'today') records.set('actionTime', nowMs());
  }

  return {
    scenario, nowMs, door, canPay,
    get wallet() { return connected() ? DEMO_WALLET : null; },
    today() { return Math.min(24, Math.max(1, 1 + Math.floor((nowMs() - START) / DAY))); },
    connect() { records.set('connected', true); return DEMO_WALLET; },
    disconnect() { records.set('connected', false); },
    approve(day, word, amount) {
      const due = quote(day, word, amount);
      saveAction('approval', { day, word, amount: due });
      return door(day);
    },
    allowance() {
      const a = records.get('approval', null);
      return a && canPay(a.day, a.amount, a.word) ? Number(a.amount) : 0;
    },
    contribute(day, word, amount) {
      const due = quote(day, word, amount);
      if (!canPay(day, due, word)) throw Error('Approve this word and its exact amount before confirming payment.');
      saveAction('payment-' + day, {word, amount: due});
      records.set('approval', null);
      return door(day);
    },
    mint(day) {
      if (!connected()) throw Error('Connect the preview wallet first.');
      if (!door(day).canMint) throw Error('This wallet cannot mint this door now.');
      saveAction('mint-' + day, true);
      return door(day);
    },
    reclaim(day) {
      if (!connected()) throw Error('Connect the preview wallet first.');
      if (!door(day).canRefund) throw Error('There is no payment available to reclaim for this door.');
      saveAction('refund-' + day, true);
      return door(day);
    },
    holdings() {
      if (!connected()) return [];
      const items = [];
      for (let day = 1; day <= 24; day++) {
        const d = door(day);
        if (d.contributed) items.push({day, kind: 'elfed', word: d.myWord, amount: d.amountPaid, reclaimed: d.reclaimed});
        if (d.minted) items.push({day, kind: 'minted', word: '', amount: 0, reclaimed: false});
      }
      return items;
    },
  };
}
