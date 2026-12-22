# Basic Strategy Drill

A blackjack basic strategy trainer: one self-contained page you can install
to a phone's home screen. It deals a hand, you pick Split, Hit, Stand or
Double, and it tells you whether that was the right play, what each option
is worth in expected value, and why.

- **Rules:** 6 decks, dealer hits soft 17, double on any two cards, double
  after split, split to 4 hands, no resplitting aces, no surrender, dealer
  peeks for blackjack. EVs are per unit bet, from the exact shoe after the
  three visible cards are removed.
- **Drill modes:** spaced repetition (a spot comes back after 3 hands, then
  8, 20, 50, 120, 300 while you keep getting it right; a miss resets it),
  random, or hard totals / soft totals / pairs only.
- **Feedback:** EV bars for every option, close-call flags, dealer bust odds,
  your bust odds, and a plain-English explanation.
- **Stats:** session and lifetime accuracy, streaks, a colour-coded strategy
  chart of your accuracy per spot, your most common mistakes, and weakest
  spots.

## Controls

| Action | Keyboard | Touch |
|---|---|---|
| Split | ← or P | swipe left |
| Hit | ↑ or H | swipe up |
| Stand | ↓ or S | swipe down |
| Double | → or D | swipe right |
| Next hand | Enter, Space or N | tap or swipe anywhere |
| Close a panel | Esc | Back button |

## Running it

There is no build step. Serve the directory over HTTPS (the service worker
and home-screen install need it) with any static file server, or for local
use:

```sh
python3 -m http.server 8000   # then open http://localhost:8000
```

When you change `index.html`, bump `VERSION` in `sw.js` so installed copies
pick up the new build, and run the tests with `node --test` (no dependencies;
they load the page's script under a stub DOM).

The buttons sit left to right in the same order as the arrows and swipes:
← Split, ↑ Hit, ↓ Stand, → Double.

## Round engine

`engine.js` plays whole rounds from a real 6-deck shoe for the upcoming Table and Lab
modes: cut card at 75%, burn card, splits to four hands, double after split, split aces
one card each, dealer hits soft 17 and peeks, blackjack pays 3:2. Its autoplay is
total-dependent basic strategy read from the drill's `CHART`, and a test checks every
two-card hand against a published chart. A double or split is only taken if the
bankroll covers it, so a round never loses more than the player holds.

It has no DOM, so the page, a Web Worker and the tests load the same file. The Lab
uses it. After changing it, run the house-edge check (about a minute):

```sh
node tools/edge.mjs   # 10M rounds; expect about 0.64%, exits 1 on a mismatch
```

## Table

The **Table** button seats you at a 6-deck table where the app plays every hand with
basic strategy and you choose the bets. Bet with chips (the bet stays out between rounds,
as at a casino) or let the progression set it. **Step** deals one card per tap, so you can
follow the hand. **1×** and **4×** play a round at a time, and **Auto** keeps dealing until
you stop it or the money runs out. Under the cards a caption says what autoplay just did,
like "Double 11 vs 6", and why when the chart's play wasn't allowed ("can only double on
two cards"). Deal, Auto and the count check stay pinned to the bottom of the screen. The
discard tray shows how far into the shoe you are and where the cut card sits. Bankroll, table minimum and progression come from the Lab settings.
Enter or Space deals or plays the next card. Table hands never count toward drill stats.

## Betting Lab

The **Lab** button plays thousands of casino sessions with basic strategy and compares
flat betting, raising after wins (default: $10, +$5 a win, back to $10 after a loss,
cap $25, same bet on a push) and Hi-Lo counting (below). All three play the same shuffled
shoes. You set the
bankroll, win goal, bet sizes, hours (at an assumed 60 hands an hour) and the number of
sessions. A session ends at the hand limit, at the goal, or when less than the base bet is
left ("unable to continue this session").

For each rule it shows how sessions end first (goal reached, money ran out, all hands
played), then the money (median and average result, worst and best 10% of sessions), then
the house edge with its 95% range, the average bet and hands played. Rules that bet more can
still see different hands, since a smaller bankroll can rule out a double or split. Every session counts in every row. The point it makes: a
progression changes the spread of results, not the edge. Counting is the only rule that
moves it, and a small bankroll with a win goal can wipe that out.

The session logic is in `lab.js`. Like the engine, it never touches drill progress or the
hand log.

## Hi-Lo counting

2–6 count +1, 7–9 count 0, tens and aces −1. Only cards a player can see are counted: the
burn card never is, and the dealer's hole card only once it is turned over. The count
restarts at 0 when the shoe is shuffled, which happens before the bet of the round after the
cut card comes out. The true count is the running count divided by decks left, read off the
discard tray to the nearest half deck (never under half a deck), then rounded down.

- **Count bet ramp** (Table and Lab): 1 unit at a true count of +1 or less, 2 at +2, 4 at
  +3, 8 at +4 or more, with the unit being the table minimum. The bet is set before the deal.
- **Insurance** at a true count of +3 or more, for the count ramp only. Every other bet mode
  follows basic strategy and never insures.
- **At the Table:** the count is hidden by default. "Show the count" displays the running
  count, decks left and true count, updated card by card. "Count checks" asks for the
  running count about one round in six and at every shuffle. Use the − and + buttons, or the
  arrow keys, then Check. Your score is kept on the device.
- In the simulation, this ramp with only the insurance change gives the player about a 0.3%
  edge with enough money. Count-based changes to how hands are played (the "Illustrious
  18") are not in yet.

## Hand log and sync

`server/server.py` (Python stdlib + SQLite, no dependencies) logs every
answered hand and syncs progress between devices. The page calls it at the
relative path `api/`, so serve both from one origin with `/api/` proxied to
the server:

```sh
BJ_DB=./bj-drill.db python3 server/server.py   # listens on 127.0.0.1:8091
```

How it works:

- Each answer becomes a hand record (id, time, device, session, chart spot,
  cards, your play, the right play). It goes into a localStorage outbox
  and uploads within a couple of seconds, or later if the device is offline.
- Progress on every device is a fold: a **baseline** state plus every hand
  logged after it. The browser does the folding (`applyHand`), and the
  spaced-repetition jitter is seeded from the hand id, so phone and desktop
  converge on the same chart, streaks and review schedule.
- The first time a device with older local-only progress syncs, that
  progress is merged into the server baseline once.
- Settings → Backup: restore and reset start a new baseline on the server and
  apply to every device. The hand log is never deleted.
- Settings → Server sync shows the last sync time and any hands waiting to
  upload, and links the full log as CSV (`api/hands.csv`).

API: `GET api/healthz`, `POST api/hands`, `GET api/hands?after=SEQ`,
`GET api/hands.csv`, `GET|PUT api/baseline`. It has no auth. Run it only
where the network is private (it's tailnet-only at 21.hdgs.me).

Settings (sound, drill mode and the rest) stay per device. Without the server
the app still works: hands queue locally and the Settings panel says so.

The page makes no third-party requests: its fonts (Archivo and IBM Plex
Mono, Latin subsets) are served from `fonts/` and cached for offline use.

## License

MIT, see [LICENSE](LICENSE). The fonts in `fonts/` are under the SIL Open
Font License 1.1; their licenses are alongside them.
