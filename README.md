# Krikbuzz Live

A real-time, mobile-first AI cricket match centre built for the **AccioJob India AI Open — Round 2 (Full Stack Developer)**.

Fans open the same live T20 match (`demo`), receive every delivery over WebSockets in under 1 second, automatically catch up without missing a ball after network drops, predict upcoming overs on a live leaderboard, chat with hybrid AI moderation, ask grounded stats questions (including voice input), and read async AI ball commentary plus innings summaries.

---

## Tech Stack

- **Runtime:** Node.js (`>=20`, single service)
- **API & Realtime:** Express + `ws` (native WebSockets)
- **Database:** MongoDB Atlas via Mongoose
- **Auth:** JWT Bearer tokens + `bcryptjs` password hashing (roles: `fan`, `admin`)
- **AI (LLM):** Groq Chat Completions API (`GROQ_MODEL` env var, default `qwen/qwen3.8-27b`)
- **Frontend:** Plain mobile-first HTML/CSS/JS served directly by Express (no build step)
- **Tests:** Native `node:test` unit & contract tests + 50-client WebSocket fan-out/replay harness

---

## Quick Start (Local)

1. **Clone and install**
   ```bash
   git clone https://github.com/md-z-ishan/krikbuzz-live.git
   cd krikbuzz-live
   npm install
   ```

2. **Configure environment variables**
   ```bash
   cp .env.example .env
   ```
   Fill in `.env` with your own values (never commit `.env`):
   - `MONGODB_URI` — MongoDB Atlas connection string
   - `JWT_SECRET` — long random string for signing JWTs
   - `ADMIN_EMAIL` / `ADMIN_PASSWORD` — seeded admin account credentials
   - `GROQ_API_KEY` — Groq API key (optional locally; gracefully falls back to templates/keyword routing if absent)
   - `GROQ_MODEL` — e.g. `qwen/qwen3.8-27b`
   - `BALL_INTERVAL_MS` — simulator interval in ms (default `2500`, always `<= 3000`)

3. **Run the server**
   ```bash
   npm start
   ```
   Open `http://localhost:3000`.

4. **Deploy on Render (Web Service)**
   - Connect this public GitHub repo
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Environment Variables:** add all keys from `.env.example` (Render provides `PORT` automatically)

---

## Environment Variables (`.env.example`)

| Variable | Required | Description |
|---|---|---|
| `PORT` | No | Server port (default `3000`, Render injects automatically) |
| `MONGODB_URI` | Yes | MongoDB Atlas URI |
| `JWT_SECRET` | Yes | Secret for signing JWT Bearer tokens |
| `ADMIN_EMAIL` | Yes | Email for server-seeded admin account |
| `ADMIN_PASSWORD` | Yes | Password for server-seeded admin account |
| `GROQ_API_KEY` | Yes (for AI) | Groq API key; template/keyword fallback if omitted |
| `GROQ_MODEL` | No | Model name (default `qwen/qwen3.8-27b`) |
| `BALL_INTERVAL_MS` | No | Demo ball interval in ms (default `2500`) |

---

## Test Logins (Throwaway Demo Accounts)

