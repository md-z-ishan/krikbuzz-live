# Krikbuzz Live

A real-time, mobile-first AI cricket match centre built for the **AccioJob India AI Open — Round 2 (Full Stack Developer)**.

- **GitHub:** https://github.com/md-z-ishan/krikbuzz-live
- **Submitted Live URL:** https://krikbuzz-live-6owo.onrender.com *(baseline `main` @ `498631e`)*

Fans open the same simulated live T20 match (`demo`), receive every delivery over WebSockets in under 1 second, automatically catch up without missing a ball after network drops, predict upcoming overs on a live leaderboard, chat with hybrid AI moderation, ask grounded stats questions (including voice input), view the full scorecard, and receive async AI ball commentary plus innings summaries.

---

## Tech Stack

- **Backend:** Node.js (`>=20`) + Express + `ws` (native WebSockets)
- **Database:** MongoDB Atlas / local MongoDB via Mongoose
- **Auth:** JWT Bearer tokens + `bcryptjs` password hashing (`fan`, `admin`)
- **AI (LLM):** Groq Chat Completions API (`GROQ_MODEL`, default `qwen/qwen3.8-27b`)
- **Distributed Sync (G1):** Redis Pub/Sub (`redis` package) + MongoDB single-writer simulator lease + Redis Lua sliding-window chat rate limit
- **Frontend:** Mobile-first HTML/CSS/Vanilla JS served directly by Express (no build step)
- **PWA / Bonus:** Service Worker (`public/sw.js`), Web App Manifest, Web Speech API voice input, Browser Notification API + optional genuine Web Push (VAPID via `web-push`)
- **Tests & CI:** Native `node:test`, GitHub Actions CI (`.github/workflows/ci.yml`), optional ARM64 `docker-compose.yml`

---

## Quick Start (Single-Instance Mode)

```bash
git clone https://github.com/md-z-ishan/krikbuzz-live.git
cd krikbuzz-live
npm install
cp .env.example .env   # fill in MONGODB_URI, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, GROQ_API_KEY
npm start
```
Open `http://localhost:3000`. Leave `REDIS_URL` empty to run in single-instance mode.

---

## Two-Instance Redis Pub/Sub Setup (G1 — MacBook Air M4 / Local Dev)

1. **Start isolated MongoDB and Redis** (either via Homebrew or ARM64 Docker Compose):
   ```bash
   # Option A: Homebrew
   brew install redis
   redis-server --port 6379 --daemonize yes
   mongod --dbpath /tmp/krikbuzz-dev-mongo --port 27018 --bind_ip 127.0.0.1 --fork --logpath /tmp/krikbuzz-dev-mongo.log

   # Option B: Docker Compose (optional, ARM64-compatible)
   docker compose up -d
   ```

2. **Launch Instance A (`:3000`) and Instance B (`:3001`)** pointing to the same MongoDB & Redis:
   ```bash
   # Terminal 1 — Instance A
   PORT=3000 INSTANCE_ID=inst-a MONGODB_URI=mongodb://127.0.0.1:27018/krikbuzz_dev REDIS_URL=redis://127.0.0.1:6379 JWT_SECRET=dev-secret-change-me-at-least-24-chars ADMIN_EMAIL=admin@krikbuzz.live ADMIN_PASSWORD=DevAdminPassword123! npm start

   # Terminal 2 — Instance B
   PORT=3001 INSTANCE_ID=inst-b MONGODB_URI=mongodb://127.0.0.1:27018/krikbuzz_dev REDIS_URL=redis://127.0.0.1:6379 JWT_SECRET=dev-secret-change-me-at-least-24-chars ADMIN_EMAIL=admin@krikbuzz.live ADMIN_PASSWORD=DevAdminPassword123! npm start
   ```

3. **Verify status** on both instances: `GET http://localhost:3000/api/status` and `GET http://localhost:3001/api/status` — both report `redis.connected: true`, and **exactly one** instance reports `simulatorOwner: true`.

---

## Environment Variables (`.env.example`)

