// Pure rules shared by server and tests. No I/O, no randomness except the injected rnd.
export type Rank = 'K' | 'Q' | 'A' | 'J';
export const HAND = 5, MAX_PLAY = 3;
export const TABLE_RANKS: Rank[] = ['K', 'Q', 'A'];
/** 6 Kings, 6 Queens, 6 Aces, 2 Jokers = 20 cards */
export const makeDeck = (): Rank[] => { const d: Rank[] = []; TABLE_RANKS.forEach(r => { for (let i = 0; i < 6; i++) d.push(r); }); d.push('J', 'J'); return d; };
export function shuffle<T>(a: T[], rnd: () => number = Math.random): T[] { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; }
/** Jokers are wild: they count as the table rank. */
export const isValid = (c: Rank, table: Rank) => c === 'J' || c === table;
export const isTruthful = (cs: Rank[], table: Rank) => cs.every(c => isValid(c, table));
/** Elimination risk grows with each lost challenge; capped so a fifth loss is not a certain death. */
export const skullRisk = (losses: number, base: number) => Math.min(0.85, base * losses);