// Integration: real HTTP + Socket.IO. A human plays random legal moves against 2 bots until the match ends.
import { spawn } from 'node:child_process'; import { io } from 'socket.io-client'; import assert from 'node:assert';
const PORT = 3999, srv = spawn(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], { env: { ...process.env, PORT: String(PORT), GAME_SPEED: '0.004', JWT_SECRET: 'test' }, stdio: 'pipe' });
await new Promise<void>(r => srv.stdout.on('data', d => String(d).includes('on http') && r()));
const base = `http://localhost:${PORT}`, j = (p: string, b?: object) => fetch(base + '/api/' + p, { method: b ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json()) as Promise<any>;
const reg = await j('register', { name: 'tester one', password: 'hunter2hunter2' }); assert.ok(reg.token);
assert.ok((await j('register', { name: 'x', password: 'short' })).error); assert.ok((await j('login', { name: 'tester one', password: 'wrongwrong' })).error);
assert.ok((await j('login', { name: 'tester one', password: 'hunter2hunter2' })).token);
assert.throws(() => { throw new Error('x'); }); const bad = io(base, { auth: { token: 'nope' } }); await new Promise<void>(r => bad.on('connect_error', () => r())); bad.close();
const s = io(base, { auth: { token: reg.token } }); await new Promise<void>(r => s.on('connect', () => r()));
const ack = (e: string, d: object = {}) => new Promise<any>(r => s.emit(e, d, r));
let st: any, over = false; s.on('state', v => { st = v; act(); }); s.on('ev', (e: any) => { if (e.t === 'over') over = true; });
function act() { if (!st || st.phase !== 'turn') return; const me = st.players.findIndex((p: any) => p.id === reg.user.id); if (st.turn !== me) return; if (st.mustLiar || (st.last && Math.random() < .4)) ack('game:liar'); else ack('game:play', { cards: [0] }); }
const r = await ack('room:create', { bots: 2, danger: .33, autostart: true }); assert.ok(r.ok);
assert.equal((await ack('game:liar')).ok, false, 'cannot liar when it is not your turn or nothing to challenge');
const rtcCfg = await j('rtc-config'); assert.ok(Array.isArray(rtcCfg.iceServers) && rtcCfg.iceServers.length >= 1, 'rtc config');
let gotChat: any = null; s.once('chat', c => gotChat = c);
assert.ok((await ack('chat:send', { text: 'hello table' })).ok, 'chat send');
await new Promise(r => setTimeout(r, 80)); assert.equal(gotChat?.text, 'hello table'); assert.ok(typeof gotChat?.ts === 'number');
assert.equal((await ack('rtc:offer', { to: 'nobody', sdp: { type: 'offer', sdp: 'v=0' } })).ok, false, 'cannot signal before joining voice');
const vj = await ack('rtc:join'); assert.ok(vj.ok && Array.isArray(vj.peers), 'rtc join');
assert.equal((await ack('rtc:offer', { to: 'nobody', sdp: { type: 'offer', sdp: 'v=0' } })).ok, false, 'cannot signal unknown peer');
assert.ok((await ack('rtc:leave')).ok, 'rtc leave');
const t0 = Date.now(); while (!over && Date.now() - t0 < 60000) await new Promise(r => setTimeout(r, 100)); assert.ok(over, 'match finished');
const lb = await j('leaderboard'); assert.ok(Array.isArray(lb)); console.log('socket OK'); s.close(); srv.kill(); process.exit(0);