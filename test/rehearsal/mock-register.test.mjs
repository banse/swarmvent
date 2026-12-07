import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { startMockServer } from '../../scripts/mock-server.mjs';

// A partially clipped or wrapped text node can have very different bounds from its parent.
function measureRegister(summary) {
  const row = summary.closest('.phone-register, .nameplate');
  const stamp = summary.parentElement;
  const button = row.querySelector('button');
  const rect = ({ left, top, right, bottom }) => ({ left, top, right, bottom });
  function textRects(element) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const boxes = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      boxes.push(...Array.from(range.getClientRects(), rect));
    }
    return boxes;
  }
  return {
    text: summary.textContent,
    count: stamp.querySelector('.open-count').textContent,
    fine: matchMedia('(pointer: fine)').matches,
    row: rect(row.getBoundingClientRect()),
    button: rect(button.getBoundingClientRect()),
    label: textRects(button),
    lines: textRects(stamp),
    countdown: textRects(summary)
  };
}

const inside = (a, b) =>
  a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
const overlaps = (a, b) =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

test(
  'the live countdown and Door list stay readable at desktop, phone, and short landscape sizes',
  { timeout: 120_000 },
  async (t) => {
    const mock = await startMockServer({ port: 0 });
    t.after(() => mock.close());
    const evidence = process.env.SWARMVENT_LAYOUT_EVIDENCE;
    if (evidence) await mkdir(evidence, { recursive: true });
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        for (const [width, height] of [
          [1280, 900],
          [390, 844],
          [320, 568],
          [844, 390]
        ]) {
          await t.test(engine.name() + ' ' + width + '×' + height, async () => {
            const phone = width <= 390;
            const page = await browser.newPage({
              viewport: { width, height },
              isMobile: phone,
              hasTouch: phone
            });
            try {
              await page.goto(mock.url);
              await page.locator('#door-1[data-status="collecting"]').waitFor();
              await page.evaluate(() => document.fonts.ready);
              const summary = page.locator('.live-today:visible');
              const layout = await summary.evaluate(measureRegister);
              if (evidence)
                await page.screenshot({
                  path: path.join(evidence, engine.name() + '-' + width + 'x' + height + '.png'),
                  scale: 'css'
                });
              assert.equal(layout.fine, !phone);
              assert.match(layout.text, /Door 01.*IMD.*left/i);
              assert.match(layout.count, /of 24 doors/i);
              const viewport = { left: 0, top: 0, right: width, bottom: height };
              assert.ok(
                layout.label.length && layout.countdown.length,
                'both countdown and button label must render text'
              );
              assert.ok(
                inside(layout.button, viewport) && inside(layout.button, layout.row),
                'Door list extends outside its visible register'
              );
              assert.ok(
                layout.label.every((r) => inside(r, layout.button)),
                'Door list label is clipped'
              );
              for (const line of layout.lines) {
                assert.ok(
                  inside(line, viewport) && inside(line, layout.row),
                  'status text is clipped or off screen: ' + JSON.stringify(line)
                );
                assert.ok(
                  !overlaps(line, layout.button),
                  'Door list overlaps status text: ' + JSON.stringify({ line, button: layout.button })
                );
              }
            } finally {
              await page.context().close();
            }
          });
        }
      } finally {
        await browser.close();
      }
    }
  }
);
