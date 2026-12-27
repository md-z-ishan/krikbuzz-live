# Krikbuzz Live — Architecture & System Design

## 1. System Architecture (Single-Instance & Multi-Instance Redis Mode)

```mermaid
flowchart LR
  subgraph Clients["Fans (Mobile-First PWA)"]
    C1["Fan Browser A\n(Scoreboard / Full Scorecard /\nAsk / Voice / Web Push)"]
    C2["Fan Browser B\n(Auto-reconnect WS)"]
  end

  subgraph Edge["Load Balancer (Production)"]
    LB["L7 LB (HTTPS / WSS)"]
  end

  subgraph Cluster["Stateless Node.js Instances"]
    N1["Instance A (:3000)\nExpress + WS Hub\n(Simulator Lease Owner)"]
    N2["Instance B (:3001)\nExpress + WS Hub\n(Standby Simulator)"]
  end

  subgraph Infra["Shared Data & AI"]
    Mongo[("MongoDB\nUser / Match / Ball / Counter\nLease / Prediction / Chat /\nPushSubscription")]
    Redis[("Redis Pub/Sub + Rate Limit\nChannel: krikbuzz:match-events\nLua Sliding Window")]
    Groq["Groq LLM API\n(qwen/qwen3.8-27b)\nRetry + Concurrency Cap"]
  end

  C1 <--> LB
  C2 <--> LB
  LB <--> N1
  LB <--> N2
  N1 <-->|Pub/Sub (origin-tagged)| Redis
  N2 <-->|Pub/Sub (origin-tagged)| Redis
  N1 <-->|Lease + Durable Balls + Seq| Mongo
  N2 <-->|Replay + Auth + Predictions| Mongo
  N1 -.->|Non-blocking async| Groq
  N2 -.->|Moderation + Ask Intent| Groq
```

---

## 2. Data Model (MongoDB Collections)

1. **`User`**: `{ name, email (unique), passwordHash, role: 'fan' | 'admin' }`. Signup ignores client-supplied role. `seedAdmin()` updates `passwordHash` if `ADMIN_PASSWORD` changes.
2. **`Match`**: `{ matchId (unique), title, venue, teamA/B, teamAShort/BShort, matchNumber, currentInnings, target, totalOvers (20), lastSeq, inningsSummary: { 1, 2 } }`.
3. **`Counter`**: `{ _id: 'ball_seq:<matchId>', seq }`. Updated atomically via `$inc`; `seq` never resets across loops or restarts.
4. **`Ball`**: `{ matchId, matchNumber, seq, innings, over (0-indexed), ballInOver, legal, battingTeam, bowlingTeam, batter, nonStriker, bowler, runsBat, runsExtra, extraType, totalRuns, wicket, wicketType, dismissedBatter, freeHit, eventLabel, commentary, commentarySource, timestamp }`. Unique index `{ matchId: 1, seq: 1 }`.
5. **`Prediction`**: `{ matchId, matchNumber, userId, userName, innings, over, bucket, actualRuns, actualBucket, points (0|3|10), scored }`. Unique index `{ matchId, matchNumber, userId, innings, over }` prevents double predictions across concurrent instances.
6. **`ChatMessage`**: `{ matchId, userId, userName, userRole, text, timestamp }`.
7. **`Lease`**: `{ _id: 'sim_lease:demo', ownerId, expiresAt, updatedAt }`. Single-writer simulator ownership across multiple instances.
8. **`PushSubscription`**: `{ matchId, endpoint (unique), keys: { p256dh, auth }, lastNotifiedSeq }`. Stores genuine Web Push subscriptions with atomic duplicate alert protection and `404`/`410` auto-cleanup.

---

## 3. Multi-Instance Synchronization (G1 — Redis Pub/Sub)

- **Separate Connections:** `src/lib/redis.js` creates dedicated `pubClient` and `subClient` connections using the official `redis` package.
- **No Feedback Loops:** Every published envelope contains `{ origin: instanceId, matchId, message, publishedAt }`. Subscribers skip envelopes where `envelope.origin === self.instanceId` and call `broadcastLocal()` (never re-publish).
- **Synchronized Events:** `ball`, `commentary`, `chat`, `leaderboard`, `innings_summary`, `innings_change`, `match_reset`.
- **Single-Writer Simulator Ownership (`src/sim/lease.js`):** When `REDIS_URL` is configured, instances compete for a MongoDB lease (`ttlMs >= 6000ms`). Only the lease owner generates deliveries; on graceful shutdown (`SIGINT`/`SIGTERM`), the owner releases the lease immediately. If it crashes, the TTL expires and a standby instance acquires, calls `hydrateState()` from MongoDB, and resumes from the exact next `seq`.
  - *Trade-off:* Using a **MongoDB lease** rather than a Redis-only lock prevents split-brain duplicate deliveries even if Redis experiences a brief interruption, since MongoDB is already our durable source of truth.
