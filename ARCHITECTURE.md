# Krikbuzz Live — Architecture & System Design

## 1. System Architecture Diagram

```mermaid
flowchart LR
  subgraph Client["Mobile-First Web Client (public/)"]
    UI["Scoreboard / Feed / Predict / Chat / Ask"]
    WSClient["Auto-Reconnect WS Client (tracks lastSeq)"]
    Voice["Web Speech API (Mic -> Text)"]
  end

  subgraph Server["Node.js Single Service (src/)"]
    API["Express REST API (/api/*)"]
    Auth["JWT + Role Middleware (fan/admin)"]
    Sim["Ball Simulator (demo, 2.5s loop)"]
    Hub["WebSocket Hub (/ws rooms + heartbeat)"]
    Score["Pure Scorecard & Scoring Engines"]
    Ask["Grounded Ask Engine (Intent -> DB Compute)"]
    Mod["Chat Rate Limit + Hybrid Moderator"]
  end

  subgraph Data["External Services"]
    Mongo[("MongoDB Atlas\nUser / Match / Ball / Counter\nPrediction / ChatMessage")]
    Groq["Groq LLM API\n(Commentary / Moderation /\nIntent / Summary)"]
  end

  UI -->|HTTPS REST + Bearer| API
  Voice --> UI
  WSClient <-->|WSS /ws?matchId=demo&since=seq| Hub
  API --> Auth --> Mongo
  API --> Mod --> Groq
  Mod --> Mongo
  API --> Ask --> Groq
  Ask --> Score
  Ask --> Mongo
  Sim -->|atomic nextSeq| Mongo
  Sim -->|1. Immediate broadcast| Hub
  Sim -.->|2. Async non-blocking| Groq
  Groq -.->|3. type: commentary| Hub
  Sim -->|Over complete| Score --> Mongo
  Score -->|type: leaderboard| Hub
```

---

## 2. Data Model (MongoDB Collections)

1. **`User`**
   - `{ name, email (unique), passwordHash, role: 'fan' | 'admin' }`
   - Signup ignores any client-supplied role and always writes `'fan'`.

2. **`Match`**
   - `{ matchId (unique), title, venue, teamA/B, teamAShort/BShort, matchNumber, currentInnings, target, totalOvers, lastSeq, inningsSummary: { 1, 2 } }`
   - `matchNumber` increments every time the T20 simulation loops so old and new match stats/predictions never collide.

3. **`Counter`**
   - `{ _id: 'ball_seq:<matchId>', seq }`
   - Updated atomically via `findByIdAndUpdate(..., { $inc: { seq: 1 } }, { upsert: true, new: true })`.
   - `seq` **never resets** across server restarts or match loops.

4. **`Ball`**
   - `{ matchId, matchNumber, seq, innings, over (0-indexed), ballInOver, legal, battingTeam, bowlingTeam, batter, nonStriker, bowler, runsBat, runsExtra, extraType, totalRuns, wicket, wicketType, dismissedBatter, eventLabel, commentary, commentarySource, timestamp }`
   - Unique compound index: `{ matchId: 1, seq: 1 }`
   - Scorecard query index: `{ matchId: 1, matchNumber: 1, innings: 1, over: 1 }`

5. **`Prediction`**
   - `{ matchId, matchNumber, userId, userName, innings, over, bucket ('0-5' | '6-10' | '11+'), actualRuns, actualBucket, points (0|3|10), scored }`
   - Unique index prevents double predictions: `{ matchId: 1, matchNumber: 1, userId: 1, innings: 1, over: 1 }`

6. **`ChatMessage`**
   - `{ matchId, userId, userName, userRole, text, timestamp }`
   - Indexed on `{ matchId: 1, timestamp: -1 }` for fast recent-50 reads.

---

## 3. Reconnect Replay Algorithm (Zero Gaps, Zero Duplicates)

When a fan loses mobile network after receiving ball `seq = 42`, the client reconnects to:
`wss://<host>/ws?matchId=demo&since=42`

Naively reading from MongoDB and then joining the live broadcast room creates a race window: ball `43` or `44` could arrive *during* the DB read and be lost or duplicated.

**How `src/ws/hub.js` solves it:**
1. Immediately add the socket to the match room with `ws.replaying = true`, `ws.sentSeq = 42`, and `ws.buffer = []`.
2. Any live `ball` broadcast arriving while `ws.replaying === true` is pushed into `ws.buffer` instead of being written straight to the socket.
3. Query MongoDB for `Ball.find({ matchId, seq: { $gt: 42 } }).sort({ seq: 1 })`.
4. Stream every DB ball with `ball.seq > ws.sentSeq` in order, updating `ws.sentSeq`.
5. Sort `ws.buffer` ascending by `seq`, emit only balls with `seq > ws.sentSeq` (automatic deduplication), update `ws.sentSeq`, clear `ws.buffer`, and flip `ws.replaying = false`.
6. Emit `{"type":"replay_complete","lastSeq": ws.sentSeq}`.

