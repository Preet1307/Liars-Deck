import express, { Request, Response, NextFunction } from 'express';
import http from 'node:http'; import path from 'node:path'; import { randomUUID } from 'node:crypto';
import { Server, Socket } from 'socket.io'; import cors from 'cors'; import { z } from 'zod';
import jwt from 'jsonwebtoken'; import bcrypt from 'bcryptjs';
import { Match, MPlayer, Out } from './match.js'; import { PERS } from './bots.js'; import { makeStore } from './store.js';
import { shuffle } from '../../shared/rules.js';

const PORT = +(process.env.PORT || 3000);
const SECRET = process.env.JWT_SECRET || (console.warn('JWT_SECRET not set: using a random dev secret (sessions reset on restart)'), randomUUID() + randomUUID());
const SPEED = +(process.env.GAME_SPEED || 1); // tests set this low
const store = await makeStore();
const app = express(), server = http.createServer(app);
const origin = process.env.CLIENT_ORIGIN || false;
app.use(cors({ origin })); app.use(express.json({ limit: '4kb' }));
const io = new Server(server, { cors: { origin }, maxHttpBufferSize: 1e5 });

/* ---------- auth ---------- */
type U = { id: string; name: string; guest: boolean };
const sign = (u: U) => jwt.sign(u, SECRET, { expiresIn: '12h' });
const verify = (t?: string): U | null => { try { const p = jwt.verify(t || '', SECRET) as U; return { id: p.id, name: p.name, guest: p.guest }; } catch { return null; } };
const nameS = z.string().trim().min(3).max(20).regex(/^[\w .-]+$/, 'Letters, numbers, spaces, . _ - only');
const credS = z.object({ name: nameS, password: z.string().min(8).max(72) });
const hits = new Map<string, { n: number; t: number }>();
const limit = (req: Request, res: Response, next: NextFunction) => { const k = req.ip || '?', now = Date.now(), h = hits.get(k); if (!h || now - h.t > 60000) hits.set(k, { n: 1, t: now }); else if (++h.n > 20) return void res.status(429).json({ error: 'Too many attempts. Wait a minute.' }); next(); };
const bad = (res: Response, e: z.ZodError) => res.status(400).json({ error: e.issues[0]?.message || 'Invalid input' });

app.post('/api/guest', limit, (req, res) => {
  const p = z.object({ name: nameS.optional() }).safeParse(req.body); if (!p.success) return bad(res, p.error);
  const user: U = { id: 'g_' + randomUUID().slice(0, 8), name: p.data.name || 'Guest' + Math.floor(1000 + Math.random() * 9000), guest: true };
  res.json({ token: sign(user), user });
});
app.post('/api/register', limit, async (req, res) => {
  const p = credS.safeParse(req.body); if (!p.success) return bad(res, p.error);
  if (await store.byName(p.data.name)) return res.status(409).json({ error: 'That name is taken' });
  const u = await store.create(p.data.name, await bcrypt.hash(p.data.password, 11)), user: U = { id: u.id, name: u.name, guest: false };
  res.json({ token: sign(user), user });
});
app.post('/api/login', limit, async (req, res) => {
  const p = credS.safeParse(req.body); if (!p.success) return bad(res, p.error);
  const u = await store.byName(p.data.name);
  if (!u || !(await bcrypt.compare(p.data.password, u.hash))) return res.status(401).json({ error: 'Wrong name or password' });
  const user: U = { id: u.id, name: u.name, guest: false }; res.json({ token: sign(user), user });
});
app.get('/api/me', async (req, res) => {
  const u = verify(req.headers.authorization?.replace('Bearer ', '')); if (!u) return res.status(401).json({ error: 'Not signed in' });
  if (u.guest) return res.json({ user: u, history: [] });
  const rec = await store.byId(u.id), history = await store.history(u.id);
  res.json({ user: { ...u, avatar: rec?.avatar ?? 0 }, history, wins: history.filter(h => h.won).length, games: history.length });
});
app.get('/api/leaderboard', async (_req, res) => res.json(await store.board()));
const DEFAULT_ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
const ICE_SERVERS = (() => {
  const list: Record<string, unknown>[] = [];
  if (process.env.ICE_SERVERS) {
    try {
      const v = JSON.parse(process.env.ICE_SERVERS);
      if (Array.isArray(v) && v.length) list.push(...v);
    } catch {
      console.warn('Invalid ICE_SERVERS JSON; using default STUN');
    }
  }
  if (!list.length) list.push(...DEFAULT_ICE);
  if (process.env.TURN_URL) {
    const urls = process.env.TURN_URL.split(',').map(s => s.trim()).filter(Boolean);
    if (urls.length) {
      const entry: Record<string, unknown> = { urls };
      if (process.env.TURN_USERNAME) entry.username = process.env.TURN_USERNAME;
      if (process.env.TURN_CREDENTIAL) entry.credential = process.env.TURN_CREDENTIAL;
      list.push(entry);
    }
  }
  return list;
})();
const HAS_TURN = ICE_SERVERS.some(s => {
  const u = (s as { urls?: string | string[] }).urls;
  return (Array.isArray(u) ? u : [u]).some(x => typeof x === 'string' && /^turns?:/i.test(x));
});
app.get('/api/rtc-config', (_req, res) => res.json({ iceServers: ICE_SERVERS, hasTurn: HAS_TURN }));
app.use(express.static(path.join(process.cwd(), 'client')));

