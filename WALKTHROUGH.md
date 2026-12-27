# Krikbuzz Live — Hinglish Walkthrough & Interview Prep Guide

Ye guide tumhe 20-minute AccioMatrix AI walkthrough interview ke liye ready karegi — har file simple Hinglish me samjhai gayi hai, aur neeche exact interview questions + crisp answers hain!

---

## Core Files (Simple Hinglish)

- **`src/config.js`**: Saare env variables (`MONGODB_URI`, `REDIS_URL`, `JWT_SECRET`, `GROQ_API_KEY`, `GROQ_MODEL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `VAPID_*`, `CORS_ORIGIN`) load karta hai. Production me strong `JWT_SECRET` enforce hota hai.
- **`src/models.js`**: 8 MongoDB schemas: `User`, `Match`, `Counter` (atomic monotonic `seq`), `Ball` (including `freeHit`), `Prediction` (compound unique index), `ChatMessage`, `Lease` (multi-instance single-writer simulator ownership), aur `PushSubscription` (background Web Push).
- **`src/middleware/auth.js`**: JWT Bearer token sign & verify karta hai aur `requireRole('admin')` server-side enforce karta hai.
- **`src/lib/scorecard.js`**: Pure JS function — sorted balls leta hai aur exact `runs`, `wickets`, `overs` (legal balls only), `runRate`, `requiredRunRate`, `matchResult` (winner/tie), `freeHitActive`, batters aur bowlers nikalta hai.
- **`src/lib/scoring.js`**: Pure prediction scoring (`0-5`, `6-10`, `11+`): exact = **10 pts**, adjacent = **3 pts**, miss = **0 pts**.
- **`src/lib/ai.js`**: Hardened Groq client (`qwen/qwen3.8-27b`) with:
  - Bounded concurrency limiter (`AI_MAX_CONCURRENCY = 3`)
  - Exponential backoff retry on `HTTP 429`/`5xx`/timeout
  - Prompt-injection `<user_input>` delimiter defense
  - Deterministic template/keyword fallback + safe error logging (no secrets!)
- **`src/lib/ask.js`**: Grounded Q&A — LLM sirf intent & player name pick karta hai (verified against DB players!), JS code exact stats compute karke sentence banata hai.
- **`src/lib/redis.js`**: Separate `pubClient` & `subClient` Redis Pub/Sub connections (`origin`-tagged envelopes to prevent feedback loops) + atomic Lua sliding-window chat rate limiter. Single-instance mode smoothly works when `REDIS_URL` is unset.
- **`src/sim/lease.js`**: MongoDB distributed lease — jab multiple Node instances run karte hain, sirf **ek** instance `demo` match ki ball generate karta hai. Crash hone pe TTL expire hota hai aur standby instance DB se `hydrateState()` karke aage badhta hai.
- **`src/ws/hub.js`**: Native `ws` server with `matchId`/`since` validation (`1008`), 25s ping/pong heartbeat, buffer-then-DB-replay-then-flush reconnect, 1 MB slow-client backpressure guard, aur Redis Pub/Sub integration.
- **`src/sim/simulator.js`**: Always-live `demo` T20 simulator (20 overs, 2.5s interval) with pure `applyDelivery()` helper — extras, strike rotation, end-of-over swap, **free-hit protection on no-balls**, chase win/tie, looping `matchNumber`, and non-blocking async hooks.
- **`src/routes/push.js`**: Optional genuine Web Push (VAPID) API with atomic `lastNotifiedSeq` duplicate prevention and automatic cleanup of expired `404`/`410` subscriptions.
- **`public/`**: Dark stadium-green mobile-first PWA — live scoreboard, **Full Scorecard tab (both innings)**, commentary filters, predictions, leaderboard, chat, Ask AI + Voice Ask, offline service worker (`sw.js`, caches public scorecard/balls only, never auth tokens), and wicket notifications.

---

## Top Interview Questions & Crisp Answers

### 1. "How does a reconnecting fan get missed balls without gaps or duplicates?"
> Jab client `?since=N` se reconnect karta hai, hum socket ko room me add karke `replaying = true` aur `buffer = []` set karte hain. DB query chal rahi hoti hai us beech agar koi live ball aati hai (local ya Redis se), wo seedha bhejne ki jagah `buffer` me queue hoti hai. DB se `seq > N` ascending order me bhej kar `sentSeq` update karte hain, phir `buffer` sort karke sirf `seq > sentSeq` wali balls flush karte hain. Zero gap, zero duplicate.

### 2. "How do you stop the AI from inventing or hallucinating cricket stats?"
> AI ko math karne ya answer likhne ka permission nahi hai. `/ask` me Groq LLM sirf `{ intent, playerName }` JSON return karta hai; `playerName` ko hum DB ke actual players list se verify karte hain. Exact numbers aur sentence hamara deterministic JS code MongoDB balls se calculate karke banata hai. Weather, toss, future winners, ya prompt injection `unsupported` mark hoke refuse ho jaate hain.

### 3. "How did you scale WebSockets across 2 instances with Redis (G1) without duplicate balls?"
> Do cheezein ki: (1) Separate Redis publisher & subscriber connections — har published event pe `origin: instanceId` lagate hain taaki publisher apna hi message wapas broadcast na kare (no feedback loop). (2) MongoDB **single-writer lease** (`src/sim/lease.js`) — multiple instances me se sirf ek instance ball simulate karta hai. MongoDB lease choose kiya instead of Redis-only lock taaki brief Redis blip pe bhi split-brain duplicate balls na banein.

### 4. "How do you prevent duplicate predictions or double-scoring points?"
> Three layers: (1) `Ball.exists({ matchId, matchNumber, innings, over })` se over start hote hi lock (`409`). (2) Mongo compound unique index `(matchId, matchNumber, userId, innings, over)` concurrent requests me sirf 1 insert allow karta hai. (3) `scoreCompletedOver()` atomic `findOneAndUpdate({ _id, scored: false })` use karta hai so repeated/concurrent scoring calls kabhi double points award nahi kar sakte.

### 5. "What breaks first at 100,000 concurrent fans?"
> Sabse pehle single Node.js event loop ka WS socket RAM/bandwidth choke karega. Fix: stateless WS edge pods horizontally scale karo (10–20 pods × 5k–10k sockets) behind L7 LB + Redis Pub/Sub (or NATS/Kafka). Second bottleneck reconnect storms pe MongoDB reads hoga → Redis ring buffer caching latest 500 balls. Third bottleneck in-memory rate limits → Redis Lua sliding window (already implemented!).