A 25-second WebSocket `ping`/`pong` heartbeat terminates zombie mobile connections cleanly.

---

## 4. AI Grounding & Hallucination Prevention

- **Ball commentary (`M6a`):** Never awaited inside the simulator tick. The ball JSON broadcasts first so latency stays well under 1 second. Only that delivery's JSON facts are sent to Groq. If 0 WS clients are connected, or Groq errors/times out/rate-limits, a deterministic template line is used immediately.
- **Ask the Match (`M6b`):** The LLM **never writes numbers or answers**. It only outputs JSON `{ "intent": "...", "playerName": "..." }` from a closed enum (`score`, `top_scorer`, `top_wicket_taker`, `run_rate`, `last_over`, `last_ball`, `batter_stats`, `bowler_stats`, `boundaries`, `extras`, `innings_summary`, `unsupported`). Deterministic Node.js code reads MongoDB `Ball` rows, runs `computeScorecard()`, and builds the exact sentence. Unanswerable questions (weather, toss, future winners, career trivia) return an explicit refusal. If Groq is unavailable, a regex/keyword classifier takes over.
- **Chat Moderation (`M5`):** First runs a zero-latency normalized English + Hindi/Hinglish word list (handling leetspeak and stretched characters like `fuuuuck`). Only clean messages proceed to Groq JSON safety classification. Blocked messages return `HTTP 422`.
- **Innings Summary (`G2`):** Computed facts (`runs`, `wickets`, `overs`, `topBatter`, `topBowler`, `biggestOver`) are sent to Groq strictly to phrase 3 highlights, with a deterministic template fallback.

---

## 5. Key Trade-offs

| Decision | Benefit | Trade-off |
|---|---|---|
| Single Node.js service + plain HTML/CSS/JS | Zero build step, super fast deploys, trivial mental model | Less component reuse than React/Next for huge teams |
| Atomic MongoDB `Counter` for `seq` | Monotonic, restart-safe sequence across loops | One extra fast indexed write per 2.5s delivery |
| In-memory chat rate-limit `Map` | Zero latency, no Redis needed on single instance | Resets on restart; multi-instance needs Redis sliding window |
| LLM intent-only routing for `/ask` | Impossible to invent stats or leak fake numbers | Fixed set of question types (extensible via new intents) |

---

## 6. What Breaks First at 100,000 Fans (and the Fix)

1. **First bottleneck — Single Node.js WebSocket hub & event loop:** Holding 100k concurrent TLS/WS sockets and calling `ws.send()` in a single loop eats RAM (~2–5 GB+), saturates outbound NIC bandwidth, and causes fan-out tail latency to blow past 1 second.
   - **Fix:** Horizontally scale stateless WS edge pods behind an L7 load balancer (ALB / Envoy), e.g. 10–20 pods × 5k–10k connections each. Publish each ball once to **Redis Pub/Sub** (or Kafka/NATS) so every edge pod fans out to its local sockets in parallel. Pre-serialize the JSON string once per ball and batch sends with backpressure guards.
2. **Second bottleneck — MongoDB read amplification on reconnect storms:** If a stadium tower drops and 20k fans reconnect simultaneously with `since=<seq>`, 20k direct MongoDB queries on `Ball` overwhelm the DB.
   - **Fix:** Cache the latest ~500 balls per match in a **Redis List / Sorted Set** (ring buffer) and serve recent reconnect replays from memory/CDN (`Cache-Control` on chunked immutable ball ranges); only hit MongoDB for deep historical replays.
3. **Third bottleneck — In-memory chat rate limiting & LLM rate limits:** Per-pod `Map` won't share rate limits across 20 pods, and calling Groq per chat message won't survive IPL chat volume.
   - **Fix:** Move rate limiting to Redis atomic counters/Lua sliding window, put chat moderation behind a bounded async queue with fast local classifiers first, and keep `activeListeners` gating so commentary calls stay O(1) per ball regardless of fan count.
4. **Fourth bottleneck — Scoreboard recomputation on `GET /scorecard`:** Recomputing from all balls in an innings on every request scales poorly under fan spikes.
   - **Fix:** Maintain a materialized snapshot of the current scorecard in Redis / `Match` updated once per ball, and push it inline inside the WS `ball` message so clients don't poll REST on every delivery.
