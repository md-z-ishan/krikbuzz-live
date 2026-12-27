# Krikbuzz Live — Hinglish Walkthrough & Interview Prep Guide

Ye guide tumhe 20-minute AI walkthrough interview ke liye ready karegi — har file simple Hinglish me samjhai gayi hai, aur neeche exact interview questions + sharp answers hain!

---

## Folder & File Guide (Simple Hinglish)

- **`src/config.js`**: Saare `.env` variables (`MONGODB_URI`, `JWT_SECRET`, `GROQ_API_KEY`, `GROQ_MODEL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `BALL_INTERVAL_MS`) ek jagah load aur validate karta hai.
- **`src/models.js`**: MongoDB ke 6 schemas define karta hai:
  - `User` (`role`: `'fan'` ya `'admin'`)
  - `Match` (`matchNumber` har naye T20 loop par +1 hota hai taaki purane/naye match ke stats aur predictions mix na hon)
  - `Counter` (atomic `$inc` se monotonic `seq` generate karta hai — server restart ya loop ke baad bhi `seq` kabhi reset nahi hota!)
  - `Ball` (unique index `{ matchId, seq }`)
  - `Prediction` (unique index `{ matchId, matchNumber, userId, innings, over }` — ek fan ek over me do prediction nahi daal sakta!)
  - `ChatMessage` (realtime fan chat history)
- **`src/middleware/auth.js`**: JWT token sign karta hai aur `requireAuth` + `requireRole('admin')` middleware se protected routes aur admin-only simulate endpoint ko server side par lock karta hai.
- **`src/lib/scorecard.js`**: Pure JavaScript function (no DB, no network). Balls ki sorted list leta hai aur exact `runs`, `wickets`, `overs` (sirf legal balls count karta hai, wide/no-ball ignore!), `runRate`, batters, bowlers, aur current over chips nikalta hai. Unit test karna super easy hai.
- **`src/lib/scoring.js`**: Pure prediction scoring engine. Buckets: `0-5`, `6-10`, `11+`. Exact match = **10 pts**, adjacent bucket = **3 pts**, warna **0 pts**.
- **`src/lib/ai.js`**: Groq API wrapper + safety guardrails:
  - `generateBallCommentary`: sirf us ek ball ke facts bhejta hai. Agar 0 WS listeners connected hain ya Groq down/429 hai, turant template commentary return karta hai.
  - `moderateChatMessage`: pehle normalized English + Hindi/Hinglish word list check karta hai (leetspeak aur stretched letters jaise `fuuuuck` ko pakadta hai), phir Groq LLM safety classifier.
  - `classifyAskIntent`: LLM se sirf JSON intent (`top_scorer`, `score`, `unsupported` etc.) leta hai — **numbers kabhi nahi**.
  - `generateInningsSummary`: innings khatam hone par 3 grounded highlights banata hai.
- **`src/lib/ask.js`**: Grounded Q&A engine. Step 1: intent nikalo (LLM ya keyword fallback). Step 2: MongoDB se actual balls laao, `computeScorecard()` se exact stats compute karo, aur code khud sentence banaye. Zero hallucination!
- **`src/ws/hub.js`**: Native `ws` server mounted at `/ws?matchId=<id>&since=<seq>`. Match rooms maintain karta hai, 25s ping/pong heartbeat chalata hai, aur reconnect clients ke liye **buffer → DB replay → deduplicated flush** pattern implement karta hai.
- **`src/sim/simulator.js`**: Always-live `demo` T20 simulator (every 2.5s). Runs, wickets, wides, no-balls, strike rotation, named players, 2 innings, aur infinite loop (`matchNumber + 1`). Ball ko **pehle** broadcast karta hai, phir async AI commentary / prediction scoring / innings summary fire karta hai.
- **`src/routes/`**:
  - `auth.js`: `/signup` (role hamesha `fan`), `/login`, `/me`
  - `matches.js`: `/matches`, `/matches/:id/balls?since=`, `/scorecard`, `/simulate` (admin only `403`)
  - `predictions.js`: `/predictions` (lock check via `Ball.exists`, unique index `409`), `/predictions/me`, `/leaderboard`
  - `chat.js`: sliding-window rate limit (5 msg / 10 sec → `429`), hybrid moderation (`422`), WS broadcast
  - `ask.js`: `/ask` aur `/summary`
- **`public/`**: Mobile-first dark stadium-green UI (`index.html`, `styles.css`, `app.js`). No build step. Tabs with keyboard arrows, `aria-live` scoreboard, auto-reconnect WS tracking `lastSeq`, Voice Ask via Web Speech API.
- **`tests/`**: `scorecard.test.js` (unit tests), `contract.test.js` (API contract), `ws-load.test.js` (50-client WS fan-out + reconnect replay).

---

## Likely Interview Questions & Crisp Answers

### Q1. "How does a reconnecting fan get missed balls without gaps or duplicates?"
> Jab client reconnect karta hai with `since=N`, hum socket ko room me add karke `ws.replaying = true` set karte hain aur `ws.buffer = []` start karte hain. DB query chal rahi hoti hai us beech agar koi live ball aati hai, wo seedha send hone ki jagah `ws.buffer` me queue ho jaati hai. Phir DB se `seq > N` balls ascending order me bhej kar `ws.sentSeq` update karte hain, aur uske baad buffer sort karke sirf wahi balls flush karte hain jinka `seq > ws.sentSeq`. Isse zero gap aur zero duplicate milta hai.

### Q2. "How do you stop the AI from inventing or hallucinating cricket stats?"
> Humne AI ko math ya answer likhne ka kaam diya hi nahi hai! `/ask` me Groq LLM sirf user ke question ka **intent** classify karke JSON return karta hai (`top_scorer`, `score`, `run_rate`, `unsupported`, etc.). Uske baad hamara deterministic JS code MongoDB se real ball docs laata hai, `computeScorecard()` chalata hai, aur khud sentence banata hai. Weather, toss, ya "who will win" jaise questions `unsupported` mark hoke politely refuse ho jaate hain.

### Q3. "Why doesn't slow AI commentary block the live ball feed?"
> Simulator me `ball` save hone ke turant baad WebSocket pe `{"type":"ball","seq":...}` broadcast ho jaata hai. AI commentary background me `Promise` ke through bina `await` kiye chalti hai; result aane pe `{"type":"commentary","seq":...}` alag event ke roop me bhej diya jaata hai aur UI usi `seq` wale item ko patch kar deta hai. Agar koi viewer connected na ho ya Groq rate-limit/timeout de, toh template fallback use hota hai.

### Q4. "How do you prevent duplicate predictions or betting after an over starts?"
> Do layers hain: (1) Server `Ball.exists({ matchId, matchNumber, innings, over })` check karta hai — agar us over ki 1 bhi ball (wide/no-ball bhi) gir chuki hai, HTTP `409` deke lock kar deta hai. (2) MongoDB me compound unique index hai `(matchId, matchNumber, userId, innings, over)` — race condition me bhi double prediction insert nahi ho sakti.

### Q5. "What breaks first at 100,000 concurrent fans, and how would you fix it?"
> Sabse pehle **single Node.js WebSocket server** choke karega — 100k sockets ka RAM, event-loop `ws.send()` loop, aur outbound bandwidth 1s SLA tod denge. Fix: stateless WS edge pods horizontally scale karo (10–20 pods × 5k–10k sockets) aur unhe **Redis Pub/Sub** (ya Kafka/NATS) se connect karo taaki ek ball publish ho aur sab pods parallel fan-out karein. Second bottleneck reconnect storms pe MongoDB reads hoga — use Redis ring buffer cache for recent 500 balls. Third bottleneck in-memory chat rate-limit `Map` hoga — Redis atomic sliding window pe shift karenge.
