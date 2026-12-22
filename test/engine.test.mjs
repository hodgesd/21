// Round engine tests: stacked shoes pin down dealing, payouts and split rules; seeded shoes
// check card conservation, determinism and the bankroll limit over many rounds.
//
// Run with: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const BJ = createRequire(import.meta.url)("../engine.js");

// The drill's EV table, read straight from the page so the engine never drifts from it.
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const line = html.split("\n").find((l) => l.startsWith("const CHART = "));
const CHART = JSON.parse(line.slice("const CHART = ".length).replace(/;\s*$/, ""));
const play = BJ.basicStrategy(CHART);

const A = 1, Q = 12, K = 13;
const round = (stack, opts = {}) =>
  BJ.playRound(BJ.makeShoe({ stack }), { bet: 10, strategy: play, ...opts });

// ---------- strategy ----------

// Published total-dependent basic strategy for 4–8 decks, dealer hits soft 17, double after
// split, no surrender, e.g. https://www.blackjackapprenticeship.com/wp-content/uploads/2024/09/H17-Basic-Strategy.pdf
// Columns are dealer 2,3,4,5,6,7,8,9,10,A. H hit, S stand, D double, P split.
const PUBLISHED = {
  hard: { 5: "HHHHHHHHHH", 6: "HHHHHHHHHH", 7: "HHHHHHHHHH", 8: "HHHHHHHHHH", 9: "HDDDDHHHHH",
    10: "DDDDDDDDHH", 11: "DDDDDDDDDD", 12: "HHSSSHHHHH", 13: "SSSSSHHHHH", 14: "SSSSSHHHHH",
    15: "SSSSSHHHHH", 16: "SSSSSHHHHH", 17: "SSSSSSSSSS", 18: "SSSSSSSSSS", 19: "SSSSSSSSSS", 20: "SSSSSSSSSS" },
  soft: { 13: "HHHDDHHHHH", 14: "HHHDDHHHHH", 15: "HHDDDHHHHH", 16: "HHDDDHHHHH", 17: "HDDDDHHHHH",
    18: "DDDDDSSHHH", 19: "SSSSDSSSSS", 20: "SSSSSSSSSS" },
  pair: { 1: "PPPPPPPPPP", 2: "PPPPPPHHHH", 3: "PPPPPPHHHH", 4: "HHHPPHHHHH", 5: "DDDDDDDDHH",
    6: "PPPPPHHHHH", 7: "PPPPPPHHHH", 8: "PPPPPPPPPP", 9: "PPPPPSPPSS", 10: "SSSSSSSSSS" },
};
const UPS = [2, 3, 4, 5, 6, 7, 8, 9, 10, A];
const LETTER = { hit: "H", stand: "S", double: "D", split: "P" };
const ALL = { hit: true, stand: true, double: true, split: true };

test("autoplay matches the published chart for every two-card hand", () => {
  const misses = [];
  for (let a = 1; a <= 13; a++) for (let b = a; b <= 13; b++) {
    const cards = [a, b], { total: t, soft } = BJ.total(cards);
    if (t === 21) continue; // blackjack: no decision
    const row = a === b ? PUBLISHED.pair[BJ.value(a)] : soft ? PUBLISHED.soft[t] : PUBLISHED.hard[t];
    if (!row) continue; // two-card totals the chart doesn't list, such as hard 4 from a non-pair
    UPS.forEach((up, i) => {
      const legal = { ...ALL, split: a === b };
      const got = LETTER[play(cards, up, legal)];
      if (got !== row[i]) misses.push(`${cards} v ${up}: chart ${row[i]}, autoplay ${got}`);
    });
  }
  assert.deepEqual(misses, []);
});

test("when it can't double it takes the better of hit and stand", () => {
  const noDouble = { hit: true, stand: true, double: false, split: false };
  assert.equal(play([2, 4, 5], A, noDouble), "hit"); // three-card 11 v A
  assert.equal(play([A, 2, 5], 3, noDouble), "stand"); // soft 18 v 3
  assert.equal(play([A, 2, 5], 9, noDouble), "hit"); // soft 18 v 9
  assert.equal(play([A, 7], 4, noDouble), "stand"); // A,7 v 4 with no money to double
  assert.equal(play([A, 8], 6, noDouble), "stand"); // A,8 v 6
  assert.equal(play([8, 8], 10, noDouble), "hit"); // unsplittable 8,8 plays as 16
  assert.equal(play([6, 4, 6], 10, noDouble), "hit"); // three-card 16 v 10: total-dependent, hits
  assert.equal(play([10, 6, 5], 5, noDouble), "stand"); // hard 21 from three cards
});

// ---------- dealing and payouts (stacked shoes, top card first: p1, up, p2, hole, ...) ----------

test("blackjack pays 3:2; dealer blackjack wins before any action; both is a push", () => {
  let r = round([A, 9, K, 8]);
  assert.equal(r.net, 15);
  r = round([10, A, 9, K]);
  assert.equal(r.net, -10);
  assert.deepEqual(r.hands[0].actions, []);
  assert.deepEqual(r.exposed, [10, A, 9, K]); // hole card shown once the dealer has blackjack
  r = round([A, A, Q, K]);
  assert.equal(r.net, 0);
  assert.equal(r.outcome, "push");
});

test("dealer hits soft 17", () => {
  const r = round([10, A, 9, 6, 4]); // 19 v A,6: dealer draws to A,6,4 = 21
  assert.deepEqual(r.dealer.cards, [A, 6, 4]);
  assert.equal(r.net, -10);
});

test("dealer doesn't draw when every hand has busted, but still shows the hole card", () => {
  const r = round([10, 10, 6, 6, K]); // 16 v 10 hits, busts
  assert.deepEqual(r.dealer.cards, [10, 6]);
  assert.equal(r.hands[0].result, "bust");
  assert.deepEqual(r.exposed, [10, 10, 6, K, 6]);
});

test("split aces get one card each, can't resplit, and A,10 after a split pays 1:1", () => {
  const r = round([A, 6, A, 10, A, K, 10]); // A,A v 6 (dealer 16), hands get A and K, dealer busts
  assert.equal(r.hands.length, 2);
  assert.deepEqual(r.hands.map((h) => h.cards), [[A, A], [A, K]]);
  assert.deepEqual(r.hands.map((h) => h.actions), [["split"], []]);
  assert.equal(r.hands[1].net, 10); // 21, not blackjack
  assert.equal(r.net, 20);
});

test("pairs resplit up to four hands", () => {
  const r = round([8, 6, 8, 10, 8, 8, 8, 10, 10, 10, 10]);
  assert.equal(r.hands.length, 4);
  assert.deepEqual(r.hands[0].cards, [8, 8]); // fourth 8 can't split again: 16 v 6 stands
  assert.equal(r.wagered, 40);
  assert.equal(r.net, 40); // dealer 16 draws a 10
});

test("double after split", () => {
  const r = round([8, 6, 8, 10, 3, 10, 10, 10]); // 8,3 doubles to 21, other hand 18, dealer busts
  assert.equal(r.hands[0].doubled, true);
  assert.equal(r.wagered, 30);
  assert.equal(r.net, 30);
});

test("a split round that wins one hand and loses the other is a push", () => {
  // 8,8 v 7 (dealer 17): 8,10 = 18 wins; 8,6 hits a 10 and busts.
  const r = round([8, 7, 8, 10, 10, 6, 10]);
  assert.deepEqual(r.hands.map((h) => h.result), ["win", "bust"]);
  assert.equal(r.net, 0);
  assert.equal(r.outcome, "push");
});

test("doubles and splits need the money: no split with only the bet in hand", () => {
  const r = round([8, 6, 8, 10, 10], { bankroll: 10 }); // 8,8 v 6 can't split, so 16 stands
  assert.equal(r.hands.length, 1);
  assert.deepEqual(r.hands[0].actions, ["stand"]);
  const s = round([8, 6, 8, 10, 8, 8, 10], { bankroll: 20 }); // one split, then no more
  assert.equal(s.hands.length, 2);
  assert.equal(s.wagered, 20);
});

// ---------- seeded shoes ----------

