<div align="center">

<img src="public/icon.svg" alt="Krikbuzz Live Logo" width="76" height="76" />

# Krikbuzz **Live**

### Real-Time, Mobile-First AI Cricket Match Centre

Built for the **🏆 AccioJob India AI Open — Round 2 (Full Stack Developer)**

<p>
  <a href="https://krikbuzz-live-6owo.onrender.com">
    <img src="https://img.shields.io/badge/LIVE%20DEMO-krikbuzz--live--6owo.onrender.com-00d47e?style=for-the-badge&logo=render&logoColor=white" alt="Live Demo" />
  </a>
  <a href="https://github.com/md-z-ishan/krikbuzz-live/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/md-z-ishan/krikbuzz-live/ci.yml?branch=main&style=for-the-badge&label=CI&color=00c875" alt="CI Status" />
  </a>
  <img src="https://img.shields.io/badge/AccioJob-India%20AI%20Open%20Round%202-ffb703?style=for-the-badge&logo=trophy&logoColor=111" alt="India AI Open Round 2" />
</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A520.19-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/Express-4.x-000000?style=flat-square&logo=express&logoColor=white" alt="Express" />
  <img src="https://img.shields.io/badge/WebSockets-native%20ws-00b4d8?style=flat-square&logo=socket.io&logoColor=white" alt="WebSockets" />
  <img src="https://img.shields.io/badge/MongoDB-Atlas%20%2B%20Mongoose%209-47A248?style=flat-square&logo=mongodb&logoColor=white" alt="MongoDB Atlas" />
  <img src="https://img.shields.io/badge/Redis-Upstash%20TLS%20Pub%2FSub-DC382D?style=flat-square&logo=redis&logoColor=white" alt="Upstash Redis" />
  <img src="https://img.shields.io/badge/AI-Groq%20LLM-f55036?style=flat-square" alt="Groq AI" />
  <img src="https://img.shields.io/badge/PWA-Offline%20Ready-5A0FC8?style=flat-square&logo=pwa&logoColor=white" alt="Offline PWA" />
  <img src="https://img.shields.io/badge/npm%20audit-0%20vulnerabilities-00c875?style=flat-square" alt="Zero Vulnerabilities" />
</p>

<p>
  <a href="#-live-screenshots">Screenshots</a> •
  <a href="#-key-features">Features</a> •
  <a href="#-verified-benchmarks">Benchmarks</a> •
  <a href="#-architecture">Architecture</a> •
  <a href="#-api--websocket-contract">API Contract</a> •
  <a href="#-quick-start">Quick Start</a> •
  <a href="ARCHITECTURE.md">Deep Architecture</a>
</p>

</div>

---

## 🎯 About the Project

**Krikbuzz Live** was engineered for the **AccioJob India AI Open — Round 2 (Full Stack Developer)** challenge: deliver a match centre that fans can keep open on their phone throughout a live T20 match — **sub-second score updates**, **gap-free reconnect replay** when mobile networks drop, **live over predictions**, **AI-moderated fan chat**, **grounded AI commentary & Q&A**, and **multi-instance horizontal scaling with Redis Pub/Sub**.

> **Live Match Notice:** The continuously running `demo` match is a **simulated T20 fixture** (`Mumbai Mavericks vs Chennai Challengers`, 20 overs per innings, 1 delivery every 2.5s, looping infinitely with isolated `matchNumber` tracking and strictly increasing `seq` numbers).

---

## 📸 Live Screenshots

<table>
  <tr>
    <td align="center" width="68%">
      <img src="docs/screenshots/desktop-live-scorecard.jpg" alt="Krikbuzz Live Desktop Live Scoreboard and Full Scorecard" width="100%" />
      <br /><sub><b>Desktop Live Match Centre & Full Scorecard</b> — dark stadium-green theme, real-time WS indicator, crease & bowler stats, and 6-tab navigation</sub>
    </td>
    <td align="center" width="32%">
      <img src="docs/screenshots/mobile-live-view.jpg" alt="Krikbuzz Live Mobile Responsive View" width="100%" />
      <br /><sub><b>Mobile View (390×844, Live Production)</b> — Chase equation, target/RRR pills, AI Innings Summary & zero overflow</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/desktop-offline-pwa.jpg" alt="Krikbuzz Live Offline PWA and Reconnect Replay" width="88%" />
  <br /><sub><b>Offline PWA & Automatic Reconnect Replay</b> — cached app shell and Full Scorecard continue rendering offline while queuing reconnect replay from the exact last received <code>seq</code></sub>
</p>

---

## ✨ Key Features

| Category | Feature | Highlights |
|---|---|---|
| 🔐 **M1 Auth & Roles** | JWT + bcrypt Auth | Server-enforced `fan` and `admin` roles; fan-only signup; admin password synced from env on restart |
| 🏏 **M2 Live Feed** | Always-Live T20 Simulator | `demo` match every `2.5s`, named players, wides/no-balls, **free-hit rule**, strike rotation, end-of-over swap, atomic monotonic `Counter.seq`, `matchNumber` loop isolation |
| ⚡ **M3 Realtime** | Native WS Hub + Replay | Room fan-out, 25s heartbeat, **buffer → DB replay → dedup flush** (zero gaps/duplicates), `1 MB` slow-client backpressure guard |
| 🔮 **M4 Predictions** | Over Bucket Game | `0-5`, `6-10`, `11+` buckets; locked at ball 1 (`409`); unique MongoDB index; idempotent `10 / 3 / 0` scoring; live WS leaderboard |
| 💬 **M5 Fan Chat** | Moderated Realtime Chat | Distributed Redis Lua sliding-window rate limit (**5 msg / 10s → `429`**) + hybrid English/Hinglish word list & Groq AI moderation (**`422`**) |
| 🤖 **M6 AI Engine** | Grounded, Quota-Aware AI | Non-blocking async commentary, **intent-only Ask the Match** (JS computes stats from MongoDB — zero hallucination), prompt-injection delimiters, **`GROQ_FALLBACK_MODEL`**, per-model `429` cooldown, 30s commentary spacing & reserved interactive budget |
| 🎨 **M7 UX & A11y** | Mobile-First Dark Turf UI | Responsive `390px` → desktop, **Full Scorecard** tab, `FREE HIT` indicator, loading/empty/error/offline/reconnecting states, keyboard tabs, `aria-live` scoreboard |
| 🌐 **G1 Scaling** | Redis Pub/Sub (2 Instances) | Separate TLS `pub`/`sub` connections, `origin`-tagged loop prevention, peer discovery (`~1.7%` of Upstash 500k/mo free tier in solo mode), **MongoDB single-writer simulator lease** |
| 📝 **G2 Summary** | AI Innings Summary | 3 grounded highlights saved & broadcast when an innings finishes |
| 🎙️ **Bonus** | Voice Ask | Browser Web Speech API (`en-IN`) mic input with editable transcript |
| 📱 **Bonus** | Offline PWA | Service Worker (`sw.js` v3) caches shell, scorecard & balls; excludes auth, push & private endpoints |
| 🔔 **Bonus** | Wicket Notifications | Genuine background **Web Push (VAPID)** with `lastNotifiedSeq` dedup, expired `410` cleanup & in-page fallback |

---

## 📊 Verified Benchmarks

All metrics below are actual measured results from automated test runs:

| Test Scenario | Environment | Result |
|---|---|---|
| **50 Concurrent WS Clients (Single Instance)** | Local (`node:test` + `ws`) | `50/50` delivered • `0` missing • `0` dupes • **`4ms` spread** • `5ms` max e2e latency |
| **50 Concurrent WS Clients (Cross-Instance)** | 2 Node servers + **Upstash Singapore TLS** | `50/50` delivered • `0` missing • `0` dupes • **`4ms` spread** • `314ms` p50 e2e latency (India ↔ Singapore) |
| **Live Production WSS + Replay** | Render (`https://krikbuzz-live-6owo.onrender.com`) | **`4ms` live e2e** • replay `[3761, 3762]` strictly ordered • `0` HTTP `502`s after SW v3 |
| **Hard-Kill Simulator Failover** | Local 2-instance + MongoDB lease | `inst-a` killed → `inst-b` resumed seamlessly (`seq 106..154`, `STRICT_INC: true`) |
| **Security & Dependencies** | `npm audit --omit=dev` | **`0` vulnerabilities** (`mongoose@9.13.7`) • CSP, `nosniff`, `DENY`, `Referrer-Policy` verified |
| **Automated Unit Suite** | GitHub Actions CI + Local | **`19/19 PASS`** (scorecard, simulator edge cases, AI cooldown/spacing, Redis fallback) |

---

## 🏗️ Architecture

```mermaid
flowchart LR
  Fans["Mobile & Desktop Fans\n(PWA + Auto-Reconnect WS)"] --> Render["Node.js + Express + ws\n(Render / Multi-Instance)"]
  Render <-->|"TLS Pub/Sub + Lua Rate Limit"| Redis[("Upstash Redis\n(krikbuzz:match-events)")]
  Render <-->|"Durable Balls, Atomic Seq,\nLease, Predictions, Push"| Mongo[("MongoDB Atlas\n(TTL Retention)")]
  Render -.->|"Non-Blocking, Quota-Aware"| Groq["Groq LLM API\n(qwen3.8-27b → gpt-oss-20b)"]
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the complete system design, reconnect replay algorithm, single-writer lease trade-offs, security controls, and 100k-fan scaling plan.

---

## 🔌 API & WebSocket Contract

| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /api/health` | Public | Health check → `{"status":"ok"}` |
| `GET /api/status` | Public | Non-sensitive runtime diagnostics (`redis`, `ws`, `ai`, `webPushEnabled`) |
| `POST /api/auth/signup` | Public | Register fan account (`role` always enforced as `"fan"`) |
| `POST /api/auth/login` | Public | Login → `{"token","user"}` (JWT Bearer) |
| `GET /api/matches` | Public | List live matches including `demo` scorecard |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Fetch sequenced balls strictly after `seq` |
| `GET /api/matches/:id/scorecard` | Public | Full scorecard, batters/bowlers, `freeHitActive`, `matchResult` |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Real-time `ball`, `commentary`, `chat`, `leaderboard`, `innings_summary` + replay |
| `POST /api/matches/:id/predictions` | Bearer | `{innings, over, bucket}` (`0-5`, `6-10`, `11+`; `409` locked/duplicate) |
| `GET /api/matches/:id/leaderboard` | Public | Live ranked prediction leaderboard |
| `POST /api/matches/:id/chat` | Bearer | `{text}` — rate limit (`429`) + hybrid moderation (`422`) |
| `POST /api/matches/:id/ask` | Public | `{question}` → grounded `{"answer","intent","source"}` |
| `POST /api/matches/:id/simulate` | Admin | Trigger simulated delivery (`403` for non-admin) |
| `GET /api/push/vapid-public-key` | Public | VAPID public key status for background Web Push |
| `POST /api/push/subscribe` • `DELETE /api/push/unsubscribe` | Public | Manage Web Push subscriptions |

---

## 🚀 Quick Start

### Single-Instance Mode
```bash
git clone https://github.com/md-z-ishan/krikbuzz-live.git
cd krikbuzz-live
npm install
cp .env.example .env   # add MONGODB_URI, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, GROQ_API_KEY
npm start
```

### Two-Instance Redis Mode (G1)
```bash
# Optional ARM64-compatible local infra
docker compose up -d

# Terminal 1 (Instance A)
PORT=3000 INSTANCE_ID=inst-a MONGODB_URI=mongodb://127.0.0.1:27017/krikbuzz REDIS_URL=redis://127.0.0.1:6379 JWT_SECRET=change-me-at-least-24-characters ADMIN_EMAIL=admin@krikbuzz.live ADMIN_PASSWORD=ChangeMeAdmin123! npm start

# Terminal 2 (Instance B)
PORT=3001 INSTANCE_ID=inst-b MONGODB_URI=mongodb://127.0.0.1:27017/krikbuzz REDIS_URL=redis://127.0.0.1:6379 JWT_SECRET=change-me-at-least-24-characters ADMIN_EMAIL=admin@krikbuzz.live ADMIN_PASSWORD=ChangeMeAdmin123! npm start
```

### Test Commands
```bash
npm test                                                              # 19 unit tests
BASE_URL=http://127.0.0.1:3000 npm run test:contract                  # API contract lifecycle
BASE_URL=http://127.0.0.1:3000 npm run test:security                  # Security headers & authz
BASE_URL=http://127.0.0.1:3000 npm run test:ws                        # 50-client WS & replay
BASE_A=http://127.0.0.1:3000 BASE_B=http://127.0.0.1:3001 npm run test:multi  # Redis multi-instance
```

---

## ⚙️ Environment Variables

All configuration keys are documented in [`.env.example`](.env.example) (no secrets are committed):

- **Core:** `PORT`, `NODE_ENV`, `MONGODB_URI`, `JWT_SECRET`, `CORS_ORIGIN`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`
- **AI (Groq):** `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_FALLBACK_MODEL`, `AI_MAX_CONCURRENCY`, `AI_DAILY_BUDGET_PER_MODEL`, `AI_RESERVED_INTERACTIVE`, `AI_COMMENTARY_MIN_INTERVAL_MS`, `AI_COOLDOWN_MS`
- **Realtime & Retention:** `REDIS_URL`, `BALL_INTERVAL_MS`, `BALL_TTL_SECONDS` (`86400`), `CHAT_TTL_SECONDS` (`259200`), `PREDICTION_TTL_SECONDS` (`604800`)
- **Web Push (optional):** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`

---

## 📚 Documentation

- [**ARCHITECTURE.md**](ARCHITECTURE.md) — system diagrams, data models, Redis Pub/Sub, lease trade-offs, replay algorithm, and 100k scaling plan
- [**DEVELOPMENT_AUDIT.md**](DEVELOPMENT_AUDIT.md) — end-to-end verification matrix, live benchmarks, free-tier sustainability math, and security checklist
- [**WALKTHROUGH.md**](WALKTHROUGH.md) — file-by-file walkthrough and technical Q&A guide

---

## 🤖 AI Usage Log

- **Development workflow:** Built with AI-assisted development tools alongside manual architecture design, integration, debugging, testing, and production verification.
- **Runtime AI:** Groq API (`qwen/qwen3.8-27b` with fallback to `openai/gpt-oss-20b`) drives non-blocking commentary, second-stage chat moderation, intent-only Q&A routing, and innings summaries — protected by quota-aware scheduling, cooldown recovery, prompt-injection delimiters, and deterministic fallbacks.

---

<div align="center">
  <sub>Built by <b>MD Zishan</b> for the <b>AccioJob India AI Open — Round 2</b> • Live at <a href="https://krikbuzz-live-6owo.onrender.com">krikbuzz-live-6owo.onrender.com</a></sub>
</div>
