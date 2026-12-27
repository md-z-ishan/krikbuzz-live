# Krikbuzz Live — Final Development & Verification Audit

- **Branch:** `development/remaining-features` *(pushed to GitHub; `main` and submitted live URL `https://krikbuzz-live-6owo.onrender.com` remain UNTOUCHED)*
- **Source of truth:** Original AccioJob India AI Open Round 2 Full Stack Developer problem statement
- **Dependency Security:** **`npm audit --omit=dev` → `0 vulnerabilities`** *(upgraded `mongoose` to `9.13.7` / `mongodb >= 7.9.0` and replaced deprecated `{ new: true }` with `{ returnDocument: 'after' }` across all queries — zero warnings)*
- **Earlier 10-over screenshot note:** That screenshot came from `krikbuzz-live.onrender.com` (another deployment, `x-commit: bb1df36b...`). This repository runs **20 overs per innings (T20)**.

---

## Real Groq Root-Cause Discovery (Solved)

- **Why live `/ask` returned `source: "keyword"` earlier:** `qwen/qwen3.8-27b` on Groq's free tier has a hard **`100` requests/day (RPD)** quota (`HTTP 429: Limit 100, Used 100`). Continuous 2.5s ball commentary exhausts it quickly.
- **Second finding on `openai/gpt-oss-20b`:** Reasoning models consume output tokens before emitting JSON; raising `maxTokens` (`commentary: 220`, `moderation: 300`, `ask_intent: 300`, `innings_summary: 900` with `jsonMode: false` + fence stripping) eliminated `HTTP 400 json_validate_failed`.
- **Fix implemented:** Added **`GROQ_FALLBACK_MODEL`** (default `openai/gpt-oss-20b`). On `HTTP 429`, `callGroq()` immediately switches to the fallback model before degrading to deterministic templates/keyword routing.
- **Live Groq Verification (isolated DB, real API):**
  - `generateBallCommentary` → `source: "ai"` (`"Rohit Sharma smashes a six off Deepak Chahar on the opening ball of the first over"`)
  - `moderateChatMessage` (Hinglish threat) → `blocked: true`, `reason: "violent threat"`, `source: "ai"`
  - `answerMatchQuestion("Who is the top scorer?")` → `intent: "top_scorer"`, `source: "ai-intent"`
  - `answerMatchQuestion("Will it rain tomorrow?")` → `intent: "unsupported"`, `source: "ai-intent"`
  - `generateInningsSummary` → `source: "ai"`, **3 exact verified highlights** (`184/6 in 20 overs`, `Rohit 72 off 44`, `Chahar 2/31 in 4 overs`, `19th over = 20 runs`).

---

## Final Requirement-Wise Matrix

| Req | Weight | Status | Verified Evidence (Mongoose `9.13.7`, `0` vulns) | Remaining Blockers / Limitations |
|---|---|---|---|---|
| **M1 Auth & Roles** | 10 | **VERIFIED** | `test:contract` + `test:security` PASS; signup=`fan`, `/simulate` `401`/`403`; admin password rotation `401` old → `200` new. | Rotate previously shared secrets manually in Render. |
| **M2 Live Feed & Data Model** | 12 | **VERIFIED** | `npm test` (14/14: strike/over/extras/free-hit/tie/chase/run-out) PASS; `DIFF_MS: 1496ms`, `seq 1..109` zero duplicates. | Weighted random T20 simulator. |
| **M3 Realtime WS & Replay** | 20 | **VERIFIED** | Single-instance 50 clients: `50/50`, `missing=0`, `duplicates=0`, `spread=4ms`, e2e latency `min=1ms p50=4ms p95=5ms max=5ms`. Cross-instance 50 clients (`ver-b` via Redis): `50/50`, `spread=4ms`, e2e `min=2ms p50=4ms p95=6ms max=6ms`. Invalid `matchId`/negative `since` closed `1008`. | Tested locally (50 clients); Render free tier sleeps after 15m idle. |
| **M4 Predictions & Leaderboard** | 15 | **VERIFIED** | `test:contract` (dup `409`, lock `409`), `predictions-idempotency.test.js` (`4` concurrent calls → `1` scored, `1` broadcast), `test:multi` (`5` concurrent A/B submits → `1×201`, `4×409`). | 0-indexed `over` in API; 1-indexed labels in UI. |
| **M5 Fan Chat** | 10 | **VERIFIED** | `test:contract` (`422` abuse, `429` rate limit), `test:multi` (A→B via Redis + distributed Lua `429`). | In-memory fallback resets on restart when Redis is disabled. |
| **M6 AI Features** | 18 | **VERIFIED** | `tests/ai.test.js` (6/6 mocked) PASS **AND** real Groq live tests PASS for commentary, Hinglish moderation, grounded Ask intent, and refusal via `GROQ_FALLBACK_MODEL`. | Free-tier Groq org has `100 RPD` per model — heavy continuous demo traffic needs Groq Dev Tier or careful model rotation. |
| **M7 UI & Product Quality** | 15 | **PARTIAL** | Full Scorecard tab, Free-Hit badge, Simulated T20 label, offline recovery syntax-checked; baseline 12/12 routes `200 OK`. | **BLOCKED (local browser):** Chrome remote debugging port is not enabled (`DevToolsActivePort` ENOENT), so visual/responsive/console verification of the new branch UI requires enabling `chrome://inspect/#remote-debugging` or manual opening in Chrome. |
| **G1 Redis Pub/Sub (2 instances)** | Good | **VERIFIED** | `test:multi` PASS on `redis 8.12.2` + `mongod` + `mongoose@9.13.7` (`ver-a` `:3041` / `ver-b` `:3042`), cross-instance 50-client WS PASS, hard-kill failover (`inst-a` → `inst-b`, `49` balls `106..154`, `STRICT_INC: true`), Redis outage (`redis-degraded`) → auto-recovery (`redis-pubsub`) PASS. | Optional cloud Redis (e.g. Upstash free tier) needed if running multi-instance in cloud. |
| **G2 AI Innings Summary** | Good | **VERIFIED** | Mocked unit test PASS (`tests/ai.test.js`) **AND** live Groq verification returned exact 3 grounded highlights (`source: "ai"`). | Real full 20-over live timer wait not run (function verified directly with realistic innings stats against live Groq). |
| **Bonus: Voice Ask** | +30 pool | **PARTIAL** | Web Speech API + editable transcript + `not-allowed`/`no-speech` error messages syntax-checked. | Requires manual mic test in Chrome/Edge (blocked from automated browser check until Chrome debugging is enabled). |
| **Bonus: Offline PWA** | +30 pool | **PARTIAL** | `sw.js` v2 excludes `Authorization`, `/auth/`, `/push/`, `/predictions`; syntax-checked. | Requires manual airplane-mode check in Chrome. |
| **Bonus: Wicket Notifications** | +30 pool | **VERIFIED (Server API) / PARTIAL (Browser E2E)** | Genuine Web Push VAPID keys generated locally into gitignored `.env.local`; `/api/push/vapid-public-key` returns `enabled: true`; `tests/push.test.js` PASS (atomic `lastNotifiedSeq` single-delivery dedup + `410` expired cleanup). Distinct from in-page `Notification` API fallback. | Live browser OS push prompt & background tab-closed delivery require manual browser check + setting `VAPID_*` env vars on Render. |

---

## Latest Full Test Suite Results (on `mongoose@9.13.7`)

- `npm audit --omit=dev`: **`found 0 vulnerabilities`**
- `npm test` (`scorecard.test.js` + `ai.test.js`): **`14/14 PASS`** (`211ms`)
- `tests/predictions-idempotency.test.js`: **`1/1 PASS`** (`91ms`, zero warnings)
- `tests/push.test.js`: **`1/1 PASS`** (`32ms`, zero warnings)
- `npm run test:contract`: **`1/1 PASS`** (`10.2s` incl. live Groq fallback call)
- `npm run test:security`: **`1/1 PASS`** (`71ms`)
- `npm run test:ws` (single-instance, 50 clients): **`50/50`, `missing=0`, `duplicates=0`, `spread=4ms`, e2e `min=1ms p50=4ms p95=5ms max=5ms`**
- `npm run test:multi` (2 instances + Redis): **`1/1 PASS`** (`2.84s`)
- `npm run test:ws` (cross-instance, 50 clients on standby `ver-b`): **`50/50`, `missing=0`, `duplicates=0`, `spread=4ms`, e2e `min=2ms p50=4ms p95=6ms max=6ms`**
- `GET /api/push/vapid-public-key`: **`{"enabled":true,"publicKey":"BI1REVRe..."}`**
