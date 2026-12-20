import { Rank, makeDeck, shuffle, isTruthful, isValid, skullRisk, TABLE_RANKS, HAND, MAX_PLAY } from '../../shared/rules.js';
import { PERS } from './bots.js';

export interface MPlayer { id: string; name: string; avatar: number; bot?: number; hand: Rank[]; alive: boolean; losses: number; connected: boolean; st: { calls: number; caught: number; spared: number } }
export interface Result { rounds: number; players: { id: string; name: string; bot: boolean; won: boolean; calls: number; caught: number; spared: number }[] }
export interface Out { ev(e: unknown): void; sync(): void; finish(r: Result): void }
const TURN_MS = 30000, DISC_MS = 6000;

/** Authoritative match. Clients only ever receive view(): their own hand plus public counts. */
export class Match {
  phase: 'busy' | 'turn' | 'over' = 'busy'; rank: Rank = 'K'; turn = 0; round = 0; pileN = 0;
  last: { p: number; cards: Rank[] } | null = null; deadline = 0;
  private tt?: NodeJS.Timeout; private dead = false;
  constructor(public players: MPlayer[], public danger: number, private out: Out, private speed = 1, private rnd: () => number = Math.random) {}
  private sleep(ms: number) { return new Promise<boolean>(r => setTimeout(() => r(!this.dead), ms * this.speed)); }
  private lock() { this.phase = 'busy'; clearTimeout(this.tt); this.deadline = 0; }
  dispose() { this.dead = true; clearTimeout(this.tt); }
  start() { void this.newRound(Math.floor(this.rnd() * this.players.length)); }
  private alive() { return this.players.filter(p => p.alive); }
  private next(i: number) { let j = i; do { j = (j + 1) % this.players.length; } while (!this.players[j].alive); return j; }
  /** You must call liar if you hold no cards, or the previous player just emptied their hand. */
  mustLiar(i: number) { return !!this.last && (this.players[i].hand.length === 0 || this.players[this.last.p].hand.length === 0); }
  private say(i: number, k: 'p' | 'l' | 's' | 'd') { const b = this.players[i].bot; if (b === undefined) return; const a = PERS[b].lines[k]; this.out.ev({ t: 'say', p: i, text: a[Math.floor(this.rnd() * a.length)] }); }

  private async newRound(starter: number) {
    this.round++; this.lock(); this.last = null; this.pileN = 0; this.rank = TABLE_RANKS[Math.floor(this.rnd() * 3)];
    const deck = shuffle(makeDeck(), this.rnd); // one fresh 20-card deck: no duplicates possible
    this.players.forEach(p => p.hand = []);
    for (let r = 0; r < HAND; r++) for (const p of this.alive()) p.hand.push(deck.pop()!);
    this.out.ev({ t: 'round', rank: this.rank, round: this.round }); this.out.sync();
    if (!await this.sleep(2200)) return; this.turn = starter; this.beginTurn();
  }
  private beginTurn() {
    this.phase = 'turn'; const p = this.players[this.turn], bot = p.bot !== undefined, ms = bot ? 0 : p.connected ? TURN_MS : DISC_MS;
    this.deadline = ms ? Date.now() + ms * this.speed : 0; clearTimeout(this.tt); const t = this.turn;
    this.tt = setTimeout(() => bot ? this.botTurn(t) : this.autoAct(t), bot ? (1100 + this.rnd() * 1100) * this.speed : ms * this.speed);
    this.out.sync();
  }
  setConnected(id: string, c: boolean) { const p = this.players.find(x => x.id === id); if (p) p.connected = c; }
  /** A player who leaves mid-match is replaced by a bot so the game continues. */
  replaceWithBot(id: string) { const p = this.players.find(x => x.id === id); if (!p) return; p.bot = 0; p.connected = true; if (this.phase === 'turn' && this.players[this.turn] === p) this.beginTurn(); }

