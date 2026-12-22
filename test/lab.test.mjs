// Betting Lab tests: the progression rule, how a session ends, the shared deal, the summary,
// and that running the Lab from the page never touches drill progress or the hand log.
//
// Run with: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

const require = createRequire(import.meta.url);
const BJ = require("../engine.js");
const LAB = require("../lab.js");

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const line = html.split("\n").find((l) => l.startsWith("const CHART = "));
const CHART = JSON.parse(line.slice("const CHART = ".length).replace(/;\s*$/, ""));
const strategy = BJ.basicStrategy(CHART);

test("progression raises $5 a win up to the cap, keeps the bet on a push, resets on a loss", () => {
  const p = LAB.progression({ base: 10, step: 5, cap: 25 });
  let bet = p.first;
  const seen = [bet];
  for (const o of ["win", "win", "win", "win", "push", "loss", "push", "win"]) seen.push((bet = p.next(bet, o)));
  assert.deepEqual(seen, [10, 15, 20, 25, 25, 25, 10, 10, 15]);
  const f = LAB.flat(10);
  assert.equal(f.next(10, "win"), 10);
});

test("a session ends at the hand limit, at the win goal, or when under the minimum is left", () => {
  const opts = { bankroll: 100, goal: 50, hands: 60, min: 10, strategy };
  const ends = { goal: 0, broke: 0, hands: 0 };
  for (let seed = 1; seed <= 300; seed++) {
    const r = LAB.session(LAB.progression({ base: 10, step: 5, cap: 25 }), { ...opts, seed });
    ends[r.end]++;
    if (r.end === "goal") assert.ok(r.net >= 50);
    if (r.end === "broke") assert.ok(100 + r.net < 10 && r.net >= -100);
    if (r.end === "hands") assert.equal(r.hands, 60);
    assert.ok(r.hands <= 60);
  }
  for (const k in ends) assert.ok(ends[k] > 0, `no session ended by ${k}`);
});

test("every rule plays the same shoes: $20 flat is exactly twice $10 flat", () => {
  const opts = { bankroll: 1e9, hands: 200, min: 1, strategy };
  for (let seed = 1; seed <= 50; seed++) {
    const a = LAB.session(LAB.flat(10), { ...opts, seed });
    const b = LAB.session(LAB.flat(20), { ...opts, seed });
    assert.equal(b.net, 2 * a.net);
  }
});

test("summary counts every session", () => {
  const runs = [
    { net: -100, staked: 400, hands: 40, end: "broke" },
    { net: 50, staked: 300, hands: 30, end: "goal" },
    { net: -10, staked: 600, hands: 60, end: "hands" },
    { net: 20, staked: 600, hands: 60, end: "hands" },
  ];
  const s = LAB.summarize(runs);
  assert.equal(s.sessions, 4);
  assert.equal(s.mean, -10);
  assert.equal(s.median, 5);
  assert.equal(s.goal + s.broke + s.full, 1);
  assert.equal(s.avgBet, 10);
  assert.equal(s.edge, 40 / 1900);
});

// The page's script under a stub DOM, with the engine and Lab loaded as the page loads them.
// By default setTimeout runs at once, so a 1× round plays straight through. With
// { manualTimers: true } timers wait in a queue until `tick()` runs the next due one, so tests
// can act between a round and Auto's next deal.
function loadPage({ manualTimers = false } = {}) {
  const appStart = html.indexOf("<script>") + "<script>".length;
  const appScript = html.slice(appStart, html.indexOf("</script>", appStart));
  const els = {};
  const element = () => ({
    hidden: false, disabled: false, innerHTML: "", textContent: "", value: "", dataset: {}, style: {},
    classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, appendChild() {}, remove() {},
    select() {}, setAttribute() {}, getAttribute: () => null, querySelectorAll: () => [],
  });
  const store = new Map();
  const queue = [];
  let now = 0, lastId = 0;
  const ctx = vm.createContext({
    BJ, LAB,
    document: { getElementById: (id) => (els[id] = els[id] || element()), querySelectorAll: () => [],
      createElement: element, addEventListener() {}, body: element() },
    window: { addEventListener() {} },
    navigator: { userAgent: "node-test" },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    crypto: webcrypto,
    fetch: () => Promise.reject(new Error("no server in tests")),
    setTimeout: manualTimers ? (fn, ms = 0) => { queue.push({ fn, due: now + ms, id: ++lastId }); return lastId; } : (fn) => { fn(); return 0; },
    clearTimeout: (id) => { const i = queue.findIndex((t) => t.id === id); if (i >= 0) queue.splice(i, 1); },
    console,
  });
  vm.runInContext(appScript, ctx);
  // Run the earliest pending timer; false when none is left.
  const tick = () => {
    if (!queue.length) return false;
    queue.sort((a, b) => a.due - b.due || a.id - b.id);
    const t = queue.shift(); now = t.due; t.fn();
    return true;
  };
  return { els, store, run: (code) => vm.runInContext(code, ctx), tick, pending: () => queue.length };
}
const drillUntouched = (run) => assert.equal(run("OUTBOX.length + S.lifetime.seen + S.n"), 0);

test("running the Lab from the page fills the table and logs no drill hands", () => {
  const { els, store, run } = loadPage();
  run("labForm()");
  els.labRuns.value = "200";
  els.labHours.value = "1";
  run("labRun()");
  const out = els.labOut.innerHTML;
  assert.match(out, /Flat \$10/);
  assert.match(out, /\$10, \+\$5 a win, cap \$25/);
  assert.match(out, /Unable to continue this session/);
  assert.match(out, /Played all 60 hands/);
  drillUntouched(run);
  assert.equal(JSON.parse(store.get("bjdrill.lab")).runs, 200);
});

test("the Table steps card by card, keeps the bankroll honest and logs no drill hands", () => {
  const { els, run } = loadPage();
  run('tableOpen(); T.speed = "step"; T.betMode = "prog";');
  const start = run("T.bank");
  let presses = 0;
  while (run("T.rounds") < 300 && run("tableCanDeal() || !!T.round")) {
    const before = run("T.round ? T.round.i : -1");
    const bet = run("T.round ? null : tableBet()");
    if (bet !== null) assert.equal(bet, run("Math.min(T.want, T.bank)"));
    run("tablePress()");
    presses++;
    if (before >= 0 && run("!!T.round")) assert.equal(run("T.round.i"), before + 1);
    assert.equal(run("T.bank"), start + run("T.net"));
    assert.ok(run("T.bank") >= 0);
  }
  assert.ok(presses > 3 * run("T.rounds"), "step mode should take several taps per round");
  assert.match(els.tHands.innerHTML, /class="thand/);
  drillUntouched(run);
  // At 1× a round plays through on its own; under the table minimum nothing deals.
  run('tableNew(); T.speed = "1"; tablePress();');
  assert.equal(run("T.rounds"), 1);
  assert.equal(run("T.round"), null);
  run("T.bank = 5; tablePress();");
  assert.equal(run("T.rounds"), 1);
  assert.match(els.tBetNote.textContent, /unable to continue/);
});

// ---------- Hi-Lo counting ----------

test("the Hi-Lo ramp bets 1, 2, 4 and 8 units by true count", () => {
  const r = LAB.hiLoRamp(10);
  assert.deepEqual([-3, 0, 1, 2, 3, 4, 7].map(r.byCount), [10, 10, 10, 20, 40, 80, 80]);
});

test("a counting session bets above the minimum only some of the time", () => {
  const runs = [];
  for (let seed = 1; seed <= 200; seed++) runs.push(LAB.session(LAB.hiLoRamp(10), { bankroll: 1e9, hands: 300, min: 10, seed, strategy }));
  const s = LAB.summarize(runs);
  assert.ok(s.avgBet > 11 && s.avgBet < 30, `average bet ${s.avgBet}`);
});

test("the Table keeps the running count of every card seen, restarting at each shuffle", () => {
  const { run } = loadPage();
  run('TC.checks = false; tableOpen(); T.speed = "1"; T.betMode = "count"; T.bank = 1e9;');
  let shuffles = 0;
  for (let i = 0; i < 600; i++) {
    const fresh = run("T.shoe.pos >= T.shoe.cut");
    const rc0 = fresh ? 0 : run("T.rc");
    const bet = run("tableBet()");
    run("T.speed = 'step'; tablePress();");
    const exposed = run("T.round.r.exposed");
    assert.equal(run("T.round.r.hands[0].bet / (T.round.r.hands[0].doubled ? 2 : 1)"), bet);
    run("T.speed = '1'; tablePress();");
    assert.equal(run("T.rc"), rc0 + BJ.countOf(exposed));
    if (fresh) shuffles++;
  }
  assert.ok(shuffles >= 5, `only ${shuffles} shuffles in 600 rounds`);
});

test("count checks score the answer, and showing the count drops an open check", () => {
  const { run, store } = loadPage();
  run('Math.random = () => 0; TC.checks = true; TC.show = false; tableOpen(); T.speed = "1"; tablePress();');
  assert.ok(run("!!T.quiz"));
  const answer = run("T.quiz.answer");
  assert.equal(answer, run("T.rc"));
  // Arrays made inside the page are from another realm: compare them as JSON.
  const state = () => JSON.parse(run("JSON.stringify([TC.asked, TC.right, !!T.quiz])"));
  run(`T.quizVal = ${answer}; tablePress();`);
  assert.deepEqual(state(), [1, 1, false]);
  run("tablePress();");                                  // next round, another check
  run(`T.quizVal = T.quiz.answer + 1; tablePress();`);
  assert.deepEqual(state(), [2, 1, false]);
  assert.deepEqual(JSON.parse(store.get("bjdrill.count")), { show: false, checks: true, asked: 2, right: 1 });
  run("tablePress();");                                  // a third check, then reveal the count
  assert.deepEqual(state(), [2, 1, true]);
  run("tableToggleCount();");
  assert.deepEqual(state(), [2, 1, false]);
  drillUntouched(run);
});

test("only the Count bet mode takes insurance, at a true count of +3 or more", () => {
  const { els, run } = loadPage();
  const stack = "[10, 1, 7, 13, 10, 10, 10, 10, 10, 10]";   // 10,7 against A,K
  run(`TC.checks = false; tableOpen(); T.speed = "1"; T.betMode = "count"; T.shoe = BJ.makeShoe({ stack: ${stack} }); T.rc = 40; tablePress();`);
  assert.match(els.tResult.innerHTML, /Insurance \$40 at true count \+3 or more: \+\$80/);
  assert.equal(run("T.net"), 0);
  run(`T.betMode = "chips"; T.shoe = BJ.makeShoe({ stack: ${stack} }); T.rc = 40; tablePress();`);
  assert.doesNotMatch(els.tResult.innerHTML, /Insurance/);
});

test("the Bet tile shows the next bet between rounds and everything on the table during one", () => {
  const { els, run } = loadPage();
  run('TC.checks = false; tableOpen(); T.speed = "step"; T.shoe = BJ.makeShoe({ stack: [8, 6, 8, 10, 3, 10, 3, 10, 10, 10, 10, 10] }); tableRender();');
  assert.equal(els.tBet.textContent, "$10");
  assert.equal(els.tBetSub.textContent, "next round");
  const seen = new Set();
  while (run("!T.round || T.round.i < T.round.r.frames.length - 1")) { run("tablePress()"); seen.add(els.tBet.textContent); }
  // 8s split against a 6, then each hand doubles: $10 → $20 → $30 → $40 on the table.
  assert.deepEqual([...seen], ["$10", "$20", "$30", "$40"]);
  assert.equal(els.tBetSub.textContent, "on the table");
  run("tablePress()");
  assert.equal(els.tBet.textContent, "$10");
  assert.equal(els.tBetSub.textContent, "next round");
  run("T.bank = 5; tableRender();");
  assert.equal(els.tBetSub.textContent, "can't continue");
});


// ---------- Astra review fixes ----------

// Auto on, count checks off, then run timers until a round has settled and Auto's next deal
// is waiting.
function autoUntilPause(run, tick) {
  run('TC.checks = false; tableOpen(); T.speed = "1"; T.auto = true; tableDeal();');
  while (run("!!T.round")) tick();
}

test("closing the Table stops Auto even after a manual deal during its pause", () => {
  const { run, tick, pending } = loadPage({ manualTimers: true });
  autoUntilPause(run, tick);
  assert.equal(pending(), 1);                      // Auto's next deal
  run("tablePress(); tablePress(); closePanels();"); // deal by hand, finish it, close
  const rounds = run("T.rounds");
  while (tick());
  assert.equal(run("T.rounds"), rounds, "a round was dealt after the panel closed");
  assert.equal(run("T.round"), null);
});

test("changing speed during Auto's pause keeps Auto dealing", () => {
  const { run, tick, pending } = loadPage({ manualTimers: true });
  autoUntilPause(run, tick);
  const rounds = run("T.rounds");
  run('T.speed = "4"; tableSpeed("4");');
  assert.equal(pending(), 1, "Auto lost its next deal");
  tick();
  assert.ok(run("!!T.round") || run("T.rounds") > rounds);
});

test("the shown true count uses only the cards dealt so far on screen", () => {
  const { els, run } = loadPage();
  // Astra's case: shoe position 192, running count +10, then 10, 6, 6, 10 (hole), 10.
  run(`TC.checks = false; TC.show = true; tableOpen(); T.speed = "step";
       T.shoe.cards.splice(192, 5, 10, 6, 6, 10, 10); T.shoe.pos = 192; T.rc = 10; tablePress();`);
  // One card on the felt: running +9, 193 cards dealt, 119 left: 2.5 decks, true +3.
  assert.match(els.tCountLine.innerHTML, /Running \+9 · 2\.5 decks left · true \+3/);
  assert.equal(els.tShoe.textContent, (119 / 52).toFixed(1));
});

test("New session clears the last round off the felt", () => {
  const { els, run } = loadPage();
  run('TC.checks = false; tableOpen(); T.speed = "1"; tablePress();');
  assert.notEqual(els.tHands.innerHTML, "");
  run("tableNew();");
  assert.deepEqual([els.tDealer.innerHTML, els.tDealerTotal.innerHTML, els.tHands.innerHTML, els.tResult.innerHTML], ["", "", "", ""]);
});

test("the Lab refuses a bankroll below the base bet instead of showing NaN", () => {
  const { els, run } = loadPage();
  run("labForm();");
  els.labBank.value = "5";
  els.labRuns.value = "100";
  run("labRun();");
  // Refused before running: no results, nothing busy.
  assert.equal(run('$("labOut").innerHTML'), "");
  assert.equal(run("labBusy"), false);
  // At exactly the base bet it runs, and no metric is NaN.
  els.labBank.value = "10";
  run("labRun();");
  assert.match(els.labOut.innerHTML, /House edge/);
  assert.doesNotMatch(els.labOut.innerHTML, /NaN/);
});

test("the Lab labels the edge per opening bet", () => {
  const { els, run } = loadPage();
  run("labForm();");
  els.labRuns.value = "100";
  els.labHours.value = "1";
  run("labRun();");
  assert.match(els.labOut.innerHTML, /lost per \$100 of opening bets/);
  assert.doesNotMatch(els.labOut.innerHTML, /every dollar bet/);
});

test("the Lab shows how sessions end first, then money, then the edge with its 95% range", () => {
  const { els, run } = loadPage();
  run("labForm();");
  els.labRuns.value = "100";
  els.labHours.value = "1";
  run("labRun();");
  const out = els.labOut.innerHTML;
  const at = (s) => { const i = out.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at("How sessions end") < at("Reached +$150") && at("Reached +$150") < at("Median result"));
  assert.ok(at("Median result") < at("Average result") && at("Average result") < at("House edge"));
  assert.match(out, /95% range/);
});

test("the Table says what autoplay did, and why when the chart's play wasn't allowed", () => {
  const { els, run } = loadPage();
  run('tableOpen(); T.speed = "step"; T.chips = 10;');
  // Every caption over many real rounds reads like "Hand 2: Double 11 vs 6".
  let shown = 0;
  while (run("T.rounds") < 200) {
    run("tablePress()");
    const t = els.tWhy.textContent;
    if (t) { shown++; assert.match(t, /^(Hand [1-4]: )?(Hit|Stand|Double|Split) (soft \d+|pair of (aces|[2-9]s|10s|Js|Qs|Ks)|\d+) vs (A|10|[2-9])( \(.+\))?$/); }
  }
  assert.ok(shown > 200, "captions should show during most rounds");
  // A three-card soft 16 v 6 can't double, so it hits and says why.
  const why = (act, hands = 1) => run(`tableWhy({ i: 0, r: { dealer: { cards: [6] }, frames: [{ act: ${JSON.stringify(act)}, hands: Array(${hands}).fill({}) }] } })`);
  assert.equal(why({ hand: 0, action: "hit", cards: [1, 2, 3] }), "Hit soft 16 vs 6 (can only double on two cards)");
  assert.equal(why({ hand: 0, action: "double", cards: [6, 5] }), "Double 11 vs 6");
  assert.equal(why({ hand: 3, action: "stand", cards: [8, 8] }, 4), "Hand 4: Stand pair of 8s vs 6 (already 4 hands)");
  assert.equal(why({ hand: 0, action: "hit", cards: [6, 5] }), "Hit 11 vs 6 (not enough money left to double)");
  // A new session clears the caption.
  run("tableNew();");
  assert.equal(els.tWhy.innerHTML, "");
});

test("Deal, Auto and the count check sit in the sticky bar, outside the felt", () => {
  const felt = html.slice(html.indexOf('id="tFelt"'), html.indexOf('id="tTray"'));
  assert.doesNotMatch(felt, /id="tQuiz"|id="tDeal"/);
  const bar = html.slice(html.indexOf('<div class="tbar">'));
  assert.ok(bar.indexOf('id="tQuiz"') < bar.indexOf('id="tDeal"') && bar.indexOf('id="tAuto"') < bar.indexOf("</div>\n  </div>"));
  assert.match(html, /\.tbar \{ position: sticky; bottom: calc\(-20px/);
});
