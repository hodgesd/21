// Betting Lab: plays many casino sessions with the round engine and compares betting rules
// on the same shoes. No DOM, like engine.js, so the page and the node tests load this file.
//
//   const rules = [LAB.flat(10), LAB.progression({ base: 10, step: 5, cap: 25 })];
//   const opts = { bankroll: 300, goal: 150, hands: 180, min: 10, strategy };
//   // Session i of every rule uses seed + i, so each rule plays the same shuffles.
//   const runs = rules.map((r) => seeds.map((seed) => LAB.session(r, { ...opts, seed })));
//   LAB.summarize(runs[0])
//
// Like the engine, nothing here is a drill answer: never pass a round to applyHand or queueHand.
(function (root) {
  "use strict";
  const BJ = typeof module === "object" && module.exports ? require("./engine.js") : root.BJ;

  // A table with a few players. The page shows this so "3 hours" means a known hand count.
  const HANDS_PER_HOUR = 60;

  // A rule is its first bet plus how the next bet follows from the last one and the round's
  // combined outcome (win, loss or push).
  function flat(bet) {
    return { label: `Flat $${bet}`, first: bet, next: () => bet };
  }

  // Raise by `step` after a winning round, up to `cap`; back to `base` after a losing one; keep
  // the bet on a push. A blackjack, a won double or a split that nets a win counts as one win.
  function progression({ base, step, cap }) {
    return {
      label: `$${base}, +$${step} a win, cap $${cap}`,
      first: base,
      next: (bet, outcome) => (outcome === "win" ? Math.min(bet + step, cap) : outcome === "loss" ? base : bet),
    };
  }

  // One sitting. Start with `bankroll` and play up to `hands` rounds. Leave early on reaching
  // bankroll + goal (goal 0 means no goal), or when what's left is under the table minimum:
  // "unable to continue this session". If the rule wants more than is left, bet what's left.
  // `staked` is the sum of opening bets; doubles and splits are extra money on top.
  function session(rule, { bankroll, goal = 0, hands, min, seed, strategy }) {
    const shoe = BJ.makeShoe({ seed });
    let bank = bankroll, want = rule.first, staked = 0, n = 0, end = null;
    while (!end) {
      if (n >= hands) { end = "hands"; break; }
      if (bank < min) { end = "broke"; break; }
      const bet = Math.min(want, bank);
      const r = BJ.playRound(shoe, { bet, bankroll: bank, strategy });
      bank += r.net; staked += bet; n++;
      want = rule.next(want, r.outcome);
      if (goal > 0 && bank >= bankroll + goal) end = "goal";
    }
    return { net: bank - bankroll, staked, hands: n, end };
  }

  // Every session counts in every number, including the ones that stopped at the goal or ran
  // out. `edge` is money lost per unit of opening bets; `edgeCI` is its 95% half-width.
  function summarize(runs) {
    const n = runs.length;
    const nets = runs.map((r) => r.net).sort((a, b) => a - b);
    const q = (p) => nets[Math.floor(p * (n - 1))];
    let net = 0, staked = 0, hands = 0;
    const ends = { goal: 0, broke: 0, hands: 0 };
    for (const r of runs) { net += r.net; staked += r.staked; hands += r.hands; ends[r.end]++; }
    const ratio = net / staked;
    // Ratio-estimator standard error: spread of each session's net around ratio × its stake.
    let ss = 0;
    for (const r of runs) ss += (r.net - ratio * r.staked) ** 2;
    const se = n > 1 ? Math.sqrt(ss / (n - 1)) / ((staked / n) * Math.sqrt(n)) : NaN;
    return {
      sessions: n,
      mean: net / n,
      median: n % 2 ? nets[(n - 1) / 2] : (nets[n / 2 - 1] + nets[n / 2]) / 2,
      p10: q(0.1), p90: q(0.9),
      goal: ends.goal / n, broke: ends.broke / n, full: ends.hands / n,
      avgHands: hands / n,
      avgBet: staked / hands,
      edge: -ratio, edgeCI: 1.96 * se,
    };
  }

  const LAB = { HANDS_PER_HOUR, flat, progression, session, summarize };
  if (typeof module === "object" && module.exports) module.exports = LAB;
  else root.LAB = LAB;
})(typeof self !== "undefined" ? self : this);
