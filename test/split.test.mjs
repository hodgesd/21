// Dealing properties, checked over thousands of seeded random deals.
// The original regression: a "pair of tens" was once dealt Q,10 with Split
// enabled. Split must be offered exactly when both player cards share a rank,
// and a pair row must deal two identical ranks (Q,Q or K,K, never Q,10).
//
// Run with: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const start = html.indexOf("<script>") + "<script>".length;
const end = html.indexOf("</script>", start);
const appScript = html.slice(start, end);

// Minimal DOM stand-ins: just enough for the script to load and deal hands.
function element() {
  return {
    hidden: false, disabled: false, innerHTML: "", textContent: "", value: "",
    dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, appendChild() {}, remove() {}, select() {},
    setAttribute() {}, getAttribute: () => null,
    querySelectorAll: () => [],
  };
}
// mulberry32: a seeded stand-in for Math.random, so a failure names a seed
// that reproduces it.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function makeContext(seed) {
  const els = {};
  const store = new Map();
  const sandbox = {
    document: {
      getElementById: (id) => (els[id] = els[id] || element()),
      querySelectorAll: () => [],
      createElement: element,
      addEventListener() {},
      body: element(),
    },
    window: { addEventListener() {} },
    navigator: { userAgent: "node-test" },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    crypto: webcrypto,
    fetch: () => Promise.reject(new Error("no server in tests")),
    setTimeout: () => 0, clearTimeout() {},
    console,
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext("Math", ctx).random = seeded(seed);
  vm.runInContext(appScript, ctx);
  return { ctx, els };
}

const get = (ctx, expr) => vm.runInContext(expr, ctx);
const MODES = ["spaced", "random", "hard", "soft", "pair"];
const SEEDS = [1, 2, 3];
const DEALS = 2000; // per seed and mode: 30,000 deals in all
// Rank index as CHART uses it: 0 = ace, 1..8 = 2..9, 9 = any ten-value card.
const rankIndex = (r) => (r === "A" ? 0 : ["10", "J", "Q", "K"].includes(r) ? 9 : Number(r) - 1);

test("dealt hands satisfy the dealing invariants", () => {
  for (const seed of SEEDS) {
    const { ctx, els } = makeContext(seed);
    const rows = get(ctx, "Object.fromEntries(CHART.rows.map(r => [r.key, r]))");
    for (const mode of MODES) {
      get(ctx, `S.mode = ${JSON.stringify(mode)};`);
      for (let i = 0; i < DEALS; i++) {
        get(ctx, "deal()");
        const { row, up, cards, dealer } = get(ctx, "JSON.parse(JSON.stringify(current))");
        const [p1, p2] = cards;
        const hand = `${row} v ${up} dealt ${p1.r}${p1.suit},${p2.r}${p2.suit} (seed ${seed}, mode ${mode}, deal ${i})`;
        const type = rows[row].type;

        // Split is offered exactly when the two cards share a rank.
        assert.equal(els.aSplit.disabled, p1.r !== p2.r, `Split ${els.aSplit.disabled ? "not offered" : "offered"}: ${hand}`);
        // Only pair rows deal two of a rank, and they always do.
        assert.equal(type === "pair", p1.r === p2.r, `Row type ${type} does not match the ranks: ${hand}`);

        // The cards are one of the row's compositions, and the dealer shows the column's card.
        const dealt = [rankIndex(p1.r), rankIndex(p2.r)].sort((a, b) => a - b).join();
        assert.ok(rows[row].comps.some((c) => [...c].sort((a, b) => a - b).join() === dealt), `Cards don't make ${row}: ${hand}`);
        assert.equal(rankIndex(dealer.r), up === "A" ? 0 : up === "10" ? 9 : Number(up) - 1, `Dealer card ${dealer.r} is not a ${up}: ${hand}`);
        if (mode !== "spaced" && mode !== "random") assert.equal(type, mode, `${mode} drill dealt a ${type} hand: ${hand}`);

        // Each card looks like a real card, and a pair never shows the same card twice.
        for (const c of [p1, p2, dealer]) {
          assert.ok(["♠", "♥", "♦", "♣"].includes(c.suit), `Bad suit ${c.suit}: ${hand}`);
          assert.equal(c.red, c.suit === "♥" || c.suit === "♦", `Suit colour wrong on ${c.r}${c.suit}: ${hand}`);
        }
        if (type === "pair") assert.notEqual(p1.suit, p2.suit, `Pair dealt the identical card twice: ${hand}`);
      }
    }
  }
});

test("a pair of tens always shows two identical faces", () => {
  const { ctx } = makeContext(4);
  get(ctx, 'S.mode = "pair";');
  const faces = new Set();
  let tenPairs = 0;
  for (let i = 0; i < 3000; i++) {
    get(ctx, "deal()");
    const { row, r1, r2 } = get(ctx,
      "({ row: current.row, r1: current.cards[0].r, r2: current.cards[1].r })");
    if (row !== "P9") continue;
    tenPairs++;
    faces.add(r1);
    assert.equal(r1, r2, `Ten-pair dealt ${r1},${r2}; must be the same face`);
  }
  assert.ok(tenPairs >= 50, `only saw ${tenPairs} ten-pair deals; expected at least 50`);
  assert.equal(faces.size, 4, `ten-pairs only used faces ${[...faces]}`);
});
