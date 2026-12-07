import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const map = JSON.parse(readFileSync(new URL('../web/assets/doors.json', import.meta.url)));
const rows = [
  [17, 3, 21, 8, 14, 5],
  [19, 11, 10, 23, 4, 16],
  [6, 13, 2, 22, 12, 20],
  [1, 9, 18, 24, 15, 7],
];

test('each date occupies its own approved square on the four-storey facade', () => {
  assert.deepEqual([map.width, map.height], [1536, 1024]);
  assert.deepEqual(map.shutters.map(door => door.day).sort((a, b) => a - b),
    Array.from({length: 24}, (_, i) => i + 1));
  rows.forEach((days, row) => {
    days.forEach((day, column) => {
      const door = map.shutters.find(entry => entry.day === day);
      const left = 187 + column * 198;
      const top = 214 + row * 177;
      assert.deepEqual(door.leafBox, [left, top, left + 170, top + 170], 'Door ' + day);
      assert.equal(door.row, row + 1);
      assert.equal(door.column, column + 1);
    });
  });
});

test('the closed shutters follow the approved shuffled paint scheme', () => {
  const datesByPaint = {
    spruce: [8, 11, 14, 15, 17, 18, 20, 22],
    cream: [3, 5, 6, 10, 16, 23, 24],
    cranberry: [2, 4, 7, 9, 12, 13, 19, 21],
  };
  const paintName = {spruce:'spruce', cream:'cream', parchment:'cream', cranberry:'cranberry', oxblood:'cranberry'};
  for (const [paint, days] of Object.entries(datesByPaint)) {
    const matches = map.shutters.filter(door => door.day !== 1 && paintName[door.paint] === paint);
    assert.deepEqual(matches.map(door => door.day).sort((a, b) => a - b), days);
    for (const door of matches) {
      assert.equal(door.ink, paint === 'cream' ? '#251a15' : '#fff1d0');
    }
  }
  assert.ok(paintName[map.shutters.find(door => door.day === 1).paint], 'Door 01 also needs a painted shutter before Advent');
});
