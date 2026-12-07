import assert from 'node:assert/strict';
import test from 'node:test';
import { countdown, doorLocation, previewScenario, readRoute } from '../web/navigation.mjs';

test('door links accept every calendar day and recover from invalid fragments', () => {
  assert.deepEqual(readRoute('#door/01'), { view: 'door', day: 1 });
  assert.deepEqual(readRoute('#door/24'), { view: 'door', day: 24 });
  for (const hash of ['#door/0', '#door/25', '#door/3/extra', '#door/%', '#else', '']) {
    assert.deepEqual(readRoute(hash), { view: 'calendar' });
  }
  for (const view of ['list', 'my-doors', 'wallet', 'menu', 'how']) {
    assert.deepEqual(readRoute('#' + view), { view });
  }
});

test('calendar counts down to the UTC boundary and keeps the last minute visible', () => {
  const start = Date.UTC(2026, 11, 1);
  assert.equal(countdown(start, start - 3 * 3600000), '03h 00m');
  assert.equal(countdown(start, start - 3 * 3600000 + 250), '03h 00m');
  assert.equal(countdown(start, start - 1), '< 1m');
  assert.equal(countdown(start, start + 1), '00h 00m');
  assert.equal(countdown(start, start - 2 * 86400000 - 3600000), '2d 01h');
});

test('only the documented preview clocks are accepted', () => {
  assert.equal(previewScenario('?preview=eve'), 'eve');
  assert.equal(previewScenario('?preview=collecting'), 'collecting');
  assert.equal(previewScenario('?preview=day1'), 'day1');
  assert.equal(previewScenario('?preview=archive'), 'archive');
  assert.equal(previewScenario('?preview=invalid'), 'today');
  assert.equal(previewScenario(''), 'today');
});

test('door one keeps the approved location and other door descriptions are unique', () => {
  assert.equal(doorLocation({day: 1, level: 'Ground floor', column: 1}), 'Beside the mailbox');
  assert.match(doorLocation({day: 6, level: 'Middle storey', column: 5}), /Middle storey.*5/);
});