- **Fan account:** Sign up directly in the UI or via `POST /api/auth/signup` (every signup is strictly assigned role `fan`). Example: `fan.demo@krikbuzz.live` / *(created during demo or your own signup)*.
- **Admin account:** Seeded automatically on startup from `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment variables (never hardcoded in source control).

---

## Required API & WebSocket Contract

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /api/health` | Public | Returns `{"status":"ok"}` |
| `POST /api/auth/signup` | Public | `{email, password, name}` → `{"token","user"}` (role enforced as `fan`) |
| `POST /api/auth/login` | Public | `{email, password}` → `{"token","user"}` |
| `GET /api/matches` | Public | Lists live matches including `demo` and live scorecard |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{"balls":[...]}` strictly after `seq` |
| `GET /api/matches/:id/scorecard` | Public | Detailed scorecard, active batters/bowler, `nextPredictableOver` |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Sends `{"type":"ball","seq":...}` in order; replays missed balls with live buffer merge |
| `POST /api/matches/:id/predictions` | Bearer | `{innings, over, bucket}` (`0-5`, `6-10`, `11+`); `over` is 0-indexed |
| `GET /api/matches/:id/leaderboard` | Public | Live ranked prediction leaderboard |
| `POST /api/matches/:id/chat` | Bearer | `{text}`; rate-limited (5 msg / 10s → `429`), moderated (`422`) |
| `POST /api/matches/:id/ask` | Public | `{question}` → `{"answer":"...","intent":"...","source":"..."}` |
| `POST /api/matches/:id/simulate` | Admin | Server-enforced `role === "admin"` (`403` for fans) |

---

## Feature Status (Honest Checklist)

| Feature | Status | Details |
|---|---|---|
| **M1 Auth & roles** | ✅ Complete | JWT Bearer, bcrypt hash, fan-only signup, env-seeded admin, server-enforced `403` |
| **M2 Live feed & scorecard** | ✅ Complete | Always-live `demo` match (2.5s), atomic monotonic `seq`, `matchNumber` loop isolation, pure scorecard |
| **M3 Realtime WS & replay** | ✅ Complete | Room fan-out, ping/pong heartbeat, buffer-then-DB-replay-then-flush (no gaps/duplicates), auto-reconnect |
| **M4 Predictions & leaderboard** | ✅ Complete | Lock when ball 1 of over is bowled (`409`), unique Mongo index, 10/3/0 scoring, live WS leaderboard |
| **M5 Fan chat** | ✅ Complete | Realtime room broadcast, 5 msg/10s sliding window (`429`), English + Hinglish list + Groq AI moderation (`422`) |
| **M6 AI commentary & Ask** | ✅ Complete | Non-blocking async commentary with template fallback; Ask LLM picks intent only, code computes numbers |
| **M7 Mobile-first UI & a11y** | ✅ Complete | Dark turf theme, loading/empty/error/reconnecting states, keyboard tabs, `aria-live` scoreboard |
| **G2 AI innings summary** | ✅ Complete | 3 grounded highlights saved on innings completion and broadcast over WS |
| **Bonus: Voice Ask** | ✅ Complete | Browser Web Speech API mic input in Ask tab |
| **Bonus: Offline PWA** | ✅ Complete | `manifest.json` + `sw.js` caches app shell, latest scorecard, and balls for offline reads |
| **Bonus: Wicket alerts** | ✅ Complete | Browser Notification API toggle in header triggers instant alert on live wickets |
| **G1 Redis pub/sub** | ⏭️ Skipped | Deliberately skipped for single-instance Render deploy; documented in `ARCHITECTURE.md` |

---

## Running Tests

```bash
# Unit tests (scorecard, prediction scoring, moderation, keyword intent)
npm test

# Contract tests against a running server
BASE_URL=http://localhost:3000 npm run test:contract

# 50-client WebSocket fan-out (<1s) + reconnect replay test
BASE_URL=http://localhost:3000 npm run test:ws
```

---

## AI Usage Log

- **Tools used:** Antigravity (AI coding assistant) for scaffolding, refactoring, test authoring, and documentation drafting.
- **Verification:** All generated backend/frontend logic was syntax-checked and unit-tested (`npm test`: 6/6 passing, including catching a normalization bug where stretched profanity like `fuuuuck` collapsed to `fuuck` instead of `fuck`).
- **Runtime AI usage:** Groq API (`qwen/qwen3.8-27b`) powers one-line ball commentary (skipped when 0 fans connected), second-stage chat moderation, intent-only classification for "Ask the match", and 3-bullet innings summaries. Every AI call has a deterministic fallback and strict timeout so the live cricket feed is never blocked.
