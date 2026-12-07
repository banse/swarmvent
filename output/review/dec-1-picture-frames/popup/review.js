const scene = document.querySelector('.house-doors');
const doors = [...scene.querySelectorAll('[data-day]')];
const dialog = document.querySelector('#door-detail');
const heading = document.querySelector('#detail-heading');
const locationLine = document.querySelector('#detail-location');
const record = document.querySelector('#selected-record');
const dateList = document.querySelector('#date-list');
const rest = document.querySelector('#rail-rest');
const print = document.querySelector('#print');
const fullArt = document.querySelector('#full-art');
const backToArt = document.querySelector('#back-to-art');
const words = document.querySelector('#words');
const date = document.querySelector('#detail-date');
const time = document.querySelector('#record-time');
const status = document.querySelector('#record-status');
const amount = document.querySelector('#record-amount');
const today = scene.querySelector('[data-day="1"]');
const desktop = matchMedia(document.getElementById('desktop-layout').media);
let returnTo = today;
let selected = today;
// Before any choice, a phone shows today's record and desktop shows the house.
let detailIntent = 'initial';

function syncPresentation() {
  const visible = detailIntent === 'open' || (detailIntent === 'initial' && !desktop.matches);
  if (dialog.open && (!visible || dialog.matches(':modal') !== desktop.matches)) {
    dialog.close();
  }
  rest.hidden = desktop.matches || visible;
  if (visible && !dialog.open) {
    if (desktop.matches) dialog.showModal();
    else dialog.open = true;
  }
}

function reveal(trigger) {
  if (!dialog.contains(trigger)) returnTo = trigger;
  detailIntent = 'open';
  syncPresentation();
  record.scrollTop = 0;
  dateList.scrollTop = 0;
  heading.focus({preventScroll: true});
}

function selectDoor(button, trigger = button) {
  const day = button.dataset.day;
  const label = day.padStart(2, '0');
  const delivered = day === '1';
  const row = Number(button.dataset.row);
  const column = Number(button.dataset.column);
  const floor = ['Top row', 'Second row', 'Third row', 'Ground floor'][row];
  selected = button;
  for (const door of doors) {
    door.setAttribute('aria-pressed', String(door === button));
    door.tabIndex = door === button ? 0 : -1;
  }
  heading.textContent = 'Door ' + label;
  locationLine.textContent = delivered ? 'Beside the mailbox' : floor + ' · No. ' + (column + 1);
  record.dataset.kind = delivered ? 'delivered' : 'upcoming';
  dateList.hidden = true;
  record.hidden = false;
  print.hidden = !delivered;
  fullArt.hidden = !delivered;
  words.hidden = !delivered;
  backToArt.hidden = delivered;
  date.dateTime = '2026-12-' + label;
  date.textContent = label + ' Dec 2026';
  time.dateTime = date.dateTime + (delivered ? 'T16:00:00Z' : 'T00:00:00Z');
  time.textContent = delivered ? '16:00 UTC' : '00:00 UTC';
  status.textContent = delivered ? 'Delivered' : 'Opens ' + label + ' Dec';
  amount.textContent = delivered ? '0.50 / 0.50 IMD' : '0.00 / 0.50 IMD';
  reveal(trigger);
}

for (const door of doors) {
  door.addEventListener('click', () => selectDoor(door));
}
scene.addEventListener('keydown', (event) => {
  const offsets = {ArrowLeft: -1, ArrowRight: 1, ArrowUp: -6, ArrowDown: 6};
  const index = doors.indexOf(event.target);
  if (index < 0) return;
  let next;
  if (Object.hasOwn(offsets, event.key)) next = index + offsets[event.key];
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = doors.length - 1;
  else return;
  event.preventDefault();
  if (!doors[next]) return;
  for (const door of doors) door.tabIndex = -1;
  doors[next].tabIndex = 0;
  doors[next].focus({preventScroll: true});
});

for (const door of [...doors].sort((a, b) => Number(a.dataset.day) - Number(b.dataset.day))) {
  const choice = document.createElement('button');
  choice.type = 'button';
  choice.textContent = door.dataset.day.padStart(2, '0');
  choice.setAttribute('aria-label', door.getAttribute('aria-label'));
  choice.addEventListener('click', () => selectDoor(door, choice));
  dateList.append(choice);
}
for (const button of document.querySelectorAll('[data-list]')) {
  button.addEventListener('click', () => {
    heading.textContent = 'Door list';
    locationLine.textContent = '01–24 Dec 2026 · 1 of 24 open';
    record.hidden = true;
    dateList.hidden = false;
    reveal(button);
  });
}

function dismiss() {
  if (!dialog.open) return;
  detailIntent = 'closed';
  syncPresentation();
  let target = returnTo;
  if (!target.getClientRects().length) {
    target = target.matches('[data-list]')
      ? [...document.querySelectorAll('[data-list]')].find(button => button.getClientRects().length)
      : selected;
  }
  (target || selected).focus({preventScroll: true});
}
dialog.querySelector('.close-detail').addEventListener('click', dismiss);
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  dismiss();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && dialog.open && !desktop.matches) {
    event.preventDefault();
    dismiss();
  }
});
dialog.addEventListener('keydown', event => {
  if (event.key !== 'Tab' || !dialog.matches(':modal') || event.altKey || event.ctrlKey || event.metaKey) return;
  const controls = [...dialog.querySelectorAll('button:enabled, a[href]')].filter(el => el.getClientRects().length);
  const first = controls[0], last = controls.at(-1);
  if (event.shiftKey && (event.target === first || event.target === heading)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && event.target === last) {
    event.preventDefault();
    first.focus();
  }
});

function onBackdrop(event) {
  if (event.target !== dialog || !dialog.matches(':modal')) return false;
  const box = dialog.getBoundingClientRect();
  return event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom;
}
let pressedBackdrop = false;
dialog.addEventListener('pointerdown', event => { pressedBackdrop = event.button === 0 && onBackdrop(event); });
dialog.addEventListener('pointercancel', () => { pressedBackdrop = false; });
dialog.addEventListener('click', event => {
  if (pressedBackdrop && onBackdrop(event)) dismiss();
  pressedBackdrop = false;
});
desktop.addEventListener('change', () => {
  const hadFocus = dialog.contains(document.activeElement);
  syncPresentation();
  if (dialog.open && hadFocus) heading.focus({preventScroll: true});
  if (!dialog.open && hadFocus) selected.focus({preventScroll: true});
});
backToArt.addEventListener('click', () => selectDoor(today, backToArt));
document.querySelector('#reopen').addEventListener('click', event => selectDoor(today, event.currentTarget));
record.dataset.kind = 'delivered';
syncPresentation();
