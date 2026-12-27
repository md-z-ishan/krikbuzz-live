const os = require('os');
const crypto = require('crypto');
const { createClient } = require('redis');

const CHANNEL = 'krikbuzz:match-events';

// Atomic sliding-window rate limiter Lua script (shared across all Node instances)
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local maxReq = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)
local count = redis.call('ZCARD', key)
if count >= maxReq then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryMs = windowMs
  if oldest[2] then
    retryMs = math.max(100, windowMs - (now - tonumber(oldest[2])))
  end
  return {0, retryMs}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, windowMs + 1000)
return {1, 0}
`;

function redactRedisUrl(url) {
  return String(url || '').replace(/\/\/[^@]+@/, '//[redacted]@');
}

/**
 * Optional Redis Pub/Sub event bus + distributed rate limiter.
 * Preserves full single-instance functionality when REDIS_URL is not configured.
 * Uses separate publisher & subscriber connections per Redis protocol requirements.
 */
async function createRedisBus({ redisUrl = '', instanceId = '', onRemoteMessage = null } = {}) {
  const resolvedId = instanceId || `${os.hostname()}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;

  if (!redisUrl) {
    return {
      enabled: false,
      instanceId: resolvedId,
      isConnected: () => false,
      getStatus: () => ({ mode: 'single-instance', connected: false, instanceId: resolvedId }),
      publish: async () => false,
      checkRateLimit: async () => null, // null tells caller to use local in-memory limiter
      setMessageHandler: () => {},
      close: async () => {},
    };
  }

  let messageHandler = onRemoteMessage;
  let pubReady = false;
  let subReady = false;
  let publishFailures = 0;

  const reconnectStrategy = (retries) => Math.min(retries * 250, 5000);

  const pubClient = createClient({
    url: redisUrl,
    socket: { reconnectStrategy },
  });
  const subClient = pubClient.duplicate();

  pubClient.on('ready', () => {
    pubReady = true;
    console.log(`[redis] publisher connected (${redactRedisUrl(redisUrl)})`);
  });
  pubClient.on('end', () => { pubReady = false; });
  pubClient.on('error', (err) => {
    pubReady = false;
    console.warn(`[redis] publisher error: ${err.message}`);
  });

  subClient.on('ready', () => {
    subReady = true;
    console.log(`[redis] subscriber connected (${resolvedId})`);
  });
  subClient.on('end', () => { subReady = false; });
  subClient.on('error', (err) => {
    subReady = false;
    console.warn(`[redis] subscriber error: ${err.message}`);
  });

  await Promise.all([pubClient.connect(), subClient.connect()]);

  await subClient.subscribe(CHANNEL, (raw) => {
    try {
      const envelope = JSON.parse(raw);
      // Prevent feedback loops & duplicate broadcasts on the originating instance
      if (!envelope || envelope.origin === resolvedId) return;
      if (messageHandler && envelope.matchId && envelope.message) {
        messageHandler(envelope.matchId, envelope.message);
      }
    } catch (err) {
      console.warn('[redis] failed to parse pub/sub event:', err.message);
    }
  });

  function isConnected() {
    return pubReady && subReady && pubClient.isOpen && subClient.isOpen;
  }

  async function publish(matchId, message) {
    if (!pubReady || !pubClient.isOpen) {
      publishFailures += 1;
      return false;
    }
    try {
      const envelope = JSON.stringify({
        origin: resolvedId,
        matchId,
        message,
        publishedAt: Date.now(),
      });
      await pubClient.publish(CHANNEL, envelope);
      return true;
    } catch (err) {
      publishFailures += 1;
      console.warn('[redis] publish error:', err.message);
      return false;
    }
  }

  async function checkRateLimit(scopeKey, maxReq, windowMs) {
    if (!pubReady || !pubClient.isOpen) {
      return null; // graceful degradation to in-memory limiter
    }
    try {
      const now = Date.now();
      const member = `${now}-${crypto.randomBytes(4).toString('hex')}`;
      const res = await pubClient.eval(SLIDING_WINDOW_LUA, {
        keys: [`krikbuzz:rl:${scopeKey}`],
        arguments: [String(now), String(windowMs), String(maxReq), member],
      });
      const allowed = Number(res[0]) === 1;
      const retryAfterMs = Number(res[1]) || 0;
      return {
        allowed,
        retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil(retryAfterMs / 1000)),
        source: 'redis',
      };
    } catch (err) {
      console.warn('[redis] rate limit error, falling back to memory:', err.message);
      return null;
    }
  }

  return {
    enabled: true,
    instanceId: resolvedId,
    isConnected,
    getStatus: () => ({
      mode: isConnected() ? 'redis-pubsub' : 'redis-degraded',
      connected: isConnected(),
      pubReady,
      subReady,
      publishFailures,
      instanceId: resolvedId,
    }),
    publish,
    checkRateLimit,
    setMessageHandler: (fn) => { messageHandler = fn; },
    close: async () => {
      try {
        if (subClient.isOpen) await subClient.unsubscribe(CHANNEL);
      } catch (_err) {
        // ignore during shutdown
      }
      await Promise.allSettled([
        subClient.isOpen ? subClient.quit() : Promise.resolve(),
        pubClient.isOpen ? pubClient.quit() : Promise.resolve(),
      ]);
    },
  };
}

module.exports = { createRedisBus, CHANNEL };
