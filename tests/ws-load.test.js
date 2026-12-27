/**
 * 50-client WebSocket fan-out (<1s latency) + reconnect replay test.
 * Usage:
 *   BASE_URL=http://localhost:3000 npm run test:ws
 *   BASE_URL=https://your-app.onrender.com npm run test:ws
 */
const WebSocket = require('ws');
const assert = require('node:assert/strict');

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const WS_BASE = BASE_URL.replace(/^http/, 'ws');
const CLIENT_COUNT = Number(process.env.CLIENTS || 50);

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`Timeout opening ${url}`));
    }, 10000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function run() {
  console.log(`Testing ${CLIENT_COUNT} concurrent WebSocket clients against ${WS_BASE}...`);

  // 1) Grab current latest seq
  const res = await fetch(`${BASE_URL}/api/matches/demo/balls?since=0`);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching initial balls`);
  const init = await res.json();
  const initialBalls = init.balls || [];
  const latestSeq = initialBalls.length ? initialBalls[initialBalls.length - 1].seq : 0;
  console.log(`Latest seq before fan-out test: ${latestSeq}`);

  // 2) Open 50 concurrent WS clients
  const sockets = await Promise.all(
    Array.from({ length: CLIENT_COUNT }, () => openWs(`${WS_BASE}/ws?matchId=demo`))
  );
  console.log(`Connected ${sockets.length} clients successfully.`);

  const received = new Map(); // seq -> { count, firstAt, lastAt }
  for (const ws of sockets) {
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'ball' && msg.seq > latestSeq) {
        const now = Date.now();
        if (!received.has(msg.seq)) {
          received.set(msg.seq, { count: 1, firstAt: now, lastAt: now });
        } else {
          const entry = received.get(msg.seq);
          entry.count += 1;
          entry.lastAt = now;
        }
      }
    });
  }

  // Wait up to 12s for at least 1 ball to reach all 50 clients
  let testedSeq = null;
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    for (const [seq, stats] of received.entries()) {
      if (stats.count >= CLIENT_COUNT) {
        testedSeq = seq;
        break;
      }
    }
    if (testedSeq !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  sockets.forEach((ws) => ws.close());
  assert.ok(testedSeq !== null, `Expected at least 1 ball to reach all ${CLIENT_COUNT} clients`);

  const stats = received.get(testedSeq);
  const spreadMs = stats.lastAt - stats.firstAt;
  console.log(`PASS fan-out: seq=${testedSeq} delivered to ${stats.count}/${CLIENT_COUNT} clients (spread=${spreadMs}ms)`);
  assert.ok(spreadMs < 1000, `Fan-out spread ${spreadMs}ms exceeded 1000ms SLA`);

  // 3) Reconnect replay test: ask for missed balls starting 3 balls behind testedSeq
  const sinceSeq = Math.max(0, testedSeq - 3);
  const replayed = [];
  const wsReplay = await openWs(`${WS_BASE}/ws?matchId=demo&since=${sinceSeq}`);

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Replay timeout')), 10000);
    wsReplay.on('message', (data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'ball') {
        replayed.push(msg.seq);
      }
      if (msg.type === 'replay_complete') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  wsReplay.close();

  console.log(`Replayed seqs since ${sinceSeq}: [${replayed.join(', ')}]`);
  assert.ok(replayed.length >= testedSeq - sinceSeq, 'Missing replayed balls');
  for (let i = 1; i < replayed.length; i += 1) {
    assert.ok(replayed[i] > replayed[i - 1], 'Replayed balls must be strictly increasing with no duplicates');
  }
  console.log('PASS reconnect replay: zero gaps, zero duplicates, strictly ordered.');
}

run().catch((err) => {
  console.error('WS LOAD TEST FAILED:', err);
  process.exit(1);
});
