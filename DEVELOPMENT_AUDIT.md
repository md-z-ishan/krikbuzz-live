# Krikbuzz Live — Development & Requirements Audit (Phase 0)

- **Branch:** `development/remaining-features` (branched from submitted baseline `main` @ `498631e`)
- **Submitted Live URL:** `https://krikbuzz-live-6owo.onrender.com` *(untouched during development)*
- **Note on earlier 10-over screenshot:** The earlier screenshot showing a 10-over simulated match (`Mumbai Mavericks vs Chennai Chargers`) came from `krikbuzz-live.onrender.com`, which belongs to a different deployment (`x-commit: bb1df36b...`). This repository (`krikbuzz-live-6owo.onrender.com`, `Mumbai Mavericks vs Chennai Challengers`) uses **20 overs per innings (T20)**.

## Baseline Test Results (before modifications)

- `npm test` (`tests/scorecard.test.js`): **6/6 PASS** (213.87ms)
- `git log -p` secret scan: **NO_SECRETS_IN_GIT_HISTORY**
- `npm audit --omit=dev`: **2 critical vulnerabilities** in transitive `mongodb` driver (via `mongoose@8.9.5`):
  - `GHSA-qmhq-mh7j-xr7c` (SRV validation)
  - `GHSA-77w5-j825-v4qm` (timeout reply exposure)
  - `GHSA-c5cf-gf4q-92vj` (OIDC env confusion)
  - Fix reported as breaking upgrade (`mongoose@9.13.6`); evaluated separately in Phase 7.
- Local tooling on MacBook Air M4: `node v22.24.0`, `mongod` installed (`/opt/homebrew/bin/mongod`), `docker` installed (daemon stopped), `brew` available, `redis-server` not yet installed.

---

## Requirement-by-Requirement Audit Matrix

| Req | Weight | Existing Files | Status | Bugs / Missing Functionality | Required Improvements | Test Evidence |
|---|---|---|---|---|---|---|
| **M1 Auth & Roles** | 10 | `src/routes/auth.js`, `src/middleware/auth.js`, `src/server.js` | **PARTIAL** | `seedAdmin()` never updates `passwordHash` if `ADMIN_PASSWORD` env var changes! Weak default `jwtSecret` fallback allowed even in production. | Update admin password hash when env password no longer matches; reject weak/missing `JWT_SECRET` in `NODE_ENV=production`; enforce auth/role regression tests. | Contract test verified signup=`fan`, fan `403` on `/simulate`, admin `200`. |
| **M2 Live Feed & Data Model** | 12 | `src/sim/simulator.js`, `src/lib/scorecard.js`, `src/models.js` | **PARTIAL** | No **free-hit** tracking after no-ball (batter dismissed on non-run-out free-hit would count); `ballInOver` uses `Math.max(1, legalBallInOver)` for wide on ball 0; `hydrateState` doesn't restore `freeHit`; no pure winner/tie helper for completed innings 1/2; `onInningsComplete` race if `matchNumber` increments before read. | Add `freeHit` flag in simulator; deterministic simulation step tests (extras, strike rotation, end-of-over swap, wickets, run-out, free-hit, chase win, tie, all-out, `matchNumber` reset, monotonic `seq`). Fix `onInningsComplete` snapshot. | Baseline unit tests cover `formatOvers`, `computeRunRate`, basic extras; missing edge-case tests. |
| **M3 Realtime WS & Replay** | 20 | `src/ws/hub.js`, `public/app.js` | **PARTIAL** | No `matchId` validation / length cap; no backpressure guard (`ws.bufferedAmount`); replay capped at 500 balls without `truncated` flag; no per-client buffer cap; single-instance only; `ws` reconnect across instances not yet tested. | Add `matchId` & `since` validation, buffer cap, `bufferedAmount` guard, `truncated` indicator on replay, clean disconnect cleanup, and cross-instance tests. | Baseline live test: `50/50 clients` (`spread=18ms`), replay `[88, 89, 90]`. End-to-end latency not yet measured separately from spread. |
| **M4 Predictions & Leaderboard** | 15 | `src/routes/predictions.js`, `src/lib/scoring.js` | **PARTIAL** | `scoreCompletedOver` uses `find` + `save()` loop — two concurrent callers could overwrite or emit duplicate leaderboard updates before atomic claim; prediction creation checks `Ball.exists` before `create()` (narrow race window). | Make scoring idempotent with atomic `findOneAndUpdate({ _id, scored: false })` / `bulkWrite`; re-check `Ball.exists` race & add concurrent prediction + scoring idempotency tests; publish leaderboard events over Redis when enabled. | Contract test verified duplicate `409` and over-0 lock `409`. Concurrency & idempotency tests missing. |
| **M5 Fan Chat** | 10 | `src/routes/chat.js`, `src/lib/ai.js` | **PARTIAL** | Rate limiter is in-memory `Map` only (does not sync across instances and never prunes idle keys, minor memory leak). | Add Redis sliding-window distributed rate limiter when `REDIS_URL` is configured; prune stale entries in in-memory fallback; verify XSS safety. | Contract test verified `422` abuse block and `429` after 5 msgs/10s. |
| **M6 AI Features** | 18 | `src/lib/ai.js`, `src/lib/ask.js`, `src/routes/ask.js` | **PARTIAL** | Live `/ask` returned `source: "keyword"` (needs root-cause diagnosis & fix). No retry/backoff for HTTP 429/5xx. No bounded concurrency limiter on Groq requests. No prompt-injection delimiter defense on user questions/chat. `callGroq` had no structured validation logging (safe, no secrets). | Add bounded concurrency queue, retry with exponential backoff + jitter on 429/5xx, prompt-injection hardening, safe non-secret error reason logging, and mock + live tests for all 4 AI functions. | Earlier live test showed 5 AI commentary lines (`qwen/qwen3.8-27b`), Ask fell back to `keyword`. |
| **M7 UI & Product Quality** | 15 | `public/index.html`, `public/styles.css`, `public/app.js` | **PARTIAL** | Missing **Full Scorecard tab** (complete batting & bowling tables for both innings). Match should be clearly labeled as **Simulated** everywhere so fans never confuse it with a real live fixture. Missing explicit offline indicator badge in header when `navigator.onLine === false`. | Add Full Scorecard tab (inn 1 & 2 batting/bowling/extras), clear "Simulated Live T20" label, offline status handling, verify contrast, overflow, console cleanliness, and keyboard focus. | Visual review pending in Phase 8. |
| **G1 Redis Pub/Sub (2 instances)** | Good | *(not yet implemented)* | **MISSING** | Entire multi-instance Redis layer missing: no `REDIS_URL`, no pub/sub sync, no distributed simulator lease, no distributed chat rate limiter, no local 2-instance setup or tests. | Implement `src/lib/redis.js`, `src/sim/lease.js`, wire Redis pub/sub into `ws/hub.js`, add Redis sliding-window rate limiter, optional `docker-compose.yml` (ARM64), and 2-instance integration tests. | None yet. |
| **G2 AI Innings Summary** | Good | `src/lib/ai.js`, `src/server.js`, `src/routes/ask.js` | **IMPLEMENTED BUT UNVERIFIED** | Generated only when innings ends; `onInningsComplete` read balls without pinning `matchNumber` snapshot before simulator reset. | Pass innings balls snapshot directly to summary generator, validate returned JSON contains only allowed facts/no hallucinated names, add unit test. | Code syntax checked; end-to-end innings-end test missing. |
| **Bonus: Voice Ask** | +30 pool | `public/app.js`, `public/index.html` | **IMPLEMENTED BUT UNVERIFIED** | Uses `SpeechRecognition` / `webkitSpeechRecognition`; no clear inline message if microphone permission is denied (`not-allowed`). | Improve permission-denied & unsupported-browser messaging and editable transcript flow. | Manual browser test pending. |
| **Bonus: Offline PWA** | +30 pool | `public/manifest.json`, `public/sw.js`, `public/icon.svg` | **PARTIAL** | `sw.js` caches `/scorecard` and `/balls` (good, no auth tokens cached). Lacks explicit cache-versioning metadata, clean offline banner integration, and `POST` / private API exclusion assertion. | Tighten `sw.js` so `/predictions/me`, `/auth/`, and requests with `Authorization` header are never cached; bump cache version cleanly; reflect offline state in UI. | Routes return `200`; offline behavior needs verification. |
| **Bonus: Wicket Notifications** | +30 pool | `public/app.js` | **PARTIAL** | Currently uses in-page `Notification` API (works only while tab is open). Does **not** support genuine background **Web Push (VAPID)** when tab is closed. | Implement optional genuine Web Push (`web-push` + VAPID env vars + server subscription store + `sw.js` `push` event + cleanup of 404/410 expired subscriptions + duplicate prevention), keeping in-page fallback when VAPID is unset. | Toggle exists; background Web Push not implemented yet. |

---

## Security Baseline Findings (Detailed in Phase 7)

1. Missing HTTP security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, conservative `Content-Security-Policy`).
2. `cors()` defaults to wildcard `*` instead of configurable `CORS_ORIGIN`.
3. `seedAdmin()` does not sync updated `ADMIN_PASSWORD` to existing admin account.
4. Default `jwtSecret` string fallback is insecure if `JWT_SECRET` is omitted in production.
5. `mongodb` transitive dependency reports 2 critical advisories in `npm audit --omit=dev`.
6. Previously shared Groq key & Atlas password must be treated as exposed and rotated manually by the user after approval (never auto-rotated here).
7. `krikbuzz_user` in Atlas currently has `readWrite@readWrite` (works only on database named `readWrite`); intended least-privilege setup should be `readWrite` on a dedicated `krikbuzz` database.