| Variable | Required | Description |
|---|---|---|
| `PORT` | No | Server port (default `3000`; Render injects automatically) |
| `NODE_ENV` | No | Set `production` to enforce strong `JWT_SECRET` (min 24 chars) |
| `MONGODB_URI` | Yes | MongoDB Atlas or local URI |
| `REDIS_URL` | G1 only | Enables Redis Pub/Sub, distributed chat rate limit & single-writer lease |
| `CORS_ORIGIN` | No | Comma-separated allowed origins (defaults to `*` if unset) |
| `JWT_SECRET` | Yes | Secret for signing JWT Bearer tokens |
| `ADMIN_EMAIL` | Yes | Email for server-seeded admin user |
| `ADMIN_PASSWORD` | Yes | Password for admin user (synced automatically on restart if rotated) |
| `GROQ_API_KEY` | AI only | Groq API key; template/keyword fallback when omitted |
| `GROQ_MODEL` | No | Model name (default `qwen/qwen3.8-27b`) |
| `AI_MAX_CONCURRENCY` | No | Bounded concurrent Groq calls (default `3`) |
| `BALL_INTERVAL_MS` | No | Demo ball interval in ms (default `2500`, must be `<= 3000`) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Optional | Enables genuine background Web Push (`npx web-push generate-vapid-keys`) |

---

## Required API & WebSocket Contract

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /api/health` | Public | Returns `{"status":"ok"}` |
| `GET /api/status` | Public | Non-sensitive diagnostics (`redis`, `ws`, `ai`, `simulatorOwner`) |
| `POST /api/auth/signup` | Public | `{email, password, name}` → `{"token","user"}` (role enforced as `fan`) |
| `POST /api/auth/login` | Public | `{email, password}` → `{"token","user"}` |
| `GET /api/matches` | Public | Lists live matches including `demo` and live scorecard |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{"balls":[...]}` strictly after `seq` |
| `GET /api/matches/:id/scorecard` | Public | Detailed scorecard, batters/bowlers, `freeHitActive`, `matchResult` |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Sends `{"type":"ball","seq":...}`; replays missed balls with buffer merge |
| `POST /api/matches/:id/predictions` | Bearer | `{innings, over, bucket}` (`0-5`, `6-10`, `11+`); `over` is 0-indexed |
| `GET /api/matches/:id/leaderboard` | Public | Live ranked prediction leaderboard |
| `POST /api/matches/:id/chat` | Bearer | `{text}`; rate-limited (5 msg / 10s → `429`), moderated (`422`) |
| `POST /api/matches/:id/ask` | Public | `{question}` → `{"answer":"...","intent":"...","source":"..."}` |
| `POST /api/matches/:id/simulate` | Admin | Server-enforced `role === "admin"` (`403` for fans) |
| `GET /api/push/vapid-public-key` | Public | Returns VAPID public key if background Web Push is configured |
| `POST /api/push/subscribe` | Public | Stores Web Push subscription for wicket alerts |
| `DELETE /api/push/unsubscribe` | Public | Removes Web Push subscription |

---

## Running Tests

```bash
# Unit tests (scorecard, simulator edge cases, scoring, moderation, mocked AI)
npm test

# Single-instance contract, security, and 50-client WS tests
BASE_URL=http://127.0.0.1:3000 npm run test:contract
BASE_URL=http://127.0.0.1:3000 npm run test:security
BASE_URL=http://127.0.0.1:3000 npm run test:ws

# Prediction scoring idempotency test (isolated MongoDB)
MONGODB_URI=mongodb://127.0.0.1:27018/krikbuzz_test node --test tests/predictions-idempotency.test.js

# Multi-instance Redis Pub/Sub integration test (two Node instances + Redis + MongoDB)
BASE_A=http://127.0.0.1:3000 BASE_B=http://127.0.0.1:3001 npm run test:multi
```

---

## AI Usage Log

- **Development assistance:** Built with AI-assisted development (an AI coding assistant) used for scaffolding, code auditing, hardening, test authoring, and documentation drafting. All code, tests, and architecture decisions were reviewed and verified.
- **Runtime AI usage:** Groq API (`qwen/qwen3.8-27b` with automatic fallback to `openai/gpt-oss-20b`) powers non-blocking ball commentary, second-stage chat moderation, intent-only classification for "Ask the match", and 3-highlight innings summaries. Quota-aware scheduling (per-model `429` cooldown, 30s commentary spacing, reserved interactive budget), bounded concurrency, prompt-injection delimiters, and deterministic fallbacks ensure reliability.
