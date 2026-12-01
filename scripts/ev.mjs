// Independent blackjack EV calculator. test/strategy.test.mjs uses it to prove
// the chart baked into index.html; the chart's split EVs were generated from it.
// Plain JS, no dependencies.
//
// Deck model: a 6-deck shoe with exact card removal. Every probability comes
// from the shoe minus the cards already seen in this hand: the player's cards
// (including hits), the dealer upcard, and the dealer's own draws. That is the
// README's "exact shoe after the three visible cards are removed", carried
// through the rest of the hand. Ranks are indexed 0 = ace, 1..8 = 2..9,
// 9 = any ten-value card.
//
// Rules (CHART.rules): dealer hits soft 17, peeks for blackjack, double any
// two cards, double after split, split to 4 hands, aces split once and get one
// card each, no surrender.
//
// EVs are per unit bet, conditioned on the dealer not having blackjack: with
// peek, a dealer blackjack costs one unit whatever the player would have done,
// so it never changes the decision.

// Same shape as CHART.rules, so the test can check the two agree. Surrender
// isn't modelled; the rules say there is none.
export const RULES = { decks: 6, h17: true, das: true, surrender: false, resplitTo: 4, resplitAces: false };

const val = (i) => i + 1; // ace counted as 1; a soft total adds 10
const total = (hard, ace) => (ace && hard + 10 <= 21 ? hard + 10 : hard);
// Card counts by rank for the full shoe minus the given cards.
export function shoeWithout(...cards) {
  const counts = Array.from({ length: 10 }, (_, i) => (i === 9 ? 16 : 4) * RULES.decks);
  for (const c of cards) counts[c]--;
  return counts;
}
const sum = (a) => a.reduce((x, y) => x + y, 0);

// Every way the dealer can finish from an upcard, as multisets of drawn cards
// (hole card included), built once per upcard. A multiset's probability from a
// given shoe is ways * prod(counts[r] falling k_r) / (n falling cards), where
// `ways` counts the orders it can be drawn in without the dealer stopping
// early. Stored flat for speed: finish i has slot[i] (0..4 = final 17..21,
// 5 = bust), ways[i], cards[i], and factor indices r * FF + k_r in
// idx[off[i] .. off[i + 1]).
const FF = 17; // a dealer draws at most 16 cards of one rank (aces from an ace up)
const finishes = Array.from({ length: 10 }, (_, up) => {
  let level = new Map([["", { k: Array(10).fill(0), hard: val(up), ace: up === 0, ways: 1 }]]);
  const done = new Map();
  for (let cards = 1; level.size; cards++) {
    const next = new Map();
    for (const s of level.values()) {
      for (let c = 0; c < 10; c++) {
        const k = s.k.slice(); k[c]++;
        const hard = s.hard + val(c), ace = s.ace || c === 0, t = total(hard, ace);
        const soft = ace && hard + 10 <= 21;
        const stops = t > 17 || (t === 17 && !(soft && RULES.h17));
        const into = stops ? done : next;
        const key = k.join(",");
        if (into.has(key)) into.get(key).ways += s.ways;
        else into.set(key, { k, hard, ace, ways: s.ways, cards, slot: t > 21 ? 5 : t - 17 });
      }
    }
    level = next;
  }
  const list = [...done.values()];
  const idx = [], off = [0];
  for (const f of list) { f.k.forEach((k, r) => { if (k) idx.push(r * FF + k); }); off.push(idx.length); }
  return {
    slot: Int8Array.from(list, (f) => f.slot), ways: Float64Array.from(list, (f) => f.ways),
    cards: Int8Array.from(list, (f) => f.cards), idx: Int16Array.from(idx), off: Int32Array.from(off),
  };
});

// Dealer final-total distribution [p17, p18, p19, p20, p21, bust] for upcard
// `up`, drawing from `counts` (upcard already removed), given no blackjack.
const dealerCache = Array.from({ length: 10 }, () => new Map());
export function dealerDist(counts, up) {
  const cacheKey = counts.join(",");
  const cached = dealerCache[up].get(cacheKey);
  if (cached) return cached;
  const n = sum(counts);
  const ff = new Float64Array(10 * FF); // ff[r * FF + k] = counts[r] falling k
  for (let r = 0; r < 10; r++) { ff[r * FF] = 1; for (let k = 1; k < FF; k++) ff[r * FF + k] = ff[r * FF + k - 1] * Math.max(counts[r] - k + 1, 0); }
  const ffn = [1]; for (let k = 1; k < 24; k++) ffn.push(ffn[k - 1] * (n - k + 1));
  const { slot, ways, cards, idx, off } = finishes[up];
  const out = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < slot.length; i++) {
    let pr = ways[i] / ffn[cards[i]];
    for (let j = off[i]; j < off[i + 1]; j++) pr *= ff[idx[j]];
    out[slot[i]] += pr;
  }
  // Peek: an ace up with a ten underneath (or a ten up with an ace) is a
  // dealer blackjack, settled before the player acts. Drop it and renormalize.
  const banned = up === 0 ? 9 : up === 9 ? 0 : -1;
  if (banned >= 0) {
    const bj = counts[banned] / n;
    out[4] -= bj;
    for (let k = 0; k < 6; k++) out[k] /= 1 - bj;
  }
  dealerCache[up].set(cacheKey, out);
  return out;
}

