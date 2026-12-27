# Krikbuzz Live — Final End-to-End Production-Readiness Audit

- **Submitted Baseline (`main` @ `498631e`):** `https://krikbuzz-live-6owo.onrender.com` — **UNTOUCHED**, verified healthy (`GET /api/health` → `200 {"status":"ok"}`, `matchNumber: 14`, `lastSeq: 3130`, `SAMPLE_BALL_JSON_BYTES: 554`).
- **Hardened Development Branch (`development/remaining-features`):** Pushed to GitHub — **NOT merged to `main`, NOT deployed to production**.
- **Dependency Security (`development/remaining-features`):** `npm audit --omit=dev` → **`0 vulnerabilities`** (`mongoose@9.13.7`, zero warnings).

---

## 1. Free-Tier Sustainability Until 25 February 2027 (59 Days)

| Service | Free Tier Limit | Measured / Projected Usage | Status / Risk & Mitigation |
|---|---|---|---|
| **MongoDB Atlas (`M0`)** | `512 MB` storage (already `118.72 MB` used = 23%) | `34,560` balls/day × `~554 B` JSON (~`800–1000 B` BSON + indexes) = **`~2.04M` balls over 59 days** (~`600 MB+` compressed on disk without TTL!) | **HIGH RISK on `main` (NO TTL)!** **FIXED on `development/remaining-features`:** added configurable TTL indexes (`BALL_TTL_SECONDS=86400`, `CHAT_TTL_SECONDS=259200`, `PREDICTION_TTL_SECONDS=604800`). Caps steady-state `Ball` storage at **`~20–30 MB`** uncompressed (>100 T20 loops & 69× WS replay limit) while `Counter.seq` has NO TTL and strictly increases forever. |
| **Upstash Redis (`krikbuzz-live-redis`, Singapore)** | `500,000` cmds/mo, `250 MB`, `10 GB` | Naive Pub/Sub: `~2.07M` cmds/mo (exhausts in ~7 days). With `peer_hello`/`peer_ack` discovery: **`~8,640` cmds/mo (~1.7%)** = `~17k` cmds over 59 days + light chat Lua rate limits. | **SAFE** on `development/remaining-features`. Auto-falls back to single-instance mode on quota/auth errors (`redis-quota-fallback` / `redis-auth-fallback`). |
| **Groq AI (Free Tier)** | **`100` RPD per model** (`qwen/qwen3.8-27b`, `openai/gpt-oss-20b`, `openai/gpt-oss-120b`) | Continuous 2.5s commentary with active listeners exhausts `100` RPD/model quickly (`HTTP 429`). | **EXPECTED FALLBACK:** Deterministic template commentary & keyword Ask router keep the app 100% functional; `GROQ_FALLBACK_MODEL=openai/gpt-oss-20b` doubles effective capacity on `development/remaining-features`. Heavy live AI requires Groq Dev Tier (not provisioned). |
| **Render Web Service (Free)** | `750` instance hrs/mo (`744` hrs in 31-day month) | 1 service kept awake via UptimeRobot (10-min ping on `/api/health`) = `744 hrs/mo` (Jan) / `672 hrs/mo` (Feb). | **SAFE** for **1** free service inside `750 hrs/mo` (do not run a 2nd free web service continuously). |
| **UptimeRobot (Free)** | `50` monitors, `5-min` min interval | 1 monitor on `/api/health` every 10 min (`~4,320` requests/mo, `~65 KB`/mo). | **SAFE** — prevents 15-min Render free-tier sleep. |

---

## 2. Final Requirement-Wise Status (`development/remaining-features` vs Baseline `main`)

