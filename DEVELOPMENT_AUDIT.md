# Krikbuzz Live — Final Development & Verification Audit

- **Branch:** `development/remaining-features` *(branched from submitted baseline `main` @ `498631e`; `main` and live URL `https://krikbuzz-live-6owo.onrender.com` were NOT modified)*
- **Source of truth:** Original AccioJob India AI Open Round 2 Full Stack Developer brief
- **Note on earlier 10-over screenshot:** That screenshot came from `krikbuzz-live.onrender.com` (another deployment, `x-commit: bb1df36b...`). This repo (`krikbuzz-live-6owo.onrender.com`) runs **20 overs per innings (T20)**.

---

## Final Requirement-Wise Matrix

| Req | Weight | Final Status | Implementation & Source Files | Actual Verification Evidence | Remaining Limitations |
|---|---|---|---|---|---|
| **M1 Auth & Roles** | 10 | **VERIFIED** | `src/routes/auth.js`, `src/middleware/auth.js`, `src/server.js` (`seedAdmin` password sync, prod `JWT_SECRET` guard) | `test:contract`, `test:security` PASS; admin rotation verified (`401` old → `200` new). | Rotate previously shared `ADMIN_PASSWORD` and `JWT_SECRET` in Render. |
| **M2 Live Feed & Data Model** | 12 | **VERIFIED** | `src/sim/simulator.js` (`applyDelivery`, `freeHit`, 20 overs, 2.5s), `src/lib/scorecard.js` (`matchResult`, `oversPerInnings`), `src/models.js` | `npm test` (deterministic strike/over/extras/free-hit/tie/chase tests) PASS; live multi-instance `DIFF_MS: 1496ms`, `seq 1..109` zero duplicates. | Simulator uses random weighted outcomes; no manual fixture upload. |
| **M3 Realtime WS & Replay** | 20 | **VERIFIED** | `src/ws/hub.js` (`matchId`/`since` validation, buffer cap 200, backpressure 1 MB, `truncated` flag, heartbeat 25s) | Single-instance 50 clients: `50/50`, `missing=0`, `duplicates=0`, `spread=2ms`, e2e latency `min=1ms p50=2ms p95=3ms max=3ms`. Cross-instance 50 clients (`inst-b` via Redis): `50/50`, `spread=3ms`, e2e `min=2ms p50=4ms p95=5ms max=5ms`. Invalid params closed `1008`. | Load tested locally (not 100k fans); Render free tier sleeps after 15m idle. |
| **M4 Predictions & Leaderboard** | 15 | **VERIFIED** | `src/routes/predictions.js` (atomic `scoreCompletedOver`, unique index), `src/lib/scoring.js` (`10/3/0`) | `test:contract` (dup `409`, lock `409`), `predictions-idempotency.test.js` (`4` concurrent calls → `1` scored, `1` broadcast), `test:multi` (`5` concurrent A/B submits → `1×201`, `4×409`). | Over indices are 0-indexed (`0..19`); UI displays 1-indexed labels (`Over 1..20`). |
| **M5 Fan Chat** | 10 | **VERIFIED** | `src/routes/chat.js` (Redis Lua sliding-window + pruned memory fallback), `src/lib/ai.js` (word list + Groq) | `test:contract` (`422` abuse, `429` after 5 msg/10s), `test:multi` (chat A→B via Redis + distributed `429`). | In-memory fallback resets on restart when Redis is disabled. |
| **M6 AI Features** | 18 | **VERIFIED (Mocked) / PARTIAL (Live)** | `src/lib/ai.js` (bounded concurrency `3`, retry backoff `429`/`5xx`, `<user_input>` prompt-injection delimiters, safe logs), `src/lib/ask.js` | `tests/ai.test.js` (6 mocked tests: success, 429 retry, 500/empty/malformed JSON fallback, hallucinated player & prompt-injection rejection, moderation, summary) PASS. Live Groq (`qwen/qwen3.8-27b`) verified earlier on baseline commentary (`5` AI lines). | Live `/ask` fallback diagnosis points to Groq burst RPM/silent catch in baseline; new retry+logging code is tested with mocks and awaiting safe live key rotation before staging test. |
| **M7 UI & Product Quality** | 15 | **PARTIAL** | `public/index.html`, `public/styles.css`, `public/app.js` (Full Scorecard tab, Free-Hit badge, Simulated T20 label, offline/online recovery, `aria-live`, keyboard tabs) | Syntax check (`node --check`), all 12 baseline HTTP routes `200 OK` on Render. | Updated branch UI (Full Scorecard tab & Free-Hit badge) has not yet been visually inspected in a real browser (Chrome remote debugging off). |
| **G1 Redis Pub/Sub (2 instances)** | Good | **VERIFIED** | `src/lib/redis.js` (separate pub/sub, `origin`-tagged, Lua rate limit), `src/sim/lease.js` (MongoDB single-writer lease), `docker-compose.yml` | Local `redis 8.12.2` + `mongod` + 2 Node instances (`:3021`/`:3022`): `test:multi` PASS, 50-client cross-instance WS PASS, hard-kill failover (`inst-a` killed → `inst-b` took over, `49` balls `106..154` `STRICT_INC: true`), Redis outage (`redis-degraded`) → auto-recovery (`redis-pubsub`) PASS. | Optional staging Redis (e.g. Upstash free tier) needed if deploying multi-instance to cloud. |
| **G2 AI Innings Summary** | Good | **PARTIAL** | `src/lib/ai.js` (`generateInningsSummary` with strict 3-highlight validation & fallback), `src/server.js`, `src/routes/ask.js` | Mocked AI valid + malformed JSON fallback unit tests PASS (`tests/ai.test.js`). | Full 20-over live innings-end trigger not waited out end-to-end against real Groq. |
| **Bonus: Voice Ask** | +30 pool | **PARTIAL** | `public/app.js` (Web Speech API, editable transcript, `not-allowed` / `no-speech` error messages) | Syntax check PASS. | Requires manual mic check in Chrome/Edge (Web Speech API unavailable in some browsers like Firefox). |
| **Bonus: Offline PWA** | +30 pool | **PARTIAL** | `public/manifest.json`, `public/sw.js` (v2 cache, excludes auth/push/predictions), `public/icon.svg` | Syntax check PASS; baseline routes return `200 OK`. | Offline airplane-mode test in real browser pending. |
| **Bonus: Wicket Notifications** | +30 pool | **PARTIAL** | `src/routes/push.js` (VAPID Web Push API + `lastNotifiedSeq` dedup + `404`/`410` cleanup), `public/sw.js` `push` handler, `public/app.js` toggle | Syntax check PASS; in-page Notification fallback works without VAPID keys. | Genuine background Web Push requires user-generated `VAPID_PUBLIC_KEY` & `VAPID_PRIVATE_KEY` env vars and manual browser test. |

---

## Security Audit Summary

- **Fixed on branch:** Security headers (`nosniff`, `DENY`, `Referrer-Policy`, `Permissions-Policy`, `CSP`), `x-powered-by` disabled, configurable `CORS_ORIGIN`, `256kb` JSON body limit, sanitized error handler, `matchId` regex validation (`1008` WS / `400` REST), strong `JWT_SECRET` enforcement in `NODE_ENV=production`, `seedAdmin()` password-rotation sync, PWA exclusion of `Authorization`/auth/push/prediction responses, prompt-injection delimiters, and zero secrets in Git history.
- **Open (External / Dependency):**
  - `npm audit --omit=dev` reports **2 critical advisories** in transitive `mongodb` driver via `mongoose@8.9.5` (`GHSA-qmhq-mh7j-xr7c`, `GHSA-77w5-j825-v4qm`, `GHSA-c5cf-gf4q-92vj`). Upgrading to `mongoose@9.x` is a breaking major change — test carefully in staging before upgrading.
  - Previously shared `GROQ_API_KEY`, Atlas `krikbuzz_user` password, `ADMIN_PASSWORD`, and `JWT_SECRET` must be rotated manually by the user.
  - Atlas `krikbuzz_user` currently holds `readWrite@readWrite` (works only on DB named `readWrite`); intended least-privilege role is `readWrite` on a dedicated `krikbuzz` database.

---

## Branch & Commit History (`development/remaining-features`)

- `c75d29d` — `docs: add Phase 0 development and requirements audit`
- `ecd9a84` — `feat(sim): add free-hit rules, pure applyDelivery helper, matchResult and deterministic edge-case tests`
- `554c220` — `feat(ai): add bounded concurrency, 429/5xx retry backoff, prompt-injection defense and mocked AI tests`
- `ad89748` — `feat(g1,sec): add Redis Pub/Sub, MongoDB simulator lease, idempotent scoring, Web Push API and security headers`
- `730d8fe` — `feat(ui,pwa): add Full Scorecard tab, free-hit badge, offline recovery, Web Push client and simulated labeling`
- `c652c29` — `test,docs: add multi-instance, security, idempotency tests and update CI and architecture docs`
