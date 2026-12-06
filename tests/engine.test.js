const test = require('node:test');
const assert = require('node:assert');
const { Engine, analyze } = require('../web/engine.js');

const words = ['speed', 'abide', 'crane', 'trace', 'eerie', 'there', 'geese', 'llama', 'hello', 'level'];
const eng = new Engine(words, [], null);
const pat = (g, a) => Engine.patternString(eng.pattern(eng.id(g), eng.id(a)));

test('basic feedback', () => {
  assert.strictEqual(pat('crane', 'crane'), 'GGGGG');
  assert.strictEqual(pat('crane', 'trace'), 'YGGBG');
});

test('duplicate letters: greens take priority, extras go gray', () => {
  assert.strictEqual(pat('speed', 'abide'), 'BBYBY');
  assert.strictEqual(pat('eerie', 'there'), 'YBYBG');
  assert.strictEqual(pat('geese', 'eerie'), 'BGYBG');
  assert.strictEqual(pat('llama', 'hello'), 'YYBBB');
  assert.strictEqual(pat('level', 'hello'), 'YGBBY');
});

test('hard mode rule', () => {
  const h = [{ gi: eng.id('crane'), p: eng.pattern(eng.id('crane'), eng.id('trace')) }];
  assert.ok(eng.hardOk(eng.id('trace'), h));
  assert.ok(!eng.hardOk(eng.id('hello'), h));
});

test('analyze a solved game', () => {
  const r = analyze(eng, ['hello', 'crane', 'trace'], 'trace');
  assert.strictEqual(r.solved, true);
  assert.strictEqual(r.guesses, 3);
  assert.strictEqual(r.turns[2].after, 1);
  for (const t of r.turns) assert.ok(t.loss >= 0);
});

test('unknown answer is still analyzable', () => {
  const r = analyze(eng, ['crane', 'zebra'], 'zebra');
  assert.strictEqual(r.solved, true);
});