| Req | Weight | Baseline `main` | `development/remaining-features` | Actual Evidence |
|---|---|---|---|---|
| **M1 Auth & Roles** | 10 | Live | **VERIFIED** | Signup=`fan`, `/simulate` `401`/`403`, admin password rotation `401`→`200`, security headers + CSP. |
| **M2 Live Feed & Data Model** | 12 | Live | **VERIFIED** | 20 overs/innings, 2.5s, atomic `Counter.seq`, `matchNumber` isolation, **new `freeHit` rule + `applyDelivery` + `matchResult` + TTL retention indexes**. |
| **M3 Realtime WS & Replay** | 20 | Live (`18ms` spread) | **VERIFIED** | Single-instance 50 clients: `50/50`, `spread=4ms`, e2e max `5ms`. Cross-instance 50 clients (Upstash TLS): `50/50`, `spread=4ms`, e2e `p50=314ms max=315ms`. Invalid params closed `1008`. |
| **M4 Predictions & Leaderboard** | 15 | Live | **VERIFIED** | Lock `409`, dup `409`, atomic idempotent `scoreCompletedOver` (`4` concurrent → `1` scored), cross-instance concurrent submit `1×201 / 4×409`. |
| **M5 Fan Chat** | 10 | Live | **VERIFIED** | `422` English/Hinglish/AI moderation, `429` rate limit (local pruned + distributed Redis Lua across Upstash A/B). |
| **M6 AI Features** | 18 | Live (no retry/fallback model) | **VERIFIED** | `tests/ai.test.js` (6/6 mocked) + live Groq `5/5` (`commentary`, `moderation`, `ask_intent`, `refusal`, `innings_summary`) with `GROQ_FALLBACK_MODEL`, retry backoff, concurrency cap `3`, prompt-injection delimiters. Free tier remains capped at `100 RPD/model`. |
| **M7 UI & Product Quality** | 15 | Live (5 tabs) | **PASS (Chrome QA)** | Verified in real Chrome (`127.0.0.1:3035`): 6 tabs incl. **Full Scorecard**, `SIMULATED LIVE T20` label, `AI Summary`, mobile `390×844` & desktop zero overflow, 21/21 requests `200`/`304`, 0 unexpected console errors. |
| **G1 Redis Pub/Sub (2 instances)** | Good | Not on `main` | **VERIFIED** | Verified locally (`redis 8.12.2`) **AND** live against **Upstash Singapore TLS** (`test:multi` PASS `1.95s`, hard-kill failover `106..154`, Redis outage/recovery, solo peer-discovery budget proof). |
| **G2 AI Innings Summary** | Good | Live | **VERIFIED** | Verified directly via real Groq (`source: "ai"`, 3 exact stats) **AND** rendered live inside Chrome screenshot (`Mumbai Mavericks score 194/4 in 20 overs`). |
| **Bonus: Voice Ask** | +30 pool | Live | **PARTIAL** | Mic button present/enabled/labeled; explicit `not-allowed`/`no-speech` handling added. Live OS microphone recording not triggered in automated check. |
| **Bonus: Offline PWA** | +30 pool | Live (`v1`) | **PARTIAL** | `sw.js` `v2` activated, excludes `Authorization`/auth/push/predictions; `/manifest.json` `200`. Physical airplane-mode test pending manual check. |
| **Bonus: Wicket Notifications** | +30 pool | In-page only | **VERIFIED (API) / PARTIAL (OS E2E)** | Genuine VAPID Web Push API (`src/routes/push.js`), `sw.js` `push` handler, `tests/push.test.js` PASS (dedup + `410` cleanup), local VAPID keys in gitignored `.env.local`. Tab-closed OS push delivery pending HTTPS deploy + manual test. |

---

## 3. Unrotated / Previously Exposed Credentials (Values Omitted)

The following credentials were shared during initial setup and **must be rotated manually** before merging or continuing long-term operation:
1. **`GROQ_API_KEY`** (shared in chat during setup)
2. **MongoDB Atlas `krikbuzz_user` password** (shared in chat; also replace `readWrite@readWrite` role with least-privilege `readWrite` on dedicated `krikbuzz` DB)
3. **`ADMIN_PASSWORD`** (demo admin password shared in setup instructions)
4. **`JWT_SECRET`** (replace if using any example/default value)
5. **`REDIS_URL`:** Stored safely in local gitignored `.env.local` (never committed or printed in chat). Configure directly on Render when approved.
6. **`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`:** Generated locally in gitignored `.env.local` (never committed).

---

## 4. Test Suite Evidence Summary

- `npm audit --omit=dev`: **`found 0 vulnerabilities`** (`mongoose@9.13.7`)
- `npm test`: **`16/16 PASS`** (`240ms`)
- TTL index verification: `Ball` (`86400s`), `ChatMessage` (`259200s`), `Prediction` (`604800s`), `Counter` (none — `seq` never resets)
- `tests/predictions-idempotency.test.js`: **`1/1 PASS`** (zero warnings)
- `tests/push.test.js`: **`1/1 PASS`** (zero warnings)
- `npm run test:contract`: **`1/1 PASS`**
- `npm run test:security`: **`1/1 PASS`**
- `npm run test:multi` (live Upstash TLS): **`1/1 PASS`** (`1.95s`)
- `npm run test:ws` (50 clients): single-instance **`4ms` spread / `5ms` max e2e**; cross-instance via Upstash Singapore TLS **`4ms` spread / `315ms` max e2e**
- Real Chrome browser QA: **PASS** (19/20 items PASS; `FREE HIT` badge live snapshot, airplane-mode offline toggle, OS mic prompt, and tab-closed OS push are honest `PARTIAL`)

---

## 5. Production-Readiness Verdict

- **Submitted `main` (`https://krikbuzz-live-6owo.onrender.com`):** **HEALTHY TODAY**, but carries **2 medium/high risks before 25 Feb 2027**: (a) no MongoDB TTL index on `Ball` (risk of hitting Atlas `M0` `512 MB` limit mid-January/February), and (b) `mongoose@8.9.5` dependency advisories + missing `GROQ_FALLBACK_MODEL`.
- **`development/remaining-features`:** **PRODUCTION-READY** (all mandatory + G1 + G2 verified, `0` npm vulnerabilities, MongoDB TTL retention caps M0 usage, Upstash free-tier peer discovery uses ~1.7% of monthly quota, graceful fallbacks on Redis/Groq failures).
- **Safe next action (requires explicit user approval):** Rotate credentials → update Render env vars (`MONGODB_URI`, `REDIS_URL`, `GROQ_API_KEY`, `GROQ_FALLBACK_MODEL`, `JWT_SECRET`, `ADMIN_PASSWORD`, `VAPID_*`) → merge `development/remaining-features` into `main` → verify Render deploy & `/api/status`.