test("every card dealt is accounted for, the burn card is never exposed, the shoe stays whole", () => {
  const shoe = BJ.makeShoe({ seed: 7 });
  assert.equal(shoe.cards.length, 312);
  let shuffles = 0;
  for (let i = 0; i < 20000; i++) {
    const before = shoe.pos;
    const r = BJ.playRound(shoe, { bet: 1, strategy: play });
    if (r.shuffled) shuffles++;
    const drawn = r.shuffled ? shoe.pos - 1 : shoe.pos - before; // after a shuffle, card 0 is the burn
    const onTable = r.hands.flatMap((h) => h.cards).concat(r.dealer.cards);
    assert.equal(r.exposed.length, drawn);
    assert.deepEqual([...r.exposed].sort((x, y) => x - y), onTable.sort((x, y) => x - y));
  }
  assert.ok(shuffles > 100, "the cut card should come out regularly");
  const counts = new Map();
  for (const c of shoe.cards) counts.set(c, (counts.get(c) || 0) + 1);
  assert.deepEqual([...counts.values()], Array(13).fill(24));
});

test("same seed deals the same cards whatever the bet, so betting rules can share one deal", () => {
  const run = (bet) => {
    const shoe = BJ.makeShoe({ seed: 99 });
    return Array.from({ length: 2000 }, () => BJ.playRound(shoe, { bet, strategy: play }));
  };
  const one = run(1), ten = run(10);
  for (let i = 0; i < one.length; i++) {
    assert.deepEqual(ten[i].exposed, one[i].exposed);
    assert.equal(ten[i].net, one[i].net * 10);
  }
});

test("a round never loses more than the bankroll", () => {
  const shoe = BJ.makeShoe({ seed: 3 });
  for (let i = 0; i < 50000; i++) {
    const r = BJ.playRound(shoe, { bet: 10, bankroll: 20, strategy: play });
    assert.ok(r.wagered <= 20 && r.net >= -20, `round ${i} risked ${r.wagered}`);
  }
});

// ---------- frames (for the Table to animate) ----------

const ranks = (cards) => cards.map((c) => c[0]);

test("frames never change the round, and the last frame is the final table", () => {
  const a = BJ.makeShoe({ seed: 11 }), b = BJ.makeShoe({ seed: 11 });
  for (let i = 0; i < 5000; i++) {
    const r = BJ.playRound(a, { bet: 10, strategy: play });
    const f = BJ.playRound(b, { bet: 10, strategy: play, frames: true });
    assert.equal(f.net, r.net);
    assert.deepEqual(f.exposed, r.exposed);
    const last = f.frames.at(-1);
    assert.deepEqual(ranks(last.dealer), f.dealer.cards);
    assert.deepEqual(last.hands.map((h) => ranks(h.cards)), f.hands.map((h) => h.cards));
    assert.deepEqual(last.hands.map((h) => h.bet), f.hands.map((h) => h.bet));
    // The hole card stays face down until the dealer turns it over.
    const shown = f.frames.findIndex((fr) => fr.dealer.length >= 2 && fr.dealer[1] !== null);
    assert.ok(f.frames.slice(3, shown).every((fr) => fr.dealer[1] === null));
    // A card keeps its shoe position from frame to frame, so its suit never changes.
    for (const fr of f.frames) for (const c of [...fr.dealer, ...fr.hands.flatMap((h) => h.cards)]) {
      if (c) assert.equal(b.cards[c[1]], c[0]);
    }
  }
});

test("a split shows both one-card hands before the next card", () => {
  const r = round([8, 7, 8, 10, 10, 6, 10], { frames: true });
  const i = r.frames.findIndex((fr) => fr.hands.length === 2);
  assert.deepEqual(r.frames[i].hands.map((h) => ranks(h.cards)), [[8], [8]]);
  assert.equal(r.frames[i].active, 0);
  assert.deepEqual(ranks(r.frames[i + 1].hands[0].cards), [8, 10]);
});

