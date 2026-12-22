// Blackjack round engine for the Table and Lab modes. No DOM, so the page, a Web Worker
// (importScripts) and node tests (require) all load this one file.
//
//   const BJ = require("./engine.js");          // or window.BJ / self.BJ in a browser
//   const shoe = BJ.makeShoe({ seed: 42 });
//   const play = BJ.basicStrategy(CHART);        // CHART is the drill's EV table in index.html
//   const r = BJ.playRound(shoe, { bet: 10, bankroll: 300, strategy: play });
//   r.net, r.outcome, r.hands, r.dealer, r.exposed
//   BJ.playRound(shoe, { ..., frames: true }).frames   // per-card snapshots for the Table to animate
//
// Hi-Lo counting: call prepareShoe before choosing a bet (it shuffles if the cut card came out,
// and returns true so the running count restarts at 0), then add hiLo() of every card in
// r.exposed after the round. trueCount(rc, shoe) gives the count a bet is sized from.
//
// Rules are fixed to the ones CHART was computed for. Offering others (stand on soft 17,
// surrender, 6:5) would quietly make the autoplay strategy wrong, so they are not options.
//
// Rounds played here are not drill answers: never pass them to applyHand or queueHand.
// The server files any hand it receives under the drill (unknown modes become "spaced"),
// so a synced round would land in the spaced-repetition chart on every device.
//
// Check the engine against a published house edge after changing it: node tools/edge.mjs
(function (root) {
  "use strict";

  const RULES = Object.freeze({
    decks: 6, h17: true, das: true, maxHands: 4, resplitAces: false, bjPays: 1.5, peek: true,
  });
  const ACTIONS = ["hit", "stand", "double", "split"];
  const UPS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10"];

  // ---------- cards ----------
  // A card is its rank, 1–13: 1 is the ace, 11–13 are J, Q, K. Ten-value cards keep their
  // rank so a pair is two cards of one rank (K,K splits; K,Q does not), as in the drill.
  const value = (r) => (r > 10 ? 10 : r);
  const upKey = (r) => UPS[value(r) - 1];

  function total(cards) {
    let t = 0, ace = false;
    for (const c of cards) { t += value(c); if (c === 1) ace = true; }
    const soft = ace && t + 10 <= 21;
    return { total: soft ? t + 10 : t, soft };
  }
  const isBlackjack = (cards) => cards.length === 2 && total(cards).total === 21;

  // ---------- shoe ----------
  // mulberry32: small, fast, seedable. The same seed always deals the same cards.
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // A shuffled shoe with a cut card at `penetration`, or a stacked shoe for tests:
  // `stack` is the exact deal order, top card first, never shuffled and never burned.
  function makeShoe({ decks = RULES.decks, penetration = 0.75, seed = 1, stack = null } = {}) {
    if (stack) return { cards: stack.slice(), pos: 0, cut: Infinity, stacked: true, rand: null, decks };
    if (!(penetration > 0 && penetration <= 0.9)) throw new Error("penetration must be in (0, 0.9]");
    const cards = [];
    for (let d = 0; d < decks; d++) for (let s = 0; s < 4; s++) for (let r = 1; r <= 13; r++) cards.push(r);
    const shoe = { cards, pos: 0, cut: Math.round(cards.length * penetration), stacked: false, rand: rng(seed), decks };
    shuffle(shoe);
    return shoe;
  }

  // Fisher-Yates, then burn the top card face down: it is gone but never seen, so a count
  // must not include it.
  function shuffle(shoe) {
    const c = shoe.cards;
    for (let i = c.length - 1; i > 0; i--) {
      const j = Math.floor(shoe.rand() * (i + 1));
      const t = c[i]; c[i] = c[j]; c[j] = t;
    }
    shoe.pos = 1;
  }

  // Shuffle now if the cut card came out last round. Returns true when it shuffled. playRound
  // calls this too, but a counter must call it before betting so the bet uses a fresh count.
  function prepareShoe(shoe) {
    if (shoe.pos < shoe.cut) return false;
    shuffle(shoe);
    return true;
  }

  function draw(shoe) {
    if (shoe.pos >= shoe.cards.length) throw new Error("shoe exhausted");
    return shoe.cards[shoe.pos++];
  }

  // ---------- strategy ----------
  // Basic-strategy autoplay: total-dependent basic strategy taken from the drill's CHART.
  // A two-card pair uses its pair row; any other hand uses the row for its total. The best
  // *legal* action wins, so "can't double" (third card, or not enough bankroll) falls back to
  // the better of hit and stand, and an unsplittable pair plays as its total. It is not
  // composition-dependent: a three-card 16 v 10 hits, as the chart says.
  // `play.ideal(cards, up)` is the chart's choice with every action allowed, so a page can say
  // why autoplay did something else ("can only double on two cards").
  const ANY = { hit: true, stand: true, double: true, split: true };
  function basicStrategy(chart) {
    const play = function (cards, up, legal) {
      const { total: t, soft } = total(cards);
      let key = null;
      if (cards.length === 2 && cards[0] === cards[1]) key = "P" + (value(cards[0]) - 1);
      else if (soft && t >= 13 && t <= 20) key = "S" + t;
      else if (!soft && t >= 5) key = "H" + Math.min(t, 19);
      // Outside the chart: hard 4, soft 12 and soft 21, plus hard 20–21 folded into H19 above.
      if (!key) return t >= 17 ? "stand" : "hit";
      const cell = chart.cells[key][upKey(up)];
      let best = null;
      for (const a of ACTIONS) if (legal[a] && cell[a] !== undefined && (best === null || cell[a] > cell[best])) best = a;
      return best;
    };
    play.ideal = (cards, up) => play(cards, up, ANY);
    return play;
  }

  // ---------- Hi-Lo ----------
  // 2–6 count +1, 7–9 count 0, tens and aces −1. A full shoe sums to 0.
  const hiLo = (r) => (r === 1 || r >= 10 ? -1 : r <= 6 ? 1 : 0);
  const countOf = (cards) => cards.reduce((s, c) => s + hiLo(c), 0);

  // True count = running count ÷ decks left, rounded down (floor: −0.5 becomes −1, 2.9 becomes 2).
  // Decks left is what a player reads off the discard tray: undealt cards (the burn card and a
  // face-down hole card count as dealt) to the nearest half deck, at least half a deck.
  function decksLeft(shoe) {
    return Math.max(0.5, Math.round((shoe.cards.length - shoe.pos) / 26) / 2);
  }
  const trueCount = (rc, shoe) => Math.floor(rc / decksLeft(shoe));

  // ---------- one round ----------
  // One seat against the dealer. `bet` is placed before the deal. `bankroll` is what the
  // player holds including that bet; a double or split is legal only if the extra stake fits,
  // so a round can never lose more than the bankroll.
  //
  // `exposed` lists every card in the order a player at the table sees it. The hole card is
  // added when the dealer turns it over (end of round, or at once on a blackjack), never at
  // the deal. The burn card is never added. If the cut card came out last round, the shoe is
  // shuffled before this one starts and `shuffled` is true, so a running count restarts.
  //
  // `outcome` is the sign of the round's combined net across all split hands: a split that
  // wins one hand and loses the other is a push. Betting progressions read this.
  //
  // Insurance is offered when the up card is an ace, before the dealer peeks. It costs half the
  // bet and pays 2:1 if the dealer has blackjack. `insure(seen)` gets the cards seen so far (the
  // player's two and the up card) and returns true to take it. Without `insure` it is never
  // taken, as basic strategy says. A taken insurance bet is in `insurance`, `net` and `wagered`.
  //
  // With `frames: true` the result also carries `frames`: a snapshot after every card that
  // goes on the table, after a split, and when the hole card turns over. Each snapshot is
  // { dealer, hands: [{ cards, bet }], active }. A card is [rank, shoe position], so a page
  // can give it a fixed suit; the face-down hole card is null; `active` is the hand being
  // played, or -1. The last frame matches the final hands and dealer cards.
  // The first frame after each strategy decision also carries `act`: { hand, action, cards,
  // legal }, with the hand's cards (ranks) and the legal actions at the moment it chose. A stand
  // deals no card, so its `act` rides on the next frame (the next hand's card, or the hole card).
  function playRound(shoe, { bet, bankroll = Infinity, strategy, insure = null, frames: wantFrames = false }) {
    if (!(bet > 0) || bet > bankroll) throw new Error("bet must be positive and within bankroll");
    const shuffled = prepareShoe(shoe);

    // `at` lists each hand's cards as shoe positions, kept alongside `cards` for the frames.
    const exposed = [];
    const deal = () => { const c = draw(shoe); exposed.push(c); return c; };
    const p1 = deal(), up = deal(), p2 = deal(), hole = draw(shoe);
    const dealer = [up, hole], dealerAt = [shoe.pos - 3, shoe.pos - 1];
    const frames = wantFrames ? [] : null;
    let holeShown = false, act = null;
    const card = (p) => [shoe.cards[p], p];
    const snap = (hs, active) => {
      if (!frames) return;
      const fr = {
        dealer: dealerAt.map((p, k) => (k === 1 && !holeShown ? null : card(p))),
        hands: hs.map((h) => ({ cards: h.at.map(card), bet: h.bet })),
        active,
      };
      if (act) { fr.act = act; act = null; }
      frames.push(fr);
    };
    if (frames) {
      // The deal, one card at a time: player, dealer up card, player, dealer hole card.
      const at0 = [shoe.pos - 4, shoe.pos - 2];
      frames.push({ dealer: [], hands: [{ cards: [card(at0[0])], bet }], active: -1 });
      frames.push({ dealer: [card(dealerAt[0])], hands: [{ cards: [card(at0[0])], bet }], active: -1 });
      frames.push({ dealer: [card(dealerAt[0])], hands: [{ cards: at0.map(card), bet }], active: -1 });
      snap([{ at: at0, bet }], -1);
    }

    // Dealer peeks under an ace or ten, so a dealer blackjack ends the round before any
    // double or split money goes out. Player blackjack pays 3:2.
    const playerBJ = isBlackjack([p1, p2]), dealerBJ = isBlackjack(dealer);
    let insurance = null;
    if (up === 1 && insure && bet * 1.5 <= bankroll && insure(exposed.slice())) {
      insurance = { bet: bet / 2, net: dealerBJ ? bet : -bet / 2 };
    }
    if (playerBJ || dealerBJ) {
      exposed.push(hole);
      holeShown = true;
      snap([{ at: [shoe.pos - 4, shoe.pos - 2], bet }], -1);
      const net = playerBJ && dealerBJ ? 0 : playerBJ ? bet * RULES.bjPays : -bet;
      const res = playerBJ && dealerBJ ? "push" : playerBJ ? "blackjack" : "lose";
      return finish([{ cards: [p1, p2], bet, doubled: false, split: false, actions: [], result: res, net }],
        dealer, exposed, shuffled, bet, frames, insurance);
    }

    const hands = [{ cards: [p1, p2], at: [shoe.pos - 4, shoe.pos - 2], bet, doubled: false, split: false, splitAces: false, actions: [] }];
    const put = (h, i) => { h.cards.push(deal()); h.at.push(shoe.pos - 1); snap(hands, i); };
    let committed = bet + (insurance ? insurance.bet : 0);
    for (let i = 0; i < hands.length; i++) {
      const h = hands[i];
      if (h.cards.length === 1) put(h, i); // second card of a split hand
      while (!h.splitAces && total(h.cards).total < 21) {
        const two = h.cards.length === 2, afford = committed + h.bet <= bankroll;
        const pair = two && h.cards[0] === h.cards[1];
        const legal = {
          hit: true, stand: true,
          double: two && afford && (!h.split || RULES.das),
          split: pair && afford && hands.length < RULES.maxHands && !(h.cards[0] === 1 && h.split && !RULES.resplitAces),
        };
        const a = strategy(h.cards, up, legal);
        if (!legal[a]) throw new Error("strategy chose an illegal action: " + a);
        if (frames) act = { hand: i, action: a, cards: h.cards.slice(), legal };
        h.actions.push(a);
        if (a === "stand") break;
        if (a === "hit") { put(h, i); continue; }
        if (a === "double") { committed += h.bet; h.bet *= 2; h.doubled = true; put(h, i); break; }
        // split: the second card starts a new hand played right after this one
        committed += h.bet;
        const aces = h.cards[0] === 1;
        hands.splice(i + 1, 0, { cards: [h.cards.pop()], at: [h.at.pop()], bet: h.bet, doubled: false, split: true, splitAces: aces, actions: [] });
        h.split = true; h.splitAces = aces;
        snap(hands, i);
        put(h, i);
      }
    }

    // The dealer turns the hole card over, then draws only if some hand is still live.
    exposed.push(hole);
    holeShown = true;
    snap(hands, -1);
    const live = hands.some((h) => total(h.cards).total <= 21);
    if (live) {
      for (;;) {
        const d = total(dealer);
        if (d.total > 17 || (d.total === 17 && !(d.soft && RULES.h17))) break;
        dealer.push(deal());
        dealerAt.push(shoe.pos - 1);
        snap(hands, -1);
      }
    }
    const dt = total(dealer).total;
    // A two-card 21 after a split is an ordinary 21: it pays 1:1, not 3:2.
    for (const h of hands) {
      const t = total(h.cards).total;
      if (t > 21) { h.result = "bust"; h.net = -h.bet; }
      else if (dt > 21 || t > dt) { h.result = "win"; h.net = h.bet; }
      else if (t < dt) { h.result = "lose"; h.net = -h.bet; }
      else { h.result = "push"; h.net = 0; }
      delete h.splitAces;
      delete h.at;
    }
    return finish(hands, dealer, exposed, shuffled, committed - (insurance ? insurance.bet : 0), frames, insurance);
  }

  function finish(hands, dealer, exposed, shuffled, wagered, frames, insurance) {
    const ins = insurance || { bet: 0, net: 0 };
    const net = hands.reduce((s, h) => s + h.net, 0) + ins.net;
    wagered += ins.bet;
    const r = {
      net, wagered, shuffled, exposed,
      outcome: net > 0 ? "win" : net < 0 ? "loss" : "push",
      hands,
      dealer: { cards: dealer, total: total(dealer).total },
    };
    if (frames) r.frames = frames;
    if (insurance) r.insurance = insurance;
    return r;
  }

  const BJ = { RULES, value, total, isBlackjack, rng, makeShoe, shuffle, prepareShoe, draw, basicStrategy,
    hiLo, countOf, decksLeft, trueCount, playRound };
  if (typeof module === "object" && module.exports) module.exports = BJ;
  else root.BJ = BJ;
})(typeof self !== "undefined" ? self : this);
