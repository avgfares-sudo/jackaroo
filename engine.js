// Jackaroo rules engine (pure functions). Rules: most standard reading, see RULES.md
const TRACK = 76, QUARTER = 19, SAFE0 = 76, SAFE_END = 79; // progress: -1 base, 0..75 track, 76..79 safe
const RANKS = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
const SUITS = ['S','H','D','C'];

function makeDeck(rng) {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push(r + s);
  for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; }
  return d;
}
const rank = c => c.slice(0, -1);
const startSq = seat => seat * QUARTER;
const absSq = (seat, p) => (startSq(seat) + p) % TRACK;

function newGame(nPlayers, rng = Math.random, complex = false) {
  const seats = nPlayers === 2 ? [0, 2] : [0, 1, 2, 3];
  const g = {
    complex: !!complex, skipSeat: null, nPlayers, seats, marbles: Array(16).fill(-1), deck: [], discard: [], hands: {}, dealer: 0,
    turn: null, round: 0, winner: null, log: [], rngState: null,
  };
  g.dealerIdx = 0;
  deal(g, rng);
  return g;
}
function drawN(g, n, rng) {
  const out = [];
  for (let i = 0; i < n; i++) {
    if (!g.deck.length) { g.deck = g.discard; g.discard = []; shuffle(g.deck, rng); }
    if (!g.deck.length) break;
    out.push(g.deck.pop());
  }
  return out;
}
function shuffle(a, rng) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } }
// Deal sizes per sahrat/jackaroo variants: 4p: 5,4,4,4 ; 2p: 5,4,4,4,4,5 (whole deck)
function deal(g, rng) {
  const sizes = g.nPlayers === 4 ? [5, 4, 4, 4] : [5, 4, 4, 4, 4, 5];
  const roundSize = sizes[g.round % sizes.length];
  if (g.round % sizes.length === 0) { g.deck = makeDeck(rng); g.discard = []; if (g.round > 0) g.dealerIdx = (g.dealerIdx + 1) % g.seats.length; }
  for (const s of g.seats) g.hands[s] = drawN(g, roundSize, rng);
  g.round++;
  if (g.turn === null) g.turn = g.seats[(g.dealerIdx + 1) % g.seats.length];
}
function nextSeat(g, s) { return g.seats[(g.seats.indexOf(s) + 1) % g.seats.length]; }
const marbleSeat = m => Math.floor(m / 4);
function teamOf(g, s) { return g.nPlayers === 2 ? s : s % 2; }
function ownMarbles(s) { return [s * 4, s * 4 + 1, s * 4 + 2, s * 4 + 3]; }
function allHome(g, s) { return ownMarbles(s).every(m => g.marbles[m] >= SAFE0); }
// Seats whose marbles the player controls: self; plus partner once self is all home (4p)
function controlled(g, s) {
  if (g.nPlayers === 4 && allHome(g, s)) { const p = (s + 2) % 4; return [s, p]; }
  return [s];
}
function occupant(marbles, sq) { // marble on absolute track square or -1
  for (let m = 0; m < 16; m++) { const p = marbles[m]; if (p >= 0 && p < TRACK && absSq(marbleSeat(m), p) === sq) return m; }
  return -1;
}
let CX = false; // complex mode flag, set by public entry points
const isRed = c => c.slice(-1) === 'H' || c.slice(-1) === 'D';
// protected: on own start square; complex: also the front marble of two adjacent marbles (wall)
const isProtected = (marbles, m) => {
  if (marbles[m] === 0) return true;
  if (CX && marbles[m] > 0 && marbles[m] < TRACK) {
    const sq = absSq(marbleSeat(m), marbles[m]);
    if (occupant(marbles, (sq + TRACK - 1) % TRACK) >= 0) return true;
  }
  return false;
};