test("frames record every decision once, in order, with the cards it was made on", () => {
  const shoe = BJ.makeShoe({ seed: 21 });
  for (let n = 0; n < 3000; n++) {
    const r = BJ.playRound(shoe, { bet: 10, strategy: play, frames: true });
    const acts = r.frames.filter((fr) => fr.act).map((fr) => fr.act);
    // Hands are played in order, so their actions in order are the round's decisions.
    assert.deepEqual(acts.map((a) => a.action), r.hands.flatMap((h) => h.actions));
    for (const a of acts) assert.equal(play(a.cards, r.dealer.cards[0], a.legal), a.action);
  }
  // A stand deals no card, so it shows on the next frame: here, the hole card turning over.
  const s = round([10, 6, 8, 10, 10], { frames: true });
  const k = s.frames.findIndex((fr) => fr.act);
  assert.deepEqual(s.frames[k].act.cards, [10, 8]);
  assert.equal(s.frames[k].act.action, "stand");
  assert.notEqual(s.frames[k].dealer[1], null);
});

test("ideal is the chart's play with every action allowed", () => {
  assert.equal(play.ideal([A, 2, 3], 6), "double"); // soft 16 v 6 doubles on two cards…
  assert.equal(play([A, 2, 3], 6, { hit: true, stand: true, double: false, split: false }), "hit"); // …hits on three
  assert.equal(play.ideal([8, 8], 10), "split");
});

// ---------- Hi-Lo and insurance ----------

test("Hi-Lo: 2–6 +1, 7–9 0, tens and aces −1, and a full shoe sums to 0", () => {
  assert.deepEqual([1, 2, 6, 7, 9, 10, 11, 13].map(BJ.hiLo), [-1, 1, 1, 0, 0, -1, -1, -1]);
  const shoe = BJ.makeShoe({ seed: 5 });
  assert.equal(BJ.countOf(shoe.cards), 0);
});

test("true count divides by decks left to the nearest half deck, then rounds down", () => {
  const shoe = BJ.makeShoe({ seed: 5 });
  shoe.pos = 312 - 130;                // 2.5 decks left
  assert.equal(BJ.decksLeft(shoe), 2.5);
  assert.equal(BJ.trueCount(5, shoe), 2);
  assert.equal(BJ.trueCount(-1, shoe), -1);
  assert.equal(BJ.trueCount(0, shoe), 0);
  shoe.pos = 312 - 10;                 // never less than half a deck
  assert.equal(BJ.decksLeft(shoe), 0.5);
  assert.equal(BJ.trueCount(3, shoe), 6);
});

test("prepareShoe shuffles before the bet, so the round itself reports no shuffle", () => {
  const shoe = BJ.makeShoe({ seed: 8 });
  assert.equal(BJ.prepareShoe(shoe), false);
  shoe.pos = shoe.cut;
  assert.equal(BJ.prepareShoe(shoe), true);
  assert.equal(shoe.pos, 1);
  assert.equal(BJ.playRound(shoe, { bet: 10, strategy: play }).shuffled, false);
});

test("insurance pays 2:1 on a dealer blackjack and costs half the bet otherwise", () => {
  let seen = null;
  const insure = (s) => { seen = s; return true; };
  // 10,7 against A,K: the main bet loses, insurance wins 2:1 on $5.
  const bj = round([10, A, 7, K], { insure });
  assert.deepEqual(seen, [10, A, 7]);
  assert.deepEqual(bj.insurance, { bet: 5, net: 10 });
  assert.equal(bj.net, 0);
  assert.equal(bj.wagered, 15);
  // 10,7 against A,5: insurance is lost, the dealer busts, the hand wins.
  const no = round([10, A, 7, 5, 10, 10], { insure });
  assert.deepEqual(no.insurance, { bet: 5, net: -5 });
  assert.equal(no.net, 5);
  // A blackjack against an ace with insurance taken is even money either way.
  assert.equal(round([A, A, K, 5], { insure }).net, 10);
});

test("insurance is only offered under an ace and only if the bankroll covers it", () => {
  let asked = 0;
  const insure = () => { asked++; return true; };
  round([10, 9, 7, 5, 10, 10], { insure });
  assert.equal(asked, 0);
  const r = round([10, A, 7, K], { insure, bankroll: 14 });
  assert.equal(asked, 0);
  assert.equal(r.insurance, undefined);
  assert.equal(r.net, -10);
});
