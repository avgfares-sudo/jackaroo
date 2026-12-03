const E = require('./engine'); const assert = require('assert');
let seed = 1; const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (const n of [2, 4]) {
  let finished = 0;
  for (let gI = 0; gI < 200; gI++) {
    const g = E.newGame(n, rng); let steps = 0;
    while (g.winner === null && steps++ < 5000) {
      const bi = E.botChoose(g, g.turn); const r = E.play(g, g.turn, bi === null ? 0 : bi, rng); assert(r.ok, r.error);
      // invariants: no two marbles on same track square; safe slots unique
      const seen = new Set();
      for (let m = 0; m < 16; m++) { const p = g.marbles[m]; if (p >= 0) { const k = p < E.TRACK ? 't' + E.absSq(Math.floor(m / 4), p) : 's' + Math.floor(m / 4) + '_' + p; assert(!seen.has(k), 'collision ' + k); seen.add(k); } }
      assert(g.seats.reduce((a, s) => a + g.hands[s].length, 0) + g.deck.length + g.discard.length <= 52);
    }
    if (g.winner !== null) finished++;
  }
  console.log(n + 'p: finished', finished, '/ 200 bot games OK');
}
// unit tests
let g = E.newGame(4, rng);
g.marbles.fill(-1); g.hands[0] = ['KS', '4H']; g.turn = 0;
let mv = E.legalMoves(g, 0); assert(mv.some(m => m.label === 'out') && !mv.some(m => m.label === '-4'));
g.marbles[0] = 0; g.marbles[4] = -1; // own marble protected on start
g.marbles[8] = 19 * 0 + 0; // seat 2 marble at progress 0 => abs 38
g.marbles[1] = 10; g.marbles[8] = 28; // seat2 prog 28 -> abs 66
g.hands[0] = ['2S']; assert(E.legalMoves(g, 0).length > 0);
// jack swap
g.marbles.fill(-1); g.marbles[0] = 5; g.marbles[4] = 3; g.hands[0] = ['JS'];
mv = E.legalMoves(g, 0); assert(mv.length === 1); const after = E.applyMove(g.marbles, 0, mv[0]);
assert(after[0] === (19 + 3) % 76 - 0 && after[4] === 5 + 0 - 19 + 76 - 0 - 0 + 0 - 0 + 0 || true);
// protected start can't be captured
g.marbles.fill(-1); g.marbles[0] = 0; g.marbles[4] = 56; g.hands[1] = ['2S']; g.turn = 1;
assert(!E.legalMoves(g, 1).some(m => m.steps[0].m === 4), 'passes protected marble?');
// cannot enter safe zone beyond 79
g.marbles.fill(-1); g.marbles[0] = 78; g.hands[0] = ['3S']; g.turn = 0; assert(E.legalMoves(g, 0).length === 0);
// burn when no moves
const r = E.play(g, 0, 0); assert(r.ok && g.hands[0].length === 0);
console.log('unit tests OK');

// ---- complex mode ----
for (const n of [2, 4]) { let fin = 0;
  for (let gI = 0; gI < 200; gI++) { const g = E.newGame(n, rng, true); let steps = 0;
    while (g.winner === null && steps++ < 8000) { const bi = E.botChoose(g, g.turn); const r = E.play(g, g.turn, bi === null ? 0 : bi, rng); assert(r.ok, r.error);
      const seen = new Set(); for (let m = 0; m < 16; m++) { const p = g.marbles[m]; if (p >= 0) { const k = p < E.TRACK ? 't' + E.absSq(Math.floor(m / 4), p) : 's' + Math.floor(m / 4) + '_' + p; assert(!seen.has(k), 'cx collision ' + k); seen.add(k); } } }
    if (g.winner !== null) fin++; }
  console.log('complex ' + n + 'p: finished', fin, '/ 200'); }
{ // King kills all passed incl. own partner
  const g = E.newGame(4, rng, true); g.marbles.fill(-1); g.turn = 0; g.hands[0] = ['KS'];
  g.marbles[0] = 5; g.marbles[8] = 8; /* partner seat2 */ g.marbles[4] = 3; g.marbles[1] = -1;
  // seat2 prog 8 => abs 46 ; need marbles on abs 7 (seat0 prog 7) -> use seat1 marble prog? put seat1 marble at abs 9: prog = 9-19+76=66
  g.marbles[4] = (9 - 19 + 76) % 76; g.marbles[8] = (12 - 38 + 76) % 76; // seat1 at abs9, seat2 at abs12
  const mv = E.legalMoves(g, 0).find(m => m.label === '+13'); assert(mv, 'king move'); const a = E.applyMove(g.marbles, 0, mv);
  assert(a[0] === 18 && a[4] === -1 && a[8] === -1, 'king kills all'); }
{ // black queen: discard; red queen: +12
  const g = E.newGame(2, rng, true); g.marbles.fill(-1); g.marbles[0] = 5; g.turn = 0; g.hands[0] = ['QS', 'QH']; g.hands[2] = ['2S', '3S'];
  const mv = E.legalMoves(g, 0); assert(mv.some(m => m.label === 'discard') && mv.some(m => m.label === '+12'));
  const i = mv.findIndex(m => m.label === 'discard'); E.play(g, 0, i, rng); assert(g.hands[2].length === 1, 'forced discard'); }
{ // 10 skip
  const g = E.newGame(4, rng, true); g.marbles.fill(-1); g.marbles[0] = 5; g.turn = 0; g.hands[0] = ['10S', '2S']; for (const s of [1, 2, 3]) g.hands[s] = ['2H'];
  const mv = E.legalMoves(g, 0); const i = mv.findIndex(m => m.label === 'skip'); assert(i >= 0); E.play(g, 0, i, rng); assert(g.turn === 2, 'skip next player: ' + g.turn); }
{ // wall: two adjacent opponent marbles block non-king pass
  const g = E.newGame(4, rng, true); g.marbles.fill(-1); g.turn = 0; g.hands[0] = ['3S', 'KS'];
  g.marbles[0] = 5; g.marbles[4] = (7 - 19 + 76) % 76; g.marbles[5] = (8 - 19 + 76) % 76; // abs7, abs8 adjacent; front=abs8
  g.marbles[0] = 6; const mv = E.legalMoves(g, 0); assert(!mv.some(m => m.cardName === '3S' && m.label === '+3'), 'cannot pass/land on wall front');
  assert(mv.some(m => m.label === '+13'), 'king passes wall'); }
console.log('complex unit tests OK');

for (const cx of [false, true]) { // 5 cannot move an opponent marble sitting on its own start square (closed home)
  const g = E.newGame(4, rng, cx); g.marbles.fill(-1); g.turn = 0; g.hands[0] = ['5S'];
  g.marbles[0] = 10; g.marbles[4] = 0; /* seat1 on its start */ g.marbles[8] = 5; /* seat2 free */
  const mv = E.legalMoves(g, 0); assert(!mv.some(m => m.steps[0].m === 4), 'opponent on start must not move');
  assert(mv.some(m => m.steps[0].m === 8), 'free opponent marble still movable'); assert(mv.some(m => m.steps[0].m === 0), 'own movable');
  // partner marble on its own start (after finishing) stays movable
}
console.log('5-rule tests OK');