/* ---------- rooms ---------- */
interface Member { id: string; name: string; avatar: number; ready: boolean; connected: boolean; voice?: boolean; bot?: number; sid?: string; dcAt?: number }
interface Room { code: string; host: string; pub: boolean; danger: number; members: Member[]; match?: Match; status: 'lobby' | 'playing' | 'over' }
const rooms = new Map<string, Room>(), userRoom = new Map<string, string>();
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => { for (;;) { const c = Array.from({ length: 5 }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join(''); if (!rooms.has(c)) return c; } };
const roomView = (r: Room) => ({ code: r.code, host: r.host, status: r.status, danger: r.danger, members: r.members.map(m => ({ id: m.id, name: m.name, avatar: m.avatar, ready: m.ready, connected: m.connected, voice: !!m.voice, bot: m.bot !== undefined })) });
const pushRoom = (r: Room) => io.to(r.code).emit('room', roomView(r));
const humans = (r: Room) => r.members.filter(m => m.bot === undefined);
function addBot(r: Room) { const used = r.members.map(m => m.bot); const i = [0, 1, 2, 3].find(k => !used.includes(k)); if (i === undefined) return; r.members.push({ id: 'bot_' + i + r.code, name: PERS[i].n, avatar: PERS[i].av, ready: true, connected: true, bot: i }); }
function destroy(r: Room) { r.match?.dispose(); rooms.delete(r.code); r.members.forEach(m => userRoom.delete(m.id)); }
function outFor(r: Room): Out {
  return {
    ev: e => io.to(r.code).emit('ev', e),
    sync: () => { if (!r.match) return; for (const m of r.members) if (m.sid && m.bot === undefined) io.to(m.sid).emit('state', r.match.view(m.id)); },
    finish: res => { r.status = 'over'; store.record(res).catch(e => console.error('record failed', e)); pushRoom(r); },
  };
}
function startMatch(r: Room) {
  const players: MPlayer[] = shuffle(r.members).map(m => ({ id: m.id, name: m.name, avatar: m.avatar, bot: m.bot, hand: [], alive: true, losses: 0, connected: m.connected, st: { calls: 0, caught: 0, spared: 0 } }));
  r.match?.dispose(); r.match = new Match(players, r.danger, outFor(r), SPEED); r.status = 'playing'; pushRoom(r); r.match.start();
}
function removeMember(r: Room, id: string) {
  const m = r.members.find(x => x.id === id); if (!m) return;
  if (m.voice) io.to(r.code).emit('rtc:peer', { id: m.id, on: false });
  r.members = r.members.filter(x => x !== m); userRoom.delete(id);
  if (r.match && r.status === 'playing') r.match.replaceWithBot(id);
  if (!humans(r).length) return destroy(r);
  if (r.host === id) r.host = humans(r)[0].id;
  pushRoom(r);
}
function joinRoom(r: Room, s: Socket) {
  const u: U = s.data.user, ex = r.members.find(m => m.id === u.id);
  if (!ex) { if (r.status !== 'lobby') throw new Error('That match has already started'); if (r.members.length >= 4) throw new Error('Room is full'); r.members.push({ id: u.id, name: u.name, avatar: 0, ready: false, connected: true, sid: s.id }); }
  else { if (ex.voice) { ex.voice = false; io.to(r.code).emit('rtc:peer', { id: ex.id, on: false }); } ex.sid = s.id; ex.connected = true; ex.dcAt = undefined; r.match?.setConnected(u.id, true); }
  userRoom.set(u.id, r.code); s.join(r.code); pushRoom(r); if (r.match) s.emit('state', r.match.view(u.id));
}
const ctx = (s: Socket) => { const u: U = s.data.user, r = rooms.get(userRoom.get(u.id) || ''); return { u, r, m: r?.members.find(x => x.id === u.id) }; };

io.use((s, next) => { const u = verify(s.handshake.auth?.token); if (!u) return next(new Error('unauthorized')); s.data.user = u; next(); });
io.on('connection', socket => {
  const { u } = ctx(socket);
  // A second tab or a reconnect replaces the older socket for this user.
  for (const [, o] of io.sockets.sockets) if (o.id !== socket.id && o.data.user?.id === u.id) o.disconnect(true);
  const existing = rooms.get(userRoom.get(u.id) || ''); if (existing) joinRoom(existing, socket); else socket.emit('room', null);

  const on = <T,>(ev: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, fn: (d: T) => object | void) => socket.on(ev, (raw: unknown, ack?: (r: object) => void) => {
    const p = schema.safeParse(raw ?? {}); if (!p.success) return ack?.({ ok: false, error: 'Invalid request' });
    try { ack?.(fn(p.data) ?? { ok: true }); } catch (e) { ack?.({ ok: false, error: (e as Error).message }); }
  });
  const need = () => { const c = ctx(socket); if (!c.r || !c.m) throw new Error('You are not in a room'); return { r: c.r, m: c.m }; };

  on('room:create', z.object({ bots: z.number().int().min(0).max(3).default(0), danger: z.number().min(0.05).max(0.4).default(1 / 6), pub: z.boolean().default(false), autostart: z.boolean().default(false) }), d => {
    if (userRoom.has(u.id)) throw new Error('Leave your current room first');
    const r: Room = { code: newCode(), host: u.id, pub: d.pub, danger: d.danger, members: [], status: 'lobby' }; rooms.set(r.code, r);
    joinRoom(r, socket); const me = r.members[0]; me.ready = true; for (let i = 0; i < d.bots; i++) addBot(r);
    if (d.autostart && r.members.length >= 2) startMatch(r); else pushRoom(r); return { ok: true, code: r.code };
  });
  on('room:quick', z.object({}), () => {
    if (userRoom.has(u.id)) throw new Error('Leave your current room first');
    const r = [...rooms.values()].find(x => x.pub && x.status === 'lobby' && x.members.length < 4);
    if (r) { joinRoom(r, socket); return { ok: true, code: r.code }; }
    const n: Room = { code: newCode(), host: u.id, pub: true, danger: 1 / 6, members: [], status: 'lobby' }; rooms.set(n.code, n); joinRoom(n, socket); n.members[0].ready = true; pushRoom(n); return { ok: true, code: n.code };
  });
  on('room:join', z.object({ code: z.string().trim().toUpperCase().length(5) }), d => {
    if (userRoom.has(u.id) && userRoom.get(u.id) !== d.code) throw new Error('Leave your current room first');
    const r = rooms.get(d.code); if (!r) throw new Error('No room with that code'); joinRoom(r, socket); return { ok: true, code: r.code };
  });
  on('room:leave', z.object({}), () => { const { r, m } = need(); if (m.voice) { m.voice = false; io.to(r.code).emit('rtc:peer', { id: m.id, on: false }); } socket.leave(r.code); removeMember(r, m.id); socket.emit('room', null); });
  on('room:ready', z.object({ ready: z.boolean() }), d => { const { r, m } = need(); if (r.status !== 'lobby') throw new Error('Match in progress'); m.ready = d.ready; pushRoom(r); });
  on('room:profile', z.object({ avatar: z.number().int().min(0).max(5) }), d => { const { r, m } = need(); if (r.status === 'playing') throw new Error('Match in progress'); m.avatar = d.avatar; if (!u.guest) void store.setAvatar(u.id, d.avatar); pushRoom(r); });
  on('room:addBot', z.object({}), () => { const { r } = need(); if (r.host !== u.id || r.status !== 'lobby') throw new Error('Only the host can add bots in the lobby'); if (r.members.length >= 4) throw new Error('Room is full'); addBot(r); pushRoom(r); });
  on('game:start', z.object({}), () => {
    const { r } = need(); if (r.host !== u.id) throw new Error('Only the host can start'); if (r.status !== 'lobby') throw new Error('Already started');
    if (r.members.length < 2) throw new Error('Need at least 2 players'); if (humans(r).some(m => !m.ready)) throw new Error('Everyone must be ready'); startMatch(r);
  });
  on('game:rematch', z.object({}), () => { const { r } = need(); if (r.host !== u.id || r.status !== 'over') throw new Error('Only the host can start a rematch'); r.members = r.members.filter(m => m.bot !== undefined || m.connected); r.members.forEach(m => { if (m.bot === undefined) m.ready = m.id === r.host; }); r.match?.dispose(); r.match = undefined; r.status = 'lobby'; pushRoom(r); });
  const seat = () => { const { r } = need(); if (!r.match) throw new Error('No match running'); const i = r.match.players.findIndex(p => p.id === u.id); if (i < 0) throw new Error('You are not in this match'); return { m: r.match, i }; };
  on('game:play', z.object({ cards: z.array(z.number().int()).min(1).max(3) }), d => { const { m, i } = seat(); const e = m.play(i, d.cards); return e ? { ok: false, error: e } : { ok: true }; });
  on('game:liar', z.object({}), () => { const { m, i } = seat(); const e = m.challenge(i); return e ? { ok: false, error: e } : { ok: true }; });
  on('chat:send', z.object({ text: z.string().trim().min(1).max(200) }), d => {
    const { r, m } = need(); const now = Date.now(); if (now - (socket.data.lastChat || 0) < 800) throw new Error('Slow down'); socket.data.lastChat = now;
    io.to(r.code).emit('chat', { id: u.id, name: u.name, avatar: m.avatar, text: d.text, ts: now });
  });
  const sdpS = z.object({ type: z.enum(['offer', 'answer', 'pranswer', 'rollback']), sdp: z.string().max(40000).optional() });
  const iceS = z.object({ candidate: z.string().max(4000), sdpMid: z.string().nullable().optional(), sdpMLineIndex: z.number().int().nullable().optional(), usernameFragment: z.string().nullable().optional() });
  const rtcPeer = (to: string) => {
    const { r, m } = need(); if (!m.voice) throw new Error('Join voice first');
    const t = r.members.find(x => x.id === to && x.bot === undefined && x.connected && x.voice && x.sid);
    if (!t || !t.sid) throw new Error('Peer is not in voice');
    return { t };
  };
  on('rtc:join', z.object({}), () => {
    const { r, m } = need();
    const peers = r.members.filter(x => x.id !== m.id && x.bot === undefined && x.connected && x.voice).map(x => x.id);
    m.voice = true; pushRoom(r); socket.to(r.code).emit('rtc:peer', { id: m.id, on: true });
    return { ok: true, peers };
  });
  on('rtc:leave', z.object({}), () => {
    const { r, m } = need();
    if (m.voice) { m.voice = false; pushRoom(r); socket.to(r.code).emit('rtc:peer', { id: m.id, on: false }); }
  });
  on('rtc:offer', z.object({ to: z.string().min(1).max(64), sdp: sdpS }), d => { const { t } = rtcPeer(d.to); io.to(t.sid!).emit('rtc:offer', { from: u.id, sdp: d.sdp }); });
  on('rtc:answer', z.object({ to: z.string().min(1).max(64), sdp: sdpS }), d => { const { t } = rtcPeer(d.to); io.to(t.sid!).emit('rtc:answer', { from: u.id, sdp: d.sdp }); });
  on('rtc:ice', z.object({ to: z.string().min(1).max(64), candidate: iceS }), d => { const { t } = rtcPeer(d.to); io.to(t.sid!).emit('rtc:ice', { from: u.id, candidate: d.candidate }); });
  socket.on('disconnect', () => {
    const { r, m } = ctx(socket); if (!r || !m || m.sid !== socket.id) return; // a newer socket already took over
    m.connected = false; m.dcAt = Date.now(); if (m.voice) { m.voice = false; socket.to(r.code).emit('rtc:peer', { id: m.id, on: false }); }
    r.match?.setConnected(m.id, false); pushRoom(r);
  });
});
setInterval(() => { // drop abandoned players and rooms
  const now = Date.now();
  for (const r of [...rooms.values()]) { for (const m of [...r.members]) if (m.bot === undefined && !m.connected && m.dcAt && now - m.dcAt > (r.status === 'playing' ? 120000 : 60000)) removeMember(r, m.id); }
}, 15000).unref();
server.listen(PORT, () => console.log(`Liar's Deck on http://localhost:${PORT} (${process.env.DATABASE_URL ? 'PostgreSQL' : 'in-memory store'})`));
