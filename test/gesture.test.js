// Tests for YEET's own gesture logic using SYNTHETIC hand landmarks.
// These check the pinch/throw decision rules only. They do not test MediaPipe or a real camera.
const assert = require('assert');
const GestureEngine = require('../public/gesture.js');

const ASPECT = 16 / 9;
// Build 21 landmarks: palm centred at (cx,cy), hand size s (image-height units), pinch gap ratio r.
function hand(cx, cy, s = 0.12, r = 1.0) {
  const lm = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  const px = (v) => v / ASPECT; // convert image-height units to normalised x
  lm[0] = { x: cx, y: cy + s * 0.5, z: 0 };
  lm[9] = { x: cx, y: cy - s * 0.5, z: 0 }; // wrist -> middle knuckle = s
  lm[5] = { x: cx - px(s * 0.3), y: cy - s * 0.4, z: 0 };
  lm[13] = { x: cx + px(s * 0.3), y: cy - s * 0.4, z: 0 };
  lm[17] = { x: cx + px(s * 0.6), y: cy - s * 0.3, z: 0 };
  const gap = s * r;
  lm[4] = { x: cx - px(gap / 2), y: cy - s * 0.9, z: 0 };
  lm[8] = { x: cx + px(gap / 2), y: cy - s * 0.9, z: 0 };
  return lm;
}

function run(engine, frames, fps = 30) {
  const all = [];
  frames.forEach((f, i) => {
    const ev = engine.update(f, i * (1000 / fps), ASPECT);
    all.push(...ev);
  });
  return all;
}
const types = (ev) => ev.map((e) => e.type);

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('  ok  ' + name); }

test('open hand never grabs', () => {
  const e = new GestureEngine();
  const ev = run(e, Array.from({ length: 30 }, () => hand(0.5, 0.5, 0.12, 1.0)));
  assert.deepStrictEqual(types(ev), ['hand']);
});

test('pinch then slow release = grab then drop (not a throw)', () => {
  const e = new GestureEngine();
  const frames = [
    ...Array.from({ length: 5 }, () => hand(0.5, 0.5, 0.12, 1.0)),
    ...Array.from({ length: 10 }, () => hand(0.5, 0.5, 0.12, 0.1)), // pinch, hand still
    ...Array.from({ length: 5 }, () => hand(0.5, 0.5, 0.12, 1.0)), // release, hand still
  ];
  const t = types(run(e, frames));
  assert.ok(t.includes('grab'), 'should grab');
  assert.ok(t.includes('drop'), 'should drop');
  assert.ok(!t.includes('throw'), 'should not throw');
});

test('pinch, fast upward flick, release = throw', () => {
  const e = new GestureEngine();
  const frames = [
    ...Array.from({ length: 5 }, () => hand(0.5, 0.7, 0.12, 1.0)),
    ...Array.from({ length: 8 }, () => hand(0.5, 0.7, 0.12, 0.1)),
  ];
  // flick: palm moves up 0.4 image-heights in ~6 frames (0.2s) = ~17 hand-sizes/sec
  for (let i = 1; i <= 6; i++) frames.push(hand(0.5, 0.7 - i * 0.065, 0.12, 0.1));
  frames.push(hand(0.5, 0.3, 0.12, 1.0)); // release
  const ev = run(e, frames);
  const th = ev.find((x) => x.type === 'throw');
  assert.ok(th, 'should throw: ' + types(ev).join(','));
  assert.strictEqual(th.dir, 'up');
});

test('fast sideways flick also throws', () => {
  const e = new GestureEngine();
  const frames = [...Array.from({ length: 4 }, () => hand(0.3, 0.5)), ...Array.from({ length: 8 }, () => hand(0.3, 0.5, 0.12, 0.1))];
  for (let i = 1; i <= 6; i++) frames.push(hand(0.3 + i * 0.06 / ASPECT * 1.8, 0.5, 0.12, 0.1));
  frames.push(hand(0.7, 0.5, 0.12, 1.0));
  assert.ok(types(run(e, frames)).includes('throw'));
});