- **Distributed Rate Limiting:** Chat rate limiting (5 msg / 10s) executes an atomic Redis Lua sorted-set sliding window (`ZREMRANGEBYSCORE`, `ZCARD`, `ZADD`, `PEXPIRE`). When Redis is unavailable, it degrades cleanly to a pruned local in-memory map.
- **Non-durable Pub/Sub:** Redis Pub/Sub never stores history. If a client misses a Redis message during a reconnect or blip, the client reconnects with `since=<lastSeq>` and replays missed deliveries from MongoDB.

---

## 4. Reconnect Replay Algorithm (Zero Gaps, Zero Duplicates)

When a client connects to `/ws?matchId=demo&since=N` (on the same or a **different** Node.js instance):
1. Validate `matchId` (`/^[a-zA-Z0-9_-]{1,64}$/`) and `since >= 0` (close code `1008` if invalid).
2. Add socket to match room with `replaying = true`, `sentSeq = N`, `buffer = []` (capped at 200 messages).
3. Any live `ball` arriving during the DB read (local or remote via Redis) queues into `buffer`.
4. Query MongoDB `Ball.find({ matchId, seq: { $gt: N } }).sort({ seq: 1 }).limit(500)`.
5. Stream DB balls with `seq > sentSeq`, sort and drain `buffer` deduplicating by `seq > sentSeq`, flip `replaying = false`.
6. Emit `{"type":"replay_complete","lastSeq": sentSeq, "truncated": bool}`.
7. Slow clients exceeding `bufferedAmount > 1 MB` are terminated to protect server RAM. 25s `ping`/`pong` heartbeat removes zombie mobile sockets.

---

## 5. AI Grounding, Resilience & Guardrails

- **Bounded Concurrency:** Max `AI_MAX_CONCURRENCY` (default `3`) in-flight Groq requests.
- **Retry with Backoff:** Retries once on `HTTP 429`, `5xx`, or timeout with jittered backoff (honoring `Retry-After` up to 1.5s).
- **Prompt-Injection Defense:** Untrusted text in `/ask` and `/chat` is sanitized and wrapped inside `<user_input>...</user_input>` delimiters with explicit system rules ignoring embedded instructions.
- **Zero-Hallucination Ask:** LLM outputs only `{ intent, playerName }` from a closed enum; `playerName` is validated against stored match players. JS computes all statistics from MongoDB `Ball` rows.
- **Non-Blocking Commentary:** Balls broadcast first with `serverSentAt`; commentary follows asynchronously as `{"type":"commentary","seq"}`. Skipped when 0 local WS clients are connected.

---

## 6. Security Controls

- Security headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, conservative `Content-Security-Policy`, `x-powered-by` disabled.
- Strong `JWT_SECRET` (min 24 chars) enforced when `NODE_ENV=production`.
- `seedAdmin()` updates `passwordHash` automatically when `ADMIN_PASSWORD` is rotated.
- Configurable `CORS_ORIGIN`, `256kb` JSON body limit, sanitized error handler (no stack traces).
- PWA service worker never caches `Authorization` headers, `/api/auth/*`, `/api/push/*`, or `/predictions`.

---

## 7. Scaling to 100,000 Concurrent Fans (Proposed vs Tested)

- **Tested locally & on Render:** 50 concurrent WebSocket clients (single-instance) and 2-instance Redis Pub/Sub synchronization (reported in test output, not extrapolated beyond tested numbers).
- **What breaks first at 100k fans:** Single Node.js event loop socket RAM/NIC fan-out, followed by MongoDB read storms on simultaneous reconnects, and LLM rate limits.
- **Proposed architecture (not yet load-tested at 100k):**
  - 10–20 stateless WS edge pods (5k–10k sockets each) behind Envoy/ALB subscribed to Redis Pub/Sub or NATS/Kafka.
  - Redis ring buffer caching the latest 500 balls per match to absorb reconnect storms before touching MongoDB.
  - Materialized scorecard snapshot updated once per ball.
  - Estimated baseline infra (order-of-magnitude): managed MongoDB M10/M20 + managed Redis HA + auto-scaled Node pods (typically low hundreds USD/month depending on cloud/region & egress).

---

## 8. Credential Rotation & Safe Rollback Procedure

1. Rotate `GROQ_API_KEY` in Groq Console → update env var → verify `/api/status` → revoke old key.
2. Rotate MongoDB password (and grant least-privilege `readWrite` on dedicated `krikbuzz` DB rather than `readWrite@readWrite`) → update `MONGODB_URI` → restart.
3. Rotate `JWT_SECRET` (invalidates existing sessions cleanly) and `ADMIN_PASSWORD` (`seedAdmin()` syncs hash on startup).
4. **Rollback:** Keep `main` unchanged until staging passes all unit, contract, security, WS, and multi-instance tests. Render supports instant rollback to any previous deploy commit.
