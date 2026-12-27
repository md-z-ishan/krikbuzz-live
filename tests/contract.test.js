/**
 * Contract tests against a running Krikbuzz Live server.
 * Usage: BASE_URL=http://localhost:3000 npm run test:contract
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');

async function api(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

test('contract: full required API lifecycle', async () => {
  // 1. Health
  const health = await api('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');

  // 2. Auth signup + login (role enforced as fan)
  const email = `contract_${Date.now()}@example.com`;
  const signup = await api('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'Password123!', name: 'Contract Fan', role: 'admin' }),
  });
  assert.equal(signup.status, 201);
  assert.ok(signup.body.token);
  assert.equal(signup.body.user.role, 'fan'); // server ignores client role escalation!

  const login = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'Password123!' }),
  });
  assert.equal(login.status, 200);
  assert.ok(login.body.token);
  const authHeaders = { Authorization: `Bearer ${login.body.token}` };

  // 3. Matches & sequenced balls
  const matches = await api('/api/matches');
  assert.equal(matches.status, 200);
  assert.ok(Array.isArray(matches.body.matches));
  const demo = matches.body.matches.find((m) => m.matchId === 'demo' || m.id === 'demo');
  assert.ok(demo, 'demo match must exist');

  const ballsRes = await api('/api/matches/demo/balls?since=0');
  assert.equal(ballsRes.status, 200);
  assert.ok(Array.isArray(ballsRes.body.balls));
  if (ballsRes.body.balls.length > 1) {
    assert.ok(ballsRes.body.balls[1].seq > ballsRes.body.balls[0].seq);
  }

  // 4. Fan cannot call admin-only simulate endpoint
  const simForbidden = await api('/api/matches/demo/simulate', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ count: 1 }),
  });
  assert.equal(simForbidden.status, 403);

  // 5. Predictions (valid + duplicate rejection)
  const scRes = await api('/api/matches/demo/scorecard');
  assert.equal(scRes.status, 200);
  const openOver = Math.min(19, scRes.body.match.nextPredictableOver ?? 19);
  const innings = scRes.body.scorecard.innings;

  const pred = await api('/api/matches/demo/predictions', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ innings, over: openOver, bucket: '6-10' }),
  });
  assert.equal(pred.status, 201);

  const dupPred = await api('/api/matches/demo/predictions', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ innings, over: openOver, bucket: '11+' }),
  });
  assert.equal(dupPred.status, 409);

  // 6. Leaderboard
  const lb = await api('/api/matches/demo/leaderboard');
  assert.equal(lb.status, 200);
  assert.ok(Array.isArray(lb.body.leaderboard));

  // 7. Chat moderation (422) + rate limit (429)
  const abuse = await api('/api/matches/demo/chat', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ text: 'you chutiya idiot' }),
  });
  assert.equal(abuse.status, 422);

  let got429 = false;
  for (let i = 0; i < 6; i += 1) {
    const msg = await api('/api/matches/demo/chat', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: `Go team! Cheer ${i}` }),
    });
    if (msg.status === 429) got429 = true;
  }
  assert.equal(got429, true, 'expected HTTP 429 after 5 messages in 10 seconds');

  // 8. Ask the match (grounded + refusal)
  const askScore = await api('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'Who is the top scorer?' }),
  });
  assert.equal(askScore.status, 200);
  assert.ok(typeof askScore.body.answer === 'string' && askScore.body.answer.length > 5);

  const askUnsupported = await api('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'Will it rain tomorrow?' }),
  });
  assert.equal(askUnsupported.status, 200);
  assert.equal(askUnsupported.body.intent, 'unsupported');
});