  play(i: number, idx: number[]): string | null {
    const p = this.players[i];
    if (this.phase !== 'turn' || this.turn !== i || !p?.alive) return 'It is not your turn';
    if (!Array.isArray(idx) || idx.length < 1 || idx.length > MAX_PLAY) return 'Play between 1 and 3 cards';
    const u = [...new Set(idx)].sort((a, b) => a - b);
    if (u.length !== idx.length || u.some(k => !Number.isInteger(k) || k < 0 || k >= p.hand.length)) return 'Invalid cards';
    if (this.mustLiar(i)) return 'You must call liar';
    this.lock(); const cards = u.map(k => p.hand[k]); p.hand = p.hand.filter((_, k) => !u.includes(k));
    this.last = { p: i, cards }; this.pileN += cards.length;
    this.out.ev({ t: 'played', p: i, idx: u }); this.out.sync(); // idx reveals positions only, never ranks
    void this.sleep(1100).then(ok => { if (ok) { this.turn = this.next(i); this.beginTurn(); } });
    return null;
  }
  challenge(i: number): string | null {
    if (this.phase !== 'turn' || this.turn !== i) return 'It is not your turn';
    if (!this.last) return 'Nothing to challenge';
    this.lock(); void this.resolve(i); return null; // lock() makes a second challenge impossible
  }
  private async resolve(i: number) {
    const c = this.players[i], l = this.last!;
    c.st.calls++; this.say(i, 'l'); this.out.ev({ t: 'liar', caller: i, accused: l.p }); this.out.sync();
    if (!await this.sleep(1100)) return;
    this.out.ev({ t: 'reveal', cards: l.cards }); // first time these ranks leave the server
    if (!await this.sleep(1400 + l.cards.length * 450 + 500)) return;
    const truth = isTruthful(l.cards, this.rank), loser = truth ? i : l.p; if (!truth) c.st.caught++;
    this.out.ev({ t: 'verdict', truth, loser }); if (!await this.sleep(1900)) return;
    const lo = this.players[loser]; lo.losses++; const risk = skullRisk(lo.losses, this.danger);
    this.out.ev({ t: 'skull', p: loser, risk }); if (!await this.sleep(3000)) return;
    const die = this.rnd() < risk; if (die) lo.alive = false; else lo.st.spared++;
    this.say(loser, die ? 'd' : 's'); this.out.ev({ t: 'skullResult', p: loser, die }); this.out.sync();
    if (!await this.sleep(2000)) return;
    this.out.ev({ t: 'clear' }); this.last = null;
    const al = this.alive(); if (al.length <= 1) return this.finish(al[0]);
    void this.newRound(lo.alive ? loser : this.next(loser));
  }
  private finish(w: MPlayer) {
    this.phase = 'over'; this.players.forEach(p => p.hand = []); this.pileN = 0;
    const r: Result = { rounds: this.round, players: this.players.map(p => ({ id: p.id, name: p.name, bot: p.bot !== undefined, won: p === w, calls: p.st.calls, caught: p.st.caught, spared: p.st.spared })) };
    this.out.ev({ t: 'over', winner: this.players.indexOf(w), stats: r.players }); this.out.sync(); this.out.finish(r);
  }
  private autoAct(i: number) { if (this.phase !== 'turn' || this.turn !== i) return; const p = this.players[i]; if (this.mustLiar(i)) this.challenge(i); else this.play(i, [Math.floor(this.rnd() * p.hand.length)]); }
  /** Bots use only their own hand and public information (claim size, table rank). */
  private botTurn(i: number) {
    const p = this.players[i]; if (this.phase !== 'turn' || this.turn !== i) return; const pe = PERS[p.bot ?? 0], h = p.hand;
    if (this.last) {
      if (this.mustLiar(i)) { this.challenge(i); return; }
      const myV = h.filter(c => isValid(c, this.rank)).length, q = (8 - myV) / (20 - h.length), n = this.last.cards.length;
      const pT = n > 8 - myV ? 0 : q ** n, th = pe.th < 0 ? .1 + this.rnd() * .4 : pe.th;
      if (pT < th || (pT < .4 && h.length <= 1)) { this.challenge(i); return; }
    }
    if (!h.length) { this.challenge(i); return; }
    const good: number[] = [], bad: number[] = []; h.forEach((c, k) => (isValid(c, this.rank) ? good : bad).push(k));
    let bluff = this.rnd() < pe.bl; if (!good.length) bluff = true; if (!bad.length) bluff = false;
    const mix = (a: number[]) => a.map(x => [this.rnd(), x]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
    let pick: number[];
    if (!bluff) pick = mix(good).slice(0, 1 + Math.floor(this.rnd() * Math.min(2, good.length)));
    else { const b = bad[Math.floor(this.rnd() * bad.length)]; pick = [b, ...mix(h.map((_, k) => k).filter(k => k !== b))].slice(0, 1 + Math.floor(this.rnd() * Math.min(3, h.length))); }
    this.say(i, 'p'); this.play(i, pick);
  }
  view(id: string) {
    const mi = this.players.findIndex(p => p.id === id), me = this.players[mi];
    return { phase: this.phase, rank: this.rank, round: this.round, turn: this.turn, danger: this.danger, pile: this.pileN,
      remaining: this.deadline ? Math.max(0, this.deadline - Date.now()) : 0,
      players: this.players.map(p => ({ id: p.id, name: p.name, avatar: p.avatar, bot: p.bot !== undefined, alive: p.alive, losses: p.losses, cards: p.hand.length, connected: p.connected })),
      hand: me ? me.hand : [], last: this.last ? { p: this.last.p, n: this.last.cards.length } : null, mustLiar: mi >= 0 && this.turn === mi && this.mustLiar(mi) };
  }
}