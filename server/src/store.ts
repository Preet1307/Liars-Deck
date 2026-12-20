import type { Result } from './match.js';
export interface UserRec { id: string; name: string; hash: string; avatar: number }
export interface Store {
  create(name: string, hash: string): Promise<UserRec>; byName(n: string): Promise<UserRec | null>; byId(id: string): Promise<UserRec | null>;
  setAvatar(id: string, a: number): Promise<void>; record(r: Result): Promise<void>;
  board(): Promise<{ name: string; wins: number; games: number }[]>;
  history(id: string): Promise<{ at: string; won: boolean; rounds: number; caught: number }[]>;
}
const reg = (id: string) => !id.startsWith('g_') && !id.startsWith('bot_'); // guests and bots are never persisted

/** In-memory store: used when DATABASE_URL is unset (development, tests). */
function memory(): Store {
  const users = new Map<string, UserRec>(), rows: { id: string; name: string; at: Date; won: boolean; rounds: number; caught: number }[] = [];
  return {
    async create(name, hash) { const u = { id: 'u_' + users.size + Date.now(), name, hash, avatar: 0 }; users.set(u.id, u); return u; },
    async byName(n) { return [...users.values()].find(u => u.name.toLowerCase() === n.toLowerCase()) ?? null; },
    async byId(id) { return users.get(id) ?? null; },
    async setAvatar(id, a) { const u = users.get(id); if (u) u.avatar = a; },
    async record(r) { r.players.forEach(p => { if (reg(p.id) && !p.bot) rows.push({ id: p.id, name: p.name, at: new Date(), won: p.won, rounds: r.rounds, caught: p.caught }); }); },
    async board() { const m = new Map<string, { name: string; wins: number; games: number }>(); rows.forEach(x => { const e = m.get(x.id) ?? { name: x.name, wins: 0, games: 0 }; e.games++; if (x.won) e.wins++; m.set(x.id, e); }); return [...m.values()].sort((a, b) => b.wins - a.wins).slice(0, 20); },
    async history(id) { return rows.filter(x => x.id === id).slice(-20).reverse().map(x => ({ at: x.at.toISOString(), won: x.won, rounds: x.rounds, caught: x.caught })); },
  };
}
/** PostgreSQL via Prisma (run `npm run db:push` once). */
async function prisma(): Promise<Store> {
  const mod: any = await import('@prisma/client'); const db = new mod.PrismaClient();
  return {
    create: async (name, hash) => { const u = await db.user.create({ data: { name, passwordHash: hash } }); return { id: u.id, name: u.name, hash: u.passwordHash, avatar: u.avatar }; },
    byName: async n => { const u = await db.user.findFirst({ where: { name: { equals: n, mode: 'insensitive' } } }); return u && { id: u.id, name: u.name, hash: u.passwordHash, avatar: u.avatar }; },
    byId: async id => { const u = await db.user.findUnique({ where: { id } }); return u && { id: u.id, name: u.name, hash: u.passwordHash, avatar: u.avatar }; },
    setAvatar: async (id, avatar) => { await db.user.update({ where: { id }, data: { avatar } }); },
    record: async r => { await db.match.create({ data: { rounds: r.rounds, players: { create: r.players.map(p => ({ userId: reg(p.id) && !p.bot ? p.id : null, name: p.name, won: p.won, challenges: p.calls, caught: p.caught, spared: p.spared })) } } }); },
    board: async () => { const us = await db.user.findMany({ include: { matches: { select: { won: true } } } }); return us.map((u: any) => ({ name: u.name, games: u.matches.length, wins: u.matches.filter((m: any) => m.won).length })).filter((u: any) => u.games).sort((a: any, b: any) => b.wins - a.wins).slice(0, 20); },
    history: async id => (await db.matchPlayer.findMany({ where: { userId: id }, include: { match: true }, orderBy: { match: { createdAt: 'desc' } }, take: 20 })).map((x: any) => ({ at: x.match.createdAt.toISOString(), won: x.won, rounds: x.match.rounds, caught: x.caught })),
  };
}
export const makeStore = async (): Promise<Store> => process.env.DATABASE_URL ? prisma() : memory();