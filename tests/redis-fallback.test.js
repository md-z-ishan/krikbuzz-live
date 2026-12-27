const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyRedisError, redactRedisUrl, createRedisBus } = require('../src/lib/redis');

test('redis: classifies auth and quota errors accurately and redacts credentials', () => {
  assert.equal(classifyRedisError(new Error('WRONGPASS invalid username-password pair')), 'auth');
  assert.equal(classifyRedisError(new Error('NOAUTH Authentication required')), 'auth');
  assert.equal(classifyRedisError(new Error('ERR max requests limit exceeded')), 'quota');
  assert.equal(classifyRedisError(new Error('ECONNRESET')), 'transient');
  assert.equal(
    redactRedisUrl('rediss://default:supersecret@example.upstash.io:6379'),
    'rediss://[redacted]@example.upstash.io:6379'
  );
});

test('redis: single-instance mode works cleanly when REDIS_URL is empty', async () => {
  const bus = await createRedisBus({ redisUrl: '', instanceId: 'solo-test' });
  assert.equal(bus.enabled, false);
  assert.equal(bus.isConnected(), false);
  assert.equal(bus.getPeerCount(), 0);
  assert.equal(bus.getStatus().mode, 'single-instance');
  assert.equal(await bus.publish('demo', { type: 'ball', seq: 1 }), false);
  assert.equal(await bus.checkRateLimit('u1', 5, 10000), null);
  await bus.close();
});
