// Builds web/data.json: word lists, the fitted "guesses remaining" model, the best opener,
// and guess-count distributions for reference bots across every answer.
// Usage: node tools/build.js
const fs = require('fs');
const path = require('path');
const { Engine, ALL_GREEN } = require('../web/engine.js');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, 'data', f), 'utf8').split('\n').filter((w) => /^[a-z]{5}$/.test(w));
const answers = read('answers.txt');
const allowed = read('allowed.txt');

function timed(label, fn) {
  const t = Date.now(); const r = fn();
  console.log(`${label}: ${((Date.now() - t) / 1000).toFixed(1)}s`);
  return r;
}

// Play every answer with a chooser(cands, history, turn) -> gi. Memoized by game state for deterministic bots.
function simulate(eng, chooser, { memo = true, record = null } = {}) {
  const cache = new Map();
  const dist = [0, 0, 0, 0, 0, 0, 0, 0]; // index 1..6 = solved in n, 7 = failed
  let total = 0;
  for (let a = 0; a < eng.nAnswers; a++) {
    let cands = eng.answerPool(), key = '', history = [], trail = [];
    let t = 0;
    for (; t < 12; t++) {
      let gi;
      if (memo && cache.has(key)) gi = cache.get(key);
      else { gi = chooser(cands, history, t); if (memo) cache.set(key, gi); }
      const p = eng.pattern(gi, a);
      trail.push(cands.length);
      history.push({ gi, p });
      if (p === ALL_GREEN) break;
      cands = eng.filter(cands, gi, p);
      key += gi + ':' + p + '|';
    }
    const n = t + 1;
    total += n;
    dist[n <= 6 ? n : 7]++;
    if (record) trail.forEach((k, i) => record.push([k, n - i]));
  }
  return { avg: total / eng.nAnswers, dist: dist.slice(1), fails: dist[7] };
}

function fitModel(samples) {
  const by = new Map();
  for (const [k, r] of samples) { const e = by.get(k) || [0, 0]; e[0] += r; e[1]++; by.set(k, e); }
  // Exact averages for small k with enough samples; least-squares a + b ln k + c ln^2 k elsewhere.
  const table = [0, 1, 1.5];
  for (let k = 3; k <= 8; k++) {
    const e = by.get(k);
    table.push(e && e[1] >= 30 ? +(e[0] / e[1]).toFixed(4) : null);
  }
  const rows = [...by.entries()].filter(([k]) => k >= 3).map(([k, [s, c]]) => [Math.log(k), s / c, c]);
  // Weighted normal equations for 3 params.
  const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], v = [0, 0, 0];
  for (const [l, y, w] of rows) {
    const x = [1, l, l * l];
    for (let i = 0; i < 3; i++) { v[i] += w * x[i] * y; for (let j = 0; j < 3; j++) M[i][j] += w * x[i] * x[j]; }
  }
  const [a, b, c] = solve3(M, v);
  const f = (k) => a + b * Math.log(k) + c * Math.log(k) ** 2;
  for (let k = 3; k < table.length; k++) if (table[k] === null) table[k] = +f(k).toFixed(4);
  for (let k = 3; k < table.length; k++) table[k] = Math.max(table[k], table[k - 1]); // monotone
  return { table, a: +a.toFixed(5), b: +b.toFixed(5), c: +c.toFixed(5) };
}

function solve3(M, v) {
  const A = M.map((r, i) => [...r, v[i]]);
  for (let i = 0; i < 3; i++) {
    let p = i; for (let r = i + 1; r < 3; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]];
    for (let r = 0; r < 3; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let c = i; c < 4; c++) A[r][c] -= f * A[i][c]; }
  }
  return A.map((r, i) => r[3] / r[i]);
}

