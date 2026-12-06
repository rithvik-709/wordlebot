# wordlebot

A browser-based review tool for finished Wordle games: grades each guess on skill and luck,
replays the word with a solver, and compares players against reference bots and each other.

- `web/engine.js` — feedback, filtering, expected-guesses scoring, grading (`analyze`), solver (`botPlay`)
- `web/index.html` — the review page; `web/data.json` — word lists, fitted model, opener, bot stats
- `tools/build.js` — regenerates `web/data.json` (fits the model by self-play, simulates bots; ~15 s)
- `data/` — 2,315 classic answers and 10,657 other allowed guesses

```sh
node tools/build.js          # rebuild data.json
node --test tests/           # engine tests
cd web && python3 -m http.server 8765   # open http://localhost:8765
```
