// Wordle analysis engine. Runs in the browser (window.WordleEngine) and in Node (require).
(function (root) {
  'use strict';
  const ALL_GREEN = 242; // base-3 pattern 22222

  // Expected guesses still needed (including the final correct one) when k candidates remain.
  // Below FIT_FROM it uses a measured table; above, a fitted curve. Both come from data.json.
  function makeR(model) {
    const table = model && model.table ? model.table : [0, 1, 1.5];
    const a = model ? model.a : 1, b = model ? model.b : 0.55, c = model ? model.c : 0;
    return function R(k) {
      if (k <= 0) return 0;
      if (k < table.length) return table[k];
      const l = Math.log(k);
      return a + b * l + c * l * l;
    };
  }

  class Engine {
    constructor(answers, extra, model) {
      this.words = [];
      this.index = new Map();
      this.codes = new Uint8Array(0);
      this.R = makeR(model);
      this.add(answers.concat(extra));
      this.nAnswers = answers.length;
      this.nLegal = this.words.length;
      this.cnt = new Int8Array(26);
      this.res = new Uint8Array(5);
      this.buckets = new Int32Array(243);
    }

    // Append words (deduped); returns nothing. Codes buffer grows as needed.
    add(list) {
      const fresh = list.filter((w) => !this.index.has(w));
      if (!fresh.length) return;
      const n0 = this.words.length;
      const codes = new Uint8Array((n0 + fresh.length) * 5);
      codes.set(this.codes);
      fresh.forEach((w, j) => {
        this.index.set(w, n0 + j);
        this.words.push(w);
        for (let i = 0; i < 5; i++) codes[(n0 + j) * 5 + i] = w.charCodeAt(i) - 97;
      });
      this.codes = codes;
    }

    id(word) {
      if (!this.index.has(word)) this.add([word]);
      return this.index.get(word);
    }

    isLegal(word) {
      const i = this.index.get(word);
      return i !== undefined && i < this.nLegal;
    }

    // Feedback pattern as base-3 int, first letter most significant. 2=green, 1=yellow, 0=gray.
    pattern(gi, ai) {
      const c = this.codes, cnt = this.cnt, res = this.res;
      const g = gi * 5, a = ai * 5;
      for (let i = 0; i < 5; i++) {
        if (c[g + i] === c[a + i]) res[i] = 2;
        else { res[i] = 0; cnt[c[a + i]]++; }
      }
      for (let i = 0; i < 5; i++) {
        if (res[i] === 0 && cnt[c[g + i]] > 0) { res[i] = 1; cnt[c[g + i]]--; }
      }
      for (let i = 0; i < 5; i++) cnt[c[a + i]] = 0;
      return res[0] * 81 + res[1] * 27 + res[2] * 9 + res[3] * 3 + res[4];
    }

    static patternString(p) {
      let s = '';
      for (let i = 4; i >= 0; i--) { s = 'BYG'[p % 3] + s; p = Math.floor(p / 3); }
      return s;
    }

    filter(cands, gi, p) {
      return cands.filter((ai) => this.pattern(gi, ai) === p);
    }

    // Fills this.buckets with group sizes for guess gi over cands.
    partition(gi, cands) {
      const b = this.buckets;
      b.fill(0);
      for (let j = 0; j < cands.length; j++) b[this.pattern(gi, cands[j])]++;
      return b;
    }

    // Expected guesses to finish if gi is played now (counting gi itself).
    expected(gi, cands) {
      const n = cands.length, b = this.partition(gi, cands), R = this.R;
      let s = 0;
      for (let p = 0; p < 242; p++) if (b[p]) s += b[p] * R(b[p]);
      return 1 + s / n;
    }

    // Shannon entropy (bits) of the feedback for guess gi.
    entropy(gi, cands) {
      const n = cands.length, b = this.partition(gi, cands);
      let h = 0;
      for (let p = 0; p <= ALL_GREEN; p++) if (b[p]) { const q = b[p] / n; h -= q * Math.log2(q); }
      return h;
    }

    // Outcome distribution for guess gi: [{p, size, prob, rest}] where rest = expected guesses after.
    outcomes(gi, cands) {
      const n = cands.length, b = this.partition(gi, cands), out = [];
      for (let p = 0; p <= ALL_GREEN; p++) {
        if (!b[p]) continue;
        out.push({ p, size: b[p], prob: b[p] / n, rest: p === ALL_GREEN ? 0 : this.R(b[p]) });
      }
      return out;
    }

    // Best guesses from pool, scored by expected guesses (lower is better). Returns sorted top list.
    rank(cands, pool, top = 5) {
      if (cands.length === 1) return [{ gi: cands[0], score: 1 }];
      const isCand = new Uint8Array(this.words.length);
      for (const c of cands) isCand[c] = 1;
      const best = [];
      let worst = Infinity;
      for (const gi of pool) {
        const s = this.expected(gi, cands) - (isCand[gi] ? 1e-9 : 0); // tie-break toward possible answers
        if (best.length < top || s < worst) {
          best.push({ gi, score: s });
          best.sort((x, y) => x.score - y.score);
          if (best.length > top) best.pop();
          worst = best[best.length - 1].score;
        }
      }
      return best;
    }

    // Hard mode: greens must stay put; revealed letters must be reused (at least as many times).
    hardOk(gi, history) {
      const c = this.codes;
      for (const { gi: hg, p } of history) {
        const need = new Int8Array(26);
        let q = p;
        for (let i = 4; i >= 0; i--) {
          const v = q % 3; q = (q - v) / 3;
          const L = c[hg * 5 + i];
          if (v === 2 && c[gi * 5 + i] !== L) return false;
          if (v > 0) need[L]++;
        }
        for (let i = 0; i < 5; i++) need[c[gi * 5 + i]]--;
        for (let L = 0; L < 26; L++) if (need[L] > 0) return false;
      }
      return true;
    }

    legalPool(history, hard) {
      const pool = [];
      for (let i = 0; i < this.nLegal; i++) if (!hard || this.hardOk(i, history)) pool.push(i);
      return pool;
    }

    answerPool() {
      return Array.from({ length: this.nAnswers }, (_, i) => i);
    }
  }

  // Grade one finished game. opener = {word, score} precomputed best first guess (saves 30M ops).
  function analyze(eng, guesses, answer, opts = {}) {
    const hard = !!opts.hard;
    const ai = eng.id(answer);
    let cands = eng.answerPool();
    if (!cands.includes(ai)) cands.push(ai); // answers outside the classic list still count
    const history = [], turns = [];
    for (let t = 0; t < guesses.length; t++) {
      const gi = eng.id(guesses[t]);
      const n = cands.length;
      const yours = eng.expected(gi, cands);
      let best;
      if (t === 0 && opts.opener && n === eng.nAnswers) {
        best = [{ gi: eng.id(opts.opener.word), score: opts.opener.score }];
      } else {
        best = eng.rank(cands, eng.legalPool(history, hard), 3);
      }
      const bestScore = Math.min(best[0].score, yours);
      const p = eng.pattern(gi, ai);
      const outs = eng.outcomes(gi, cands);
      const mine = outs.find((o) => o.p === p);
      const expRest = outs.reduce((s, o) => s + o.prob * o.rest, 0);
      // Luck: share of outcomes that would have left you worse off (ties count half).
      let worse = 0, same = 0;
      for (const o of outs) {
        if (o.rest > mine.rest + 1e-9) worse += o.prob;
        else if (Math.abs(o.rest - mine.rest) <= 1e-9) same += o.prob;
      }
      const next = eng.filter(cands, gi, p);
      turns.push({
        guess: guesses[t], pattern: Engine.patternString(p), before: n, after: next.length,
        inPool: cands.includes(gi), legal: eng.isLegal(guesses[t]),
        hardOk: eng.hardOk(gi, history),
        expected: yours, bestExpected: bestScore,
        best: best.map((b) => ({ word: eng.words[b.gi], expected: Math.max(1, b.score) })),
        bestCand: (() => { const b = eng.rank(cands, hard ? cands.filter((c) => eng.hardOk(c, history)) : cands, 1)[0];
          return { word: eng.words[b.gi], expected: Math.max(1, b.score) }; })(),
        loss: Math.max(0, yours - bestScore),
        bits: eng.entropy(gi, cands), gotBits: Math.log2(n / mine.size),
        luck: n > 1 ? worse + same / 2 : null, // null: nothing left to chance
        luckGuesses: expRest - mine.rest,       // + means luck saved you guesses
        outcomes: outs.length,
        remaining: next.length <= 40 ? next.map((i) => eng.words[i]) : null,
      });
      history.push({ gi, p });
      cands = next;
      if (p === ALL_GREEN) break;
    }
    const solved = turns.length > 0 && turns[turns.length - 1].pattern === 'GGGGG';
    const loss = turns.reduce((s, t) => s + t.loss, 0);
    const lucky = turns.filter((t) => t.luck !== null);
    const luck = lucky.length ? lucky.reduce((s, t) => s + t.luck, 0) / lucky.length : 0.5;
    return {
      answer, hard, solved, guesses: turns.length, turns,
      skillLoss: loss,
      skill: Math.round(100 * Math.exp(-loss / 1.5)),
      luck: Math.round(100 * luck),
      luckGuesses: turns.reduce((s, t) => s + t.luckGuesses, 0),
    };
  }

  // The optimal bot plays the same answer from scratch.
  function botPlay(eng, answer, opts = {}) {
    const ai = eng.id(answer);
    let cands = eng.answerPool();
    if (!cands.includes(ai)) cands.push(ai);
    const history = [], path = [];
    for (let t = 0; t < 8; t++) {
      const gi = t === 0 && opts.opener ? eng.id(opts.opener.word)
        : eng.rank(cands, eng.legalPool(history, !!opts.hard), 1)[0].gi;
      const p = eng.pattern(gi, ai);
      path.push({ guess: eng.words[gi], pattern: Engine.patternString(p), before: cands.length });
      history.push({ gi, p });
      if (p === ALL_GREEN) break;
      cands = eng.filter(cands, gi, p);
    }
    return path;
  }

  const api = { Engine, analyze, botPlay, makeR, ALL_GREEN };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WordleEngine = api;
})(typeof self !== 'undefined' ? self : this);
