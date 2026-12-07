import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCalendar } from '../web/calendar.mjs';

const web = fileURLToPath(new URL('../web/', import.meta.url));
const entries = await readdir(web, { recursive: true, withFileTypes: true });
const bytes = (file) => readFile(path.join(web, file));

test('all published files fit in the 6 MiB site budget', async () => {
  let total = 0;
  for (const entry of entries) {
    if (entry.isFile()) total += (await stat(path.join(entry.parentPath, entry.name))).size;
  }
  assert.ok(total <= 6 * 1024 ** 2, `The site is ${total} bytes. Its publishing budget is 6291456 bytes.`);
});

test('the swarm publisher can include every path and the dependency licences', async () => {
  const excluded = ['vendor', 'lib', 'node_modules', 'out', 'cache', 'dist', 'build'];
  for (const entry of entries) {
    const relative = path.relative(web, path.join(entry.parentPath, entry.name));
    assert.ok(!entry.name.startsWith('.'), relative);
    if (entry.isDirectory()) assert.ok(!excluded.includes(entry.name), relative);
  }
  assert.match((await bytes('assets/ethers-LICENSE.md')).toString(), /MIT License/);
  for (const name of ['gloock', 'plex']) {
    assert.match((await bytes(`assets/${name}-license.txt`)).toString(), /SIL Open Font License/);
  }
});

test('the live façade and frame retain their approved bytes', async () => {
  const originals = {
    'assets/advent-house.webp': '50c69015c6ce3c460cdb2c14585b9ec1e599eb9233931bdfa78ed5b8e260e05f',
    'assets/advent-frame.webp': 'd92043ec898dd2bcd5f3a78751e0b4469e059c7421e166712201b372ea06e7f1'
  };
  for (const [file, hash] of Object.entries(originals)) {
    assert.equal(createHash('sha256').update(await bytes(file)).digest('hex'), hash, file);
  }
});

test('the share card and the picture, thumbnail, poster and film named by the preview are shipped', async () => {
  const first = createCalendar({ scenario: 'day1', storage: null }).door(1).artwork;
  const archive = createCalendar({ scenario: 'archive', storage: null });
  const sources = new Set([first.image, first.thumbnail, archive.door(1).artwork.image]);
  for (const day of [6, 24]) {
    const { image, video } = archive.door(day).artwork;
    sources.add(image);
    sources.add(video);
  }
  for (const file of sources) {
    assert.match(file, /^\.\/assets\//);
    assert.ok((await stat(path.join(web, file))).size > 0, file);
  }
  const share = 'assets/swarmvent-share.jpg';
  assert.equal((await bytes(share)).readUInt16BE(0), 0xffd8, 'The social image starts with a JPEG signature.');
  assert.match((await bytes('index.html')).toString(), /https:\/\/swarmvent\.imd\.site\/assets\/swarmvent-share\.jpg/);
  for (const unused of ['sample-print.webp', 'house.webp']) {
    assert.ok(!entries.some(entry => entry.name === unused), unused + ' is outside the site.');
  }
});