test('moving the held item slowly across the screen is not a throw', () => {
  const e = new GestureEngine();
  const frames = [...Array.from({ length: 4 }, () => hand(0.3, 0.5)), ...Array.from({ length: 5 }, () => hand(0.3, 0.5, 0.12, 0.1))];
  for (let i = 1; i <= 30; i++) frames.push(hand(0.3 + i * 0.004, 0.5, 0.12, 0.1)); // gentle carry
  frames.push(hand(0.3 + 30 * 0.004, 0.5, 0.12, 1.0));
  const t = types(run(e, frames));
  assert.ok(t.includes('drop') && !t.includes('throw'), t.join(','));
});

test('fast downward motion is a drop, not a throw', () => {
  const e = new GestureEngine();
  const frames = [...Array.from({ length: 4 }, () => hand(0.5, 0.2)), ...Array.from({ length: 8 }, () => hand(0.5, 0.2, 0.12, 0.1))];
  for (let i = 1; i <= 6; i++) frames.push(hand(0.5, 0.2 + i * 0.065, 0.12, 0.1));
  frames.push(hand(0.5, 0.6, 0.12, 1.0));
  const t = types(run(e, frames));
  assert.ok(t.includes('drop') && !t.includes('throw'), t.join(','));
});

test('hand lost after a fast flick counts as a throw; lost while still cancels', () => {
  let e = new GestureEngine();
  let frames = [...Array.from({ length: 4 }, () => hand(0.5, 0.7)), ...Array.from({ length: 8 }, () => hand(0.5, 0.7, 0.12, 0.1))];
  for (let i = 1; i <= 5; i++) frames.push(hand(0.5, 0.7 - i * 0.07, 0.12, 0.1));
  for (let i = 0; i < 12; i++) frames.push(null);
  assert.ok(types(run(e, frames)).includes('throw'), 'lost after flick');

  e = new GestureEngine();
  frames = [...Array.from({ length: 4 }, () => hand(0.5, 0.5)), ...Array.from({ length: 8 }, () => hand(0.5, 0.5, 0.12, 0.1))];
  for (let i = 0; i < 12; i++) frames.push(null);
  const t = types(run(e, frames));
  assert.ok(t.includes('cancel') && !t.includes('throw'), t.join(','));
});

test('works the same for a small (far away) hand', () => {
  const e = new GestureEngine();
  const s = 0.05;
  const frames = [...Array.from({ length: 4 }, () => hand(0.5, 0.7, s)), ...Array.from({ length: 8 }, () => hand(0.5, 0.7, s, 0.1))];
  for (let i = 1; i <= 6; i++) frames.push(hand(0.5, 0.7 - i * 0.027, s, 0.1)); // same ~17 hand-sizes/sec
  frames.push(hand(0.5, 0.54, s, 1.0));
  assert.ok(types(run(e, frames)).includes('throw'));
});

test('sensitivity slider changes the threshold', () => {
  const mk = (sens) => {
    const e = new GestureEngine({ sensitivity: sens });
    const frames = [...Array.from({ length: 4 }, () => hand(0.5, 0.7)), ...Array.from({ length: 8 }, () => hand(0.5, 0.7, 0.12, 0.1))];
    for (let i = 1; i <= 6; i++) frames.push(hand(0.5, 0.7 - i * 0.012, 0.12, 0.1)); // ~3 hand-sizes/sec
    frames.push(hand(0.5, 0.63, 0.12, 1.0));
    return types(run(e, frames));
  };
  assert.ok(!mk(0.5).includes('throw'), 'low sensitivity should not throw on a gentle motion');
  assert.ok(mk(2.5).includes('throw'), 'high sensitivity should throw');
});

console.log(`\n${passed} gesture tests passed (synthetic landmarks)`);