// try moving marble m forward n steps (n>0). returns new marbles array or null
function moveForward(marbles, m, n, king) {
  const p = marbles[m]; if (p < 0 || p >= TRACK && p < SAFE0) return null;
  const seat = marbleSeat(m); const target = p + n;
  if (target > SAFE_END) return null;
  const mm = marbles.slice(); const orig = marbles;
  for (let q = p + 1; q <= target; q++) {
    if (q >= SAFE0) { // safe column
      const blocker = ownMarbles(seat).find(o => o !== m && mm[o] === q);
      if (blocker !== undefined) return null; // cannot pass or land on own
      continue;
    }
    if (king && CX) { // complex King: kills every marble it passes, ignores walls
      const o = occupant(mm, absSq(seat, q));
      if (o >= 0 && o !== m) mm[o] = -1;
      continue;
    }
    const o = occupant(mm, absSq(seat, q));
    if (o >= 0 && o !== m) {
      if (marbleSeat(o) === seat) return null; // cannot pass self
      if (isProtected(orig, o)) return null; // start square / wall protected
      if (q === target) mm[o] = -1; // land: send home
    }
  }
  if (p >= SAFE0) { // already safe, can still shuffle forward inside column only if not passing
    if (p === SAFE_END) return null;
  }
  mm[m] = target; return mm;
}
function moveBackward(marbles, m, n) {
  const p = marbles[m]; if (p < 0 || p >= SAFE0) return null;
  const seat = marbleSeat(m); const mm = marbles.slice();
  let cur = p;
  for (let i = 1; i <= n; i++) {
    cur = cur - 1; if (cur < 0) cur += TRACK;
    const o = occupant(mm, absSq(seat, cur));
    if (o >= 0 && o !== m) {
      if (marbleSeat(o) === seat) return null;
      if (isProtected(mm, o)) return null;
      if (i === n) mm[o] = -1;
    }
  }
  mm[m] = cur; return mm;
}
function moveOut(marbles, seat, m) {
  if (marbles[m] !== -1) return null;
  const o = occupant(marbles, startSq(seat));
  const mm = marbles.slice();
  if (o >= 0) { if (marbleSeat(o) === seat) return null; if (isProtected(mm, o)) return null; mm[o] = -1; }
  mm[m] = 0; return mm;
}
function swap(marbles, a, b) {
  const pa = marbles[a], pb = marbles[b];
  if (pa < 0 || pa >= TRACK || pb < 0 || pb >= TRACK) return null;
  if (marbleSeat(a) === marbleSeat(b)) return null;
  if (isProtected(marbles, b)) return null;
  const sa = absSq(marbleSeat(a), pa), sb = absSq(marbleSeat(b), pb);
  const mm = marbles.slice();
  mm[a] = (sb - startSq(marbleSeat(a)) + TRACK) % TRACK;
  mm[b] = (sa - startSq(marbleSeat(b)) + TRACK) % TRACK;
  return mm;
}

