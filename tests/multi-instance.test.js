/**
 * Two-instance Redis Pub/Sub + MongoDB single-writer lease integration test.
 * Requires running local MongoDB + Redis:
 *   BASE_A=http://127.0.0.1:3021 BASE_B=http://127.0.0.1:3022 node --test tests/multi-instance.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');

const BASE_A = (process.env.BASE_A || 'http://127.0.0.1:3021').replace(/\/$/, '');
const BASE_B = (process.env.BASE_B || 'http://127.0.0.1:3022').replace(/\/$/, '');
const WS_A = BASE_A.replace(/^http/, 'ws');
const WS_B = BASE_B.replace(/^http/, 'ws');

async function api(base, path, options = {}) {
  const res = await fetch(`${base}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body, headers: res.headers };
}

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const t = setTimeout(() => { ws.terminate(); reject(new Error(`timeout ${url}`)); }, 8000);
    ws.once('open', () => { clearTimeout(t); resolve(ws); });
    ws.once('error', (err) => { clearTimeout(t); reject(err); });
  });
}

test('multi-instance: single simulator owner, Redis ball/chat/leaderboard sync, distributed rate limit, concurrent predictions', async () => {
  const [statusA, statusB] = await Promise.all([
    api(BASE_A, '/api/status'),
    api(BASE_B, '/api/status'),
  ]);
  assert.equal(statusA.status, 200);
  assert.equal(statusB.status, 200);
  assert.equal(statusA.body.redis.connected, true, 'Instance A Redis must be connected');
  assert.equal(statusB.body.redis.connected, true, 'Instance B Redis must be connected');
  assert.notEqual(statusA.body.instanceId, statusB.body.instanceId);

  // Single-writer check: at most one instance owns the simulator lease
  const owners = [statusA.body.simulatorOwner, statusB.body.simulatorOwner].filter(Boolean);
  assert.equal(owners.length, 1, `Expected exactly 1 simulator owner, got ${owners.length}`);

  // Connect WS clients to BOTH instances
  const wsA = await openWs(`${WS_A}/ws?matchId=demo`);
  const wsB = await openWs(`${WS_B}/ws?matchId=demo`);

  const ballsA = [];
  const ballsB = [];
  const chatsB = [];
  const leaderboardsB = [];

  wsA.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type === 'ball') ballsA.push(m.seq);
  });
  wsB.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type === 'ball') ballsB.push(m.seq);
    if (m.type === 'chat') chatsB.push(m);
    if (m.type === 'leaderboard') leaderboardsB.push(m);
  });

  // Signup fan on A, use same JWT on BOTH instances
  const email = `multi_${Date.now()}@example.com`;
  const signup = await api(BASE_A, '/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'Password123!', name: 'Multi Fan' }),
  });
  assert.equal(signup.status, 201);
  const authHeaders = { Authorization: `Bearer ${signup.body.token}` };

  // Chat posted on A must appear on B over Redis Pub/Sub
  const chatRes = await api(BASE_A, '/api/matches/demo/chat', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ text: 'Cross instance cheer!' }),
  });
  assert.equal(chatRes.status, 201);

  // Concurrent duplicate prediction race: 5 simultaneous requests on A & B -> exactly 1 succeeds (201), 4 fail (409)
  const sc = await api(BASE_A, '/api/matches/demo/scorecard');
  const openOver = Math.min(19, (sc.body.match.nextPredictableOver ?? 19) + 2);
  const innings = sc.body.scorecard.innings;

  const predResults = await Promise.all([
    api(BASE_A, '/api/matches/demo/predictions', { method: 'POST', headers: authHeaders, body: JSON.stringify({ innings, over: openOver, bucket: '6-10' }) }),
    api(BASE_B, '/api/matches/demo/predictions', { method: 'POST', headers: authHeaders, body: JSON.stringify({ innings, over: openOver, bucket: '6-10' }) }),
    api(BASE_A, '/api/matches/demo/predictions', { method: 'POST', headers: authHeaders, body: JSON.stringify({ innings, over: openOver, bucket: '0-5' }) }),
    api(BASE_B, '/api/matches/demo/predictions', { method: 'POST', headers: authHeaders, body: JSON.stringify({ innings, over: openOver, bucket: '11+' }) }),
    api(BASE_A, '/api/matches/demo/predictions', { method: 'POST', headers: authHeaders, body: JSON.stringify({ innings, over: openOver, bucket: '6-10' }) }),
  ]);
  const createdCount = predResults.filter((r) => r.status === 201).length;
  const conflictCount = predResults.filter((r) => r.status === 409).length;
  assert.equal(createdCount, 1, 'Only 1 concurrent prediction may succeed');
  assert.equal(conflictCount, 4, 'Remaining 4 concurrent predictions must return 409');

  // Distributed rate limit: 2 more on A + 3 more on B (total 6 in <10s including first message) -> must hit 429!
  const rlStatuses = [];
  for (let i = 0; i < 5; i += 1) {
    const target = i % 2 === 0 ? BASE_B : BASE_A;
    const r = await api(target, '/api/matches/demo/chat', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: `Cheer ${i} across instances!` }),
    });
    rlStatuses.push({ status: r.status, limiter: r.body?.limiter });
  }
  assert.ok(rlStatuses.some((x) => x.status === 429), `Expected distributed 429, got ${JSON.stringify(rlStatuses)}`);

  // Wait up to 6s so both instances receive live balls from the single owner
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline && (ballsA.length < 2 || ballsB.length < 2)) {
    await new Promise((r) => setTimeout(r, 150));
  }

  wsA.close();
  wsB.close();

  assert.ok(chatsB.some((c) => c.text === 'Cross instance cheer!'), 'Chat from A must reach WS client on B');
  assert.ok(leaderboardsB.length >= 1, 'Leaderboard update from A must reach WS client on B');
  assert.ok(ballsA.length >= 2 && ballsB.length >= 2, 'Both instances must receive balls');

  // Overlapping seqs must match with zero duplicates
  const uniqA = new Set(ballsA);
  const uniqB = new Set(ballsB);
  assert.equal(uniqA.size, ballsA.length, 'No duplicate balls on A');
  assert.equal(uniqB.size, ballsB.length, 'No duplicate balls on B');
  const shared = ballsA.filter((s) => uniqB.has(s));
  assert.ok(shared.length >= 1, `Expected shared seqs across A (${ballsA}) and B (${ballsB})`);

  // Cross-instance reconnect replay on B
  const maxSeq = Math.max(...shared);
  const since = Math.max(0, maxSeq - 2);
  const replayed = [];
  const wsReplay = await openWs(`${WS_B}/ws?matchId=demo&since=${since}`);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('replay timeout')), 8000);
    wsReplay.on('message', (d) => {
      const m = JSON.parse(String(d));
      if (m.type === 'ball') replayed.push(m.seq);
      if (m.type === 'replay_complete') { clearTimeout(t); resolve(); }
    });
  });
  wsReplay.close();
  assert.ok(replayed.length >= 2, 'Cross-instance replay must return missed balls');
  for (let i = 1; i < replayed.length; i += 1) {
    assert.ok(replayed[i] > replayed[i - 1], 'Replayed seqs must strictly increase');
  }
});
