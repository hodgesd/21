// House-edge check for the round engine: play many flat-bet rounds with basic-strategy autoplay
// and compare the loss per round with a published figure for the same rules.
//
//   node tools/edge.mjs [rounds=10000000] [seed=1]
//
// It lives outside test/ because `node --test` runs every file there, and this takes about a
// minute. Run it after any change to engine.js. It exits 1 if the 95% interval misses the
// benchmark, which would point to a dealing, payout or strategy bug.
//
// Benchmark: 6 decks, dealer hits soft 17, double after split, split to 4 (aces once),
// no surrender, 3:2, reshuffle at 75% penetration, basic strategy: house edge 0.64%
// (95% interval 0.62%–0.65%), https://bodhi-root.github.io/gambling-stats-bookdown/blackjack.html
// Results are per round (per initial bet), with split hands added together into their round.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const BJ = createRequire(import.meta.url)("../engine.js");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const line = html.split("\n").find((l) => l.startsWith("const CHART = "));
const CHART = JSON.parse(line.slice("const CHART = ".length).replace(/;\s*$/, ""));

const rounds = Number(process.argv[2] || 1e7), seed = Number(process.argv[3] || 1);
const BENCH = { edge: 0.64, lo: 0.62, hi: 0.65 };

const play = BJ.basicStrategy(CHART);
const shoe = BJ.makeShoe({ seed, penetration: 0.75 });
let sum = 0, sq = 0, wagered = 0;
const t0 = Date.now();
for (let i = 0; i < rounds; i++) {
  const r = BJ.playRound(shoe, { bet: 1, strategy: play });
  sum += r.net; sq += r.net * r.net; wagered += r.wagered;
}
const mean = sum / rounds, sd = Math.sqrt(sq / rounds - mean * mean), se = sd / Math.sqrt(rounds);
const edge = -mean * 100, lo = edge - 1.96 * se * 100, hi = edge + 1.96 * se * 100;
const f = (x) => x.toFixed(3) + "%";
console.log(`${rounds.toLocaleString()} rounds, seed ${seed}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`house edge per initial bet: ${f(edge)}  (95% interval ${f(lo)} to ${f(hi)})`);
console.log(`SD per round: ${sd.toFixed(3)} bets   average total wagered per round: ${(wagered / rounds).toFixed(3)} bets`);
console.log(`benchmark: ${f(BENCH.edge)} (${f(BENCH.lo)} to ${f(BENCH.hi)})`);
const ok = hi >= BENCH.lo && lo <= BENCH.hi;
console.log(ok ? "OK: matches the benchmark" : "MISMATCH: check dealing, payouts and strategy");
process.exit(ok ? 0 : 1);