// A move: {card: index in hand, label, steps:[{type,m,n,with?}] } executed sequentially
function applyStep(marbles, seat, st) {
  switch (st.t) {
    case 'out': return moveOut(marbles, marbleSeat(st.m), st.m);
    case 'fwd': return moveForward(marbles, st.m, st.n, st.king);
    case 'qdisc': case 'skip': return marbles;
    case 'back': return moveBackward(marbles, st.m, st.n);
    case 'swap': return swap(marbles, st.m, st.w);
  }
  return null;
}
function applyMove(marbles, seat, move) {
  let mm = marbles;
  for (const st of move.steps) { mm = applyStep(mm, seat, st); if (!mm) return null; }
  return mm;
}
function legalMoves(g, seat) {
  CX = !!g.complex;
  const hand = g.hands[seat] || []; const out = []; const seen = new Set();
  const ctrl = controlled(g, seat); const mine = ctrl.flatMap(ownMarbles);
  const add = (ci, label, steps) => {
    const key = ci + JSON.stringify(steps);
    if (seen.has(key)) return; // identical
    if (applyMove(g.marbles, seat, { steps })) { seen.add(key); out.push({ card: ci, cardName: hand[ci], label, steps }); }
  };
  hand.forEach((card, ci) => {
    const r = rank(card);
    if (seen.has('r' + r + 'dup')) { /* duplicates of same rank give same moves; keep first only */ }
    for (const m of mine) {
      if (r === 'A') { add(ci, 'out', [{ t: 'out', m }]); add(ci, '+1', [{ t: 'fwd', m, n: 1 }]); add(ci, '+11', [{ t: 'fwd', m, n: 11 }]); }
      else if (r === 'K') { add(ci, 'out', [{ t: 'out', m }]); add(ci, '+13', [{ t: 'fwd', m, n: 13, king: true }]); }
      else if (r === 'Q') { if (!(g.complex && !isRed(card))) add(ci, '+12', [{ t: 'fwd', m, n: 12 }]); }
      else if (r === '4') add(ci, '-4', [{ t: 'back', m, n: 4 }]);
      else if (r === '5') { for (let o = 0; o < 16; o++) { const p = g.marbles[o]; if (p >= 0 && p < TRACK && !(isProtected(g.marbles, o) && !mine.includes(o))) if (o === m || !mine.includes(o)) { /* handled below */ } } }
      else if (r === 'J' && g.complex && isRed(card)) add(ci, '+11', [{ t: 'fwd', m, n: 11 }]);
      else if (r === 'J') {
        for (let o = 0; o < 16; o++) if (!mine.includes(o)) add(ci, 'swap', [{ t: 'swap', m, w: o }]);
      } else if (r === '7') {
        add(ci, '+7', [{ t: 'fwd', m, n: 7 }]);
        for (const m2 of mine) if (m2 > m) for (let a = 1; a <= 6; a++) {
          add(ci, `+${a}/+${7 - a}`, [{ t: 'fwd', m, n: a }, { t: 'fwd', m: m2, n: 7 - a }]);
          if (a !== 7 - a) add(ci, `+${7 - a}/+${a}`, [{ t: 'fwd', m, n: 7 - a }, { t: 'fwd', m: m2, n: a }]);
        }
      } else { const n = r === '10' ? 10 : parseInt(r, 10); add(ci, '+' + n, [{ t: 'fwd', m, n }]); }
    }
    if (g.complex) {
      const nt = nextSeat(g, seat);
      if (r === 'Q' && !isRed(card) && g.hands[nt] && g.hands[nt].length) { const k = 'q' + ci; if (!seen.has(k)) { seen.add(k); out.push({ card: ci, cardName: card, label: 'discard', steps: [{ t: 'qdisc' }] }); } }
      if (r === '10') { const k = 's' + ci; if (!seen.has(k)) { seen.add(k); out.push({ card: ci, cardName: card, label: 'skip', steps: [{ t: 'skip' }] }); } }
    }
    if (r === '5') for (let o = 0; o < 16; o++) { const p = g.marbles[o]; if (p >= 0 && p < TRACK && (mine.includes(o) || !isProtected(g.marbles, o))) add(ci, '+5 any', [{ t: 'fwd', m: o, n: 5 }]); }
  });
  // dedupe same-rank cards (identical effect) — keep lowest index per rank
  const kf = c => rank(c) + (g.complex && (rank(c) === 'Q' || rank(c) === 'J') ? (isRed(c) ? 'r' : 'b') : '');
  const firstOfRank = {}; hand.forEach((c, i) => { const r = kf(c); if (firstOfRank[r] === undefined) firstOfRank[r] = i; });
  return out.filter(mv => firstOfRank[kf(hand[mv.card])] === mv.card);
}
function checkWin(g) {
  if (g.nPlayers === 2) { for (const s of g.seats) if (allHome(g, s)) return s; return null; }
  for (const t of [0, 1]) if ([t, t + 2].every(s => allHome(g, s))) return t;
  return null;
}
// play a move (or burn if no legal moves). returns {ok, error}
function play(g, seat, moveIdxOrNull, rng = Math.random) {
  CX = !!g.complex;
  if (g.winner !== null) return { ok: false, error: 'game over' };
  if (g.turn !== seat) return { ok: false, error: 'not your turn' };
  const moves = legalMoves(g, seat);
  const hand = g.hands[seat];
  if (!moves.length) { // burn hand
    g.discard.push(...hand); g.hands[seat] = []; g.log.push({ seat, burn: true });
  } else {
    const mv = moves[moveIdxOrNull];
    if (!mv) return { ok: false, error: 'illegal move' };
    g.marbles = applyMove(g.marbles, seat, mv);
    const [card] = hand.splice(mv.card, 1); g.discard.push(card);
    for (const st of mv.steps) {
      if (st.t === 'qdisc') { const tg = nextSeat(g, seat), th = g.hands[tg]; if (th.length) { const [dc] = th.splice(Math.floor(rng() * th.length), 1); g.discard.push(dc); g.log.push({ seat: tg, forcedDiscard: dc }); } }
      if (st.t === 'skip') { g.skipSeat = nextSeat(g, seat); }
    }
    g.log.push({ seat, card, label: mv.label });
    const w = checkWin(g); if (w !== null) { g.winner = w; return { ok: true }; }
  }
  // next turn: skip players with no cards; new deal when all empty
  { let guard = 0; do { g.turn = nextSeat(g, g.turn); if (g.skipSeat === g.turn && g.hands[g.turn].length) { g.skipSeat = null; continue; } if (g.hands[g.turn].length) break; } while (++guard < 12); }
  if (g.seats.every(s => !g.hands[s].length)) { g.skipSeat = null; deal(g, rng); g.turn = g.seats[(g.dealerIdx + 1) % g.seats.length]; }
  return { ok: true };
}
// simple bot: prefer win/out/capture/progress
function botChoose(g, seat) {
  CX = !!g.complex;
  const moves = legalMoves(g, seat); if (!moves.length) return null;
  const score = mv => {
    const after = applyMove(g.marbles, seat, mv); let s = Math.random();
    const mine = controlled(g, seat).flatMap(ownMarbles);
    for (let m = 0; m < 16; m++) {
      const own = mine.includes(m); const myTeam = teamOf(g, marbleSeat(m)) === teamOf(g, seat);
      const d = (after[m] === -1 ? 0 : after[m] + 1) - (g.marbles[m] === -1 ? 0 : g.marbles[m] + 1);
      if (myTeam) s += d * (own ? 1 : 0.8) + (after[m] >= SAFE0 && g.marbles[m] < SAFE0 ? 30 : 0) + (g.marbles[m] === -1 && after[m] === 0 ? 15 : 0);
      else s -= d * 0.7; // opponent progress is bad
    }
    if (mv.steps[0].t === 'qdisc' || mv.steps[0].t === 'skip') s += 6;
    return s;
  };
  let best = 0, bs = -1e9; moves.forEach((mv, i) => { const sc = score(mv); if (sc > bs) { bs = sc; best = i; } }); return best;
}
function publicState(g, forSeat) {
  const hands = {}; for (const s of g.seats) hands[s] = s === forSeat ? g.hands[s] : g.hands[s].length;
  return { complex: !!g.complex, nPlayers: g.nPlayers, seats: g.seats, marbles: g.marbles, hands, turn: g.turn, winner: g.winner, deck: g.deck.length, lastLog: g.log.slice(-6), round: g.round, dealerIdx: g.dealerIdx };
}
module.exports = { newGame, legalMoves, play, botChoose, publicState, applyMove, controlled, teamOf, allHome, TRACK, QUARTER, startSq, absSq, rank, SAFE0 };
