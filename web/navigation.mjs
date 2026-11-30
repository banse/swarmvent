const views = new Set(['calendar', 'list', 'my-doors', 'wallet', 'menu', 'how']);

export function readRoute(hash) {
  const path = hash.replace(/^#\/?/, '');
  if (views.has(path)) return { view: path };
  const match = /^door\/(\d{1,2})$/.exec(path);
  if (match) {
    const day = Number(match[1]);
    if (day >= 1 && day <= 24) return { view: 'door', day };
  }
  return { view: 'calendar' };
}

export function previewScenario(search) {
  const value = new URLSearchParams(search).get('preview');
  return ['eve', 'collecting', 'day1', 'archive'].includes(value) ? value : 'today';
}

export function countdown(deadline, now) {
  const ms = deadline - now;
  if (ms <= 0) return '00h 00m';
  if (ms < 60000) return '< 1m';
  const minutes = Math.ceil(ms / 60000);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24) + 'd ' + String(hours % 24).padStart(2, '0') + 'h';
  return String(hours).padStart(2, '0') + 'h ' + String(minutes % 60).padStart(2, '0') + 'm';
}

export function doorLocation(door) {
  return door.day === 1 ? 'Beside the mailbox' : door.level + ' · No. ' + door.column;
}

const dateFormat = new Intl.DateTimeFormat('en-GB', {day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'});
const timeFormat = new Intl.DateTimeFormat('en-GB', {hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'UTC'});

export function utcDate(ms) {
  return dateFormat.format(ms);
}

export function utcStamp(ms) {
  return utcDate(ms) + ' · ' + timeFormat.format(ms) + ' UTC';
}
