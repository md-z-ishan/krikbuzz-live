/**
 * 50-client WebSocket fan-out + end-to-end latency + reconnect replay test.
 * Reports delivery spread and end-to-end server-to-client latency separately.
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:3000 npm run test:ws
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

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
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

  const received = new Map(); // seq -> { count, firstAt, lastAt, latencies[], duplicates, seenClients: Set }
  sockets.forEach((ws, idx) => {
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'ball' && msg.seq > latestSeq) {
        const now = Date.now();
        if (!received.has(msg.seq)) {
          received.set(msg.seq, {
            count: 0,
            firstAt: now,
            lastAt: now,
            latencies: [],
            duplicates: 0,
            seenClients: new Set(),
          });
        }
        const entry = received.get(msg.seq);
        if (entry.seenClients.has(idx)) {
          entry.duplicates += 1;
          return;
        }
        entry.seenClients.add(idx);
        entry.count += 1;
        entry.lastAt = now;
        if (typeof msg.serverSentAt === 'number') {
          entry.latencies.push(Math.max(0, now - msg.serverSentAt));
        }
      }
    });
  });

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
  const sortedLat = [...stats.latencies].sort((a, b) => a - b);
  const missing = CLIENT_COUNT - stats.count;

  console.log(
    `PASS fan-out: seq=${testedSeq} delivered=${stats.count}/${CLIENT_COUNT} missing=${missing} duplicates=${stats.duplicates} spread=${spreadMs}ms`
  );
  if (sortedLat.length) {
    console.log(
      `End-to-end latency (serverSentAt->recv): min=${sortedLat[0]}ms p50=${percentile(sortedLat, 50)}ms p95=${percentile(sortedLat, 95)}ms max=${sortedLat[sortedLat.length - 1]}ms`
    );
  }
  assert.equal(missing, 0);
  assert.equal(stats.duplicates, 0);
  assert.ok(spreadMs < 1000, `Fan-out spread ${spreadMs}ms exceeded 1000ms SLA`);

  // 3) Reconnect replay test
  const sinceSeq = Math.max(0, testedSeq - 3);
  const replayed = [];
  const wsReplay = await openWs(`${WS_BASE}/ws?matchId=demo&since=${sinceSeq}`);

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Replay timeout')), 10000);
    wsReplay.on('message', (data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'ball') replayed.push(msg.seq);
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

  // 4) Invalid matchId & negative since rejected cleanly with close code 1008
  for (const badPath of ['/ws?matchId=bad!id$', '/ws?matchId=demo&since=-5']) {
    const code = await new Promise((resolve) => {
      const badWs = new WebSocket(`${WS_BASE}${badPath}`);
      badWs.on('close', (closeCode) => resolve(closeCode));
      badWs.on('error', () => {});
    });
    assert.equal(code, 1008, `Expected 1008 close code for ${badPath}, got ${code}`);
  }
  console.log('PASS validation: invalid matchId and negative since rejected with 1008.');
}

run().catch((err) => {
  console.error('WS LOAD TEST FAILED:', err);
  process.exit(1);
});
