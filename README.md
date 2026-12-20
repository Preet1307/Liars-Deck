# Liar's Deck — 3D multiplayer bluffing game

Server-authoritative Liar's Deck. Node + Express + Socket.IO + Zod + JWT/bcrypt, optional PostgreSQL via Prisma.
The 3D client (Three.js) is served as static files from `client/` and only renders what the server tells it.

## Run (development)
```bash
npm install
cp .env.example .env        # optional; without DATABASE_URL an in-memory store is used
npm run dev                 # http://localhost:3000
npm test                    # rules simulation + Socket.IO integration test
```
Open the page, register or play as guest, then **Play with bots**, **Play online** (public quick match) or
**Create private room** and share the invite link or 5-letter code.

## Persistence (PostgreSQL)
```bash
# set DATABASE_URL in .env
npm run db:generate && npm run db:push
```
Registered users, match history and the leaderboard are stored; guests and bots are never persisted.

## Deploy
```bash
npm ci && npm run db:generate && npm run build
JWT_SECRET=$(openssl rand -hex 32) DATABASE_URL=... NODE_ENV=production npm start
```
Put it behind HTTPS (Caddy/nginx/Render/Fly). Socket.IO needs WebSocket upgrade enabled on the proxy.
Run **one** instance: rooms live in process memory. Scaling out needs the Socket.IO Redis adapter plus shared room state.
Set `CLIENT_ORIGIN` only if the client is hosted on a different origin.

## Layout
```
shared/rules.ts        deck, jokers, truthfulness, skull risk (pure)
server/src/match.ts    authoritative match engine, turn timers, bots, per-player views
server/src/bots.ts     four bot personalities and dialogue
server/src/index.ts    REST auth, rooms, Socket.IO events, validation, reconnection
server/src/store.ts    memory + Prisma stores
server/prisma/         schema.prisma
client/index.html      Three.js scene, cards, HUD, lobby (single file)
test/                  sim.ts (rules/invariants), socket.ts (end-to-end)
```

## Security model
- The server shuffles, deals and judges. Clients receive only their own hand; other players' ranks are sent
  solely in the `reveal` event after a challenge.
- Every socket event is Zod-validated; out-of-turn plays, >3 cards, foreign/duplicate indices, challenges with no
  previous play and duplicate challenges are rejected. Passwords use bcrypt; JWTs expire after 12h; auth routes are rate-limited.

## Socket events
Client→server: `room:create|quick|join|leave|ready|profile|addBot`, `game:start|play|liar|rematch`, `chat:send`.
Server→client: `room` (lobby), `state` (your private view), `ev` (animation events), `chat`.
Disconnected players get a 6s turn clock; leaving mid-match hands your seat to a bot.

## Known gaps / to replace
- Client is vanilla Three.js in one file, not React/R3F/Zustand/Tailwind. The server protocol is client-agnostic, so a port is mechanical.
- Models are procedural primitives and textures are canvas-drawn; audio is synthesised (swap in Howler + licensed assets).
- No camera-sensitivity setting; instancing/LOD not implemented. Client has not been profiled on low-end devices.