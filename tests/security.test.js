/**
 * Security & authorization regression tests against a running server.
 * Usage: BASE_URL=http://127.0.0.1:3000 node --test tests/security.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');

test('security: headers set, x-powered-by removed, auth enforced, malformed JSON sanitized', async () => {
  const health = await fetch(`${BASE_URL}/api/health`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('x-frame-options'), 'DENY');
  assert.equal(health.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.ok(health.headers.get('content-security-policy'));
  assert.equal(health.headers.get('x-powered-by'), null);

  // Unauthenticated simulate must return 401
  const simNoAuth = await fetch(`${BASE_URL}/api/matches/demo/simulate`, { method: 'POST' });
  assert.equal(simNoAuth.status, 401);

  // Malformed JSON must return sanitized 400 without stack trace
  const badJson = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad json',
  });
  assert.equal(badJson.status, 400);
  const badBody = await badJson.text();
  assert.ok(!badBody.includes('SyntaxError') && !badBody.includes('node_modules'));

  // Signup role escalation ignored
  const email = `sec_${Date.now()}@example.com`;
  const signup = await fetch(`${BASE_URL}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password123!', name: 'Sec User', role: 'admin' }),
  });
  assert.equal(signup.status, 201);
  const sData = await signup.json();
  assert.equal(sData.user.role, 'fan');

  // Fan rejected from admin-only simulate
  const simFan = await fetch(`${BASE_URL}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sData.token}` },
  });
  assert.equal(simFan.status, 403);
});