// EV of standing on total t against a dealer drawing from `counts`.
function standEV(t, counts, up) {
  if (t > 21) return -1;
  const d = dealerDist(counts, up);
  let ev = d[5];
  for (let k = 0; k < 5; k++) ev += d[k] * Math.sign(t - (17 + k));
  return ev;
}

// Hit once, then keep choosing the better of hit and stand (no double after a
// hit). `counts` is the shoe minus every card seen so far.
const hitCache = new Map();
function hitEV(hard, ace, counts, up) {
  // The hand is keyed with the shoe: after a split, the same shoe can sit
  // behind different hands.
  const key = `${counts.join(",")}|${up}|${hard}|${ace}`;
  if (hitCache.has(key)) return hitCache.get(key);
  const n = sum(counts);
  let ev = 0;
  for (let c = 0; c < 10; c++) {
    if (!counts[c]) continue;
    const next = counts.slice(); next[c]--;
    const h = hard + val(c), a = ace || c === 0, t = total(h, a);
    ev += (counts[c] / n) * (t > 21 ? -1 : Math.max(standEV(t, next, up), hitEV(h, a, next, up)));
  }
  hitCache.set(key, ev);
  return ev;
}

function doubleEV(hard, ace, counts, up) {
  const n = sum(counts);
  let ev = 0;
  for (let c = 0; c < 10; c++) {
    if (!counts[c]) continue;
    const next = counts.slice(); next[c]--;
    ev += (counts[c] / n) * 2 * standEV(total(hard + val(c), ace || c === 0), next, up);
  }
  return ev;
}

// EV of every action for player cards c1, c2 (rank indices) against upcard
// `up`. Returns { stand, hit, double, bust, split? } shaped like a CHART cell;
// `bust` is the chance one more card busts the hand.
export function handEVs(c1, c2, up) {
  const counts = shoeWithout(c1, c2, up);
  const hard = val(c1) + val(c2), ace = c1 === 0 || c2 === 0;
  const out = {
    stand: standEV(total(hard, ace), counts, up),
    hit: hitEV(hard, ace, counts, up),
    double: doubleEV(hard, ace, counts, up),
    bust: 0,
  };
  const n = sum(counts);
  for (let c = 0; c < 10; c++) if (hard + val(c) > 21) out.bust += counts[c] / n;
  if (c1 === c2) out.split = splitEV(c1, counts, up);
  return out;
}

// Splitting is the one place this is not exact. Each split hand is valued from
// the shoe minus both pair cards, the upcard and that hand's own draws; the
// cards dealt to the other split hands are ignored (the usual approximation; a
// 1M-hand simulation of 12 pair cells agreed within 0.004). Resplitting is the
// player's choice: a second card of the same rank is resplit only when that
// beats playing the pair. (The chart's first split EVs always resplit, which
// undervalued 10,10 by up to 0.54.)
function splitEV(c, counts, up) {
  const n = sum(counts);
  const play = (x) => {
    const next = counts.slice(); next[x]--;
    const hard = val(c) + val(x), ace = c === 0 || x === 0;
    if (c === 0) return standEV(total(hard, ace), next, up); // split aces: one card, no resplit
    return Math.max(standEV(total(hard, ace), next, up), hitEV(hard, ace, next, up),
      RULES.das ? doubleEV(hard, ace, next, up) : -Infinity);
  };
  const q = counts[c] / n;
  let nonPair = 0; // EV of one split hand times the chance its second card is not another c
  for (let x = 0; x < 10; x++) if (x !== c && counts[x]) nonPair += (counts[x] / n) * play(x);
  const pairEV = play(c);
  const maxHands = c === 0 && !RULES.resplitAces ? 2 : RULES.resplitTo;
  // value(pending, hands): total EV of `pending` hands still waiting for their
  // second card, with `hands` on the table.
  const memo = new Map();
  const value = (pending, hands) => {
    if (pending === 0) return 0;
    const key = pending * 16 + hands;
    if (memo.has(key)) return memo.get(key);
    const rest = value(pending - 1, hands);
    const keep = pairEV + rest;
    const resplit = hands < maxHands ? value(pending + 1, hands + 1) : -Infinity;
    const v = nonPair + (1 - q) * rest + q * Math.max(keep, resplit);
    memo.set(key, v);
    return v;
  };
  return value(2, 2);
}