// --- 1. Bootstrap the remaining-guesses model with two rounds of self-play.
let model = null, opener = null, eng;
for (let round = 0; round < 2; round++) {
  eng = new Engine(answers, allowed, model);
  const all = eng.legalPool([], false);
  const top = timed(`round ${round} opener search`, () => eng.rank(eng.answerPool(), all, 10));
  opener = { word: eng.words[top[0].gi], score: +top[0].score.toFixed(5) };
  console.log('  top openers:', top.map((t) => `${eng.words[t.gi]} ${t.score.toFixed(4)}`).join(', '));
  const samples = [];
  const r = timed(`round ${round} optimal sim`, () => simulate(eng, (c, h, t) =>
    t === 0 ? top[0].gi : eng.rank(c, all, 1)[0].gi, { record: samples }));
  console.log(`  avg ${r.avg.toFixed(4)}`, r.dist);
  model = fitModel(samples);
  console.log('  model', JSON.stringify(model));
}
eng = new Engine(answers, allowed, model);
const all = eng.legalPool([], false);
const top = eng.rank(eng.answerPool(), all, 10);
opener = { word: eng.words[top[0].gi], score: +top[0].score.toFixed(5) };

// --- 2. Reference bots.
const bots = [];
const optimal = timed('optimal bot', () => simulate(eng, (c, h, t) => t === 0 ? top[0].gi : eng.rank(c, all, 1)[0].gi));
bots.push({ id: 'optimal', name: 'Optimal bot', note: `Opens ${opener.word.toUpperCase()}, then always plays the guess with the fewest expected guesses to finish`, ...optimal });

const hard = timed('hard-mode bot', () => simulate(eng, (c, h, t) => t === 0 ? top[0].gi : eng.rank(c, eng.legalPool(h, true), 1)[0].gi));
bots.push({ id: 'hard', name: 'Optimal bot, hard mode', note: 'Same strategy, but must reuse every revealed hint', ...hard });

// Frequency player: always guesses a possible answer, choosing the one built from the most common remaining letters.
function freqPick(c) {
  const f = new Float64Array(26);
  for (const a of c) { const seen = new Set(); for (let i = 0; i < 5; i++) { const L = eng.codes[a * 5 + i]; if (!seen.has(L)) { f[L]++; seen.add(L); } } }
  let best = c[0], bs = -1;
  for (const a of c) { const seen = new Set(); let s = 0; for (let i = 0; i < 5; i++) { const L = eng.codes[a * 5 + i]; if (!seen.has(L)) { s += f[L]; seen.add(L); } } if (s > bs) { bs = s; best = a; } }
  return best;
}
const freq = timed('frequency bot', () => simulate(eng, (c) => freqPick(c)));
bots.push({ id: 'frequency', name: 'Common-letters player', note: 'Only guesses words that could be the answer, preferring common letters (a typical human habit)', ...freq });

// Random-but-consistent player, averaged over several seeds.
let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const runs = [];
for (let s = 0; s < 5; s++) runs.push(simulate(eng, (c) => c[Math.floor(rand() * c.length)], { memo: false }));
const avgDist = runs[0].dist.map((_, i) => runs.reduce((t, r) => t + r.dist[i], 0) / runs.length);
bots.push({ id: 'random', name: 'Random-but-consistent player', note: 'Picks any word that could still be the answer, at random', avg: runs.reduce((t, r) => t + r.avg, 0) / runs.length, dist: avgDist, fails: avgDist[6] });
for (const b of bots) console.log(b.name, b.avg.toFixed(3), b.dist.map((x) => Math.round(x)).join(' '));

// --- 3. Write data.json.
const out = {
  version: 1,
  answers: answers.join(''),
  allowed: allowed.join(''),
  model, opener,
  topOpeners: top.map((t) => ({ word: eng.words[t.gi], expected: +t.score.toFixed(4) })),
  bots: bots.map((b) => ({ ...b, avg: +b.avg.toFixed(4), dist: b.dist.map((x) => +x.toFixed(1)) })),
};
fs.writeFileSync(path.join(root, 'web', 'data.json'), JSON.stringify(out));
console.log('wrote web/data.json', (fs.statSync(path.join(root, 'web', 'data.json')).size / 1024).toFixed(0) + ' KB');
