// Rules simulation: plays many all-bot matches at high speed and checks invariants.
import { Match, MPlayer, Out } from '../server/src/match.js';
import { makeDeck } from '../shared/rules.js';
import assert from 'node:assert';
const deck = makeDeck(); assert.equal(deck.length, 20); assert.equal(deck.filter(c => c === 'J').length, 2);
async function once(n: number) {
  const ps: MPlayer[] = Array.from({ length: n }, (_, i) => ({ id: 'bot_' + i, name: 'B' + i, avatar: 0, bot: i % 4, hand: [], alive: true, losses: 0, connected: true, st: { calls: 0, caught: 0, spared: 0 } }));
  let m!: Match;
  await new Promise<void>((done, fail) => {
    const to = setTimeout(() => fail(new Error('match did not finish')), 20000);
    const out: Out = {
      ev: () => {},
      sync: () => { const all = ps.flatMap(p => p.hand); assert.ok(all.length <= 20); const cnt: Record<string, number> = {}; all.forEach(c => cnt[c] = (cnt[c] || 0) + 1); assert.ok((cnt.K || 0) <= 6 && (cnt.Q || 0) <= 6 && (cnt.A || 0) <= 6 && (cnt.J || 0) <= 2, 'deck integrity'); ps.forEach(p => assert.ok(p.hand.length <= 5)); const v = m.view('bot_0') as any; assert.ok(!('last' in v) || !v.last || v.last.cards === undefined, 'no card leak'); },
      finish: r => { clearTimeout(to); assert.equal(r.players.filter(p => p.won).length, 1); assert.equal(ps.filter(p => p.alive).length, 1); done(); },
    };
    m = new Match(ps, 0.33, out, 0.002); m.start();
  });
}
for (const n of [2, 3, 4, 4, 3, 2]) await once(n);
// rule validation
const ps: MPlayer[] = [0, 1].map(i => ({ id: 'p' + i, name: 'P' + i, avatar: 0, hand: [], alive: true, losses: 0, connected: true, st: { calls: 0, caught: 0, spared: 0 } }));
const m = new Match(ps, .1, { ev() {}, sync() {}, finish() {} }, 0.002); m.start(); await new Promise(r => setTimeout(r, 40));
const t = m.turn, o = 1 - t;
assert.ok(m.play(o, [0]), 'out-of-turn play rejected'); assert.ok(m.challenge(t), 'cannot challenge with no previous play');
assert.ok(m.play(t, [0, 1, 2, 3]), 'max 3 cards'); assert.ok(m.play(t, [9]), 'cards not owned'); assert.ok(m.play(t, [1, 1]), 'duplicates rejected');
assert.equal(m.play(t, [0, 1]), null); assert.ok(m.play(t, [0]), 'second play in same turn rejected');
await new Promise(r => setTimeout(r, 20)); assert.equal(m.challenge(o), null); assert.ok(m.challenge(o), 'duplicate challenge rejected');
m.dispose(); console.log('sim OK');
process.exit(0);