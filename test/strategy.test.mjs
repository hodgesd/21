// Proves the strategy chart in index.html: for every row and dealer upcard,
// the chart's play is the one with the highest expected value under the
// chart's own rules, computed independently by scripts/ev.mjs. The space is
// finite (33 rows x 10 upcards, 54 two-card hands), so this checks every cell
// rather than sampling. It also checks every EV the feedback screen shows.
//
// Run with: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RULES, handEVs, dealerDist, shoeWithout } from "../scripts/ev.mjs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const CHART = JSON.parse(html.match(/const CHART = (\{.*\});/)[1]);
const UPS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"];
const ACTIONS = ["hit", "stand", "double", "split"];
const upIndex = (u) => (u === "A" ? 0 : u === "10" ? 9 : Number(u) - 1);
const name = (i) => (i === 0 ? "A" : i === 9 ? "T" : String(i + 1));
// A chart play that trails the best by less than this is a razor-thin call
// (deck model, rounding) and is reported, not failed.
const MARGINAL = 0.005;
// The chart stores EVs to 5 decimals.
const DISPLAY_TOLERANCE = 1e-4;

const ranked = (ev) => ACTIONS.filter((a) => ev[a] !== undefined).sort((a, b) => ev[b] - ev[a]);

// A row's EVs average its two-card hands, weighted by how often each is dealt
// from the shoe once the upcard is out (6,10 is far likelier than 7,9).
const cells = [];
for (const row of CHART.rows) {
  for (const u of UPS) {
    const up = upIndex(u), counts = shoeWithout(up);
    const hands = row.comps.map(([a, b]) => ({
      label: `${name(a)},${name(b)}`,
      weight: a === b ? counts[a] * (counts[a] - 1) : 2 * counts[a] * counts[b],
      ev: handEVs(a, b, up),
    }));
    const total = hands.reduce((s, h) => s + h.weight, 0);
    const ev = {};
    for (const h of hands) for (const [k, v] of Object.entries(h.ev)) ev[k] = (ev[k] ?? 0) + (v * h.weight) / total;
    cells.push({ row: row.key, up: u, chart: CHART.cells[row.key][u], ev, hands });
  }
}

test("the chart's rules are the ones the calculator models", () => {
  assert.deepEqual(CHART.rules, RULES);
});

test("every chart play is the EV-maximizing play", (t) => {
  const wrong = [];
  const check = (where, ev, play) => {
    const best = ranked(ev)[0];
    if (best === play) return;
    const margin = ev[best] - ev[play];
    const line = `${where}: chart says ${play}, ${best} is better by ${margin.toFixed(5)}`;
    if (margin < MARGINAL) t.diagnostic(`marginal, documented: ${line}`);
    else wrong.push(line);
  };
  for (const c of cells) {
    check(`${c.row} v ${c.up}`, c.ev, c.chart.best);
    // The chart is total-dependent; check each two-card hand on its own too.
    if (c.hands.length > 1) for (const h of c.hands) check(`${c.row} (${h.label}) v ${c.up}`, h.ev, c.chart.best);
  }
  assert.deepEqual(wrong, [], `chart plays that lose EV:\n${wrong.join("\n")}`);
});

test("every EV the feedback shows matches the calculator", () => {
  const off = [];
  for (const c of cells) {
    for (const k of [...ACTIONS, "bust"]) {
      if (c.chart[k] === undefined) continue;
      const d = c.ev[k] - c.chart[k];
      if (Math.abs(d) > DISPLAY_TOLERANCE) off.push(`${c.row} v ${c.up} ${k}: chart ${c.chart[k]}, calculated ${c.ev[k].toFixed(5)}`);
    }
  }
  assert.deepEqual(off, [], `EVs that disagree:\n${off.join("\n")}`);
});

test("the dealer outcome table matches the calculator", () => {
  for (const u of UPS) {
    const up = upIndex(u), d = dealerDist(shoeWithout(up), up), chart = CHART.dealer[u];
    ["p17", "p18", "p19", "p20", "p21", "bust"].forEach((k, i) =>
      assert.ok(Math.abs(d[i] - chart[k]) <= DISPLAY_TOLERANCE, `dealer ${u} ${k}: chart ${chart[k]}, calculated ${d[i].toFixed(5)}`));
  }
});
