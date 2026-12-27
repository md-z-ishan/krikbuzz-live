const os = require('os');
const crypto = require('crypto');
const { createClient } = require('redis');

const CHANNEL = 'krikbuzz:match-events';
const QUOTA_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
const PEER_ANNOUNCE_INTERVAL_MS = 5 * 60 * 1000; // ~288 cmds/day (~8.6k/mo)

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

function classifyRedisError(err) {
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('wrongpass') || msg.includes('noauth') || msg.includes('noperm')) {
    return 'auth';
  }
  if (msg.includes('max requests') || msg.includes('limit exceeded') || msg.includes('quota')) {
    return 'quota';
  }
  return 'transient';
}

/**
 * Optional Redis Pub/Sub event bus + distributed rate limiter.
 *
 * Designed for Upstash Free Tier (500,000 commands/month) & resilient fallback:
 * - Uses separate publisher & subscriber connections (TLS auto-enabled on rediss://).
 * - Peer discovery (peer_hello / peer_ack / peer_bye): skips publishing high-frequency
 *   match events when no sibling instance is subscribed (>99% command reduction in
 *   single-instance mode!).
 * - Graceful single-instance fallback on WRONGPASS, disconnect, or quota exhaustion
 *   (no infinite auth retry storms, zero crashes, honest /api/status mode reporting).
 */
async function createRedisBus({
  redisUrl = '',
  instanceId = '',
  onRemoteMessage = null,
  alwaysPublish = false,
} = {}) {
  const resolvedId = instanceId || `${os.hostname()}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;

  if (!redisUrl) {
    return {
      enabled: false,
      instanceId: resolvedId,
      isConnected: () => false,
      getPeerCount: () => 0,
      getStatus: () => ({ mode: 'single-instance', connected: false, peerCount: 0, instanceId: resolvedId }),
      publish: async () => false,
      checkRateLimit: async () => null,
      setMessageHandler: () => {},
      close: async () => {},
    };
  }

  let messageHandler = onRemoteMessage;
  let pubReady = false;
  let subReady = false;
  let authFailed = false;
  let quotaCooldownUntil = 0;
  let publishCount = 0;
  let skippedNoPeerCount = 0;
  let publishFailures = 0;
  let announceTimer = null;
  const peers = new Set(); // active sibling instanceIds

  function isQuotaCoolingDown() {
    return Date.now() < quotaCooldownUntil;
  }

  function handleError(role, err) {
    const kind = classifyRedisError(err);
    if (role === 'publisher') pubReady = false;
    if (role === 'subscriber') subReady = false;

    if (kind === 'auth') {
      if (!authFailed) {
        authFailed = true;
        console.warn(`[redis] ${role} authentication failed — falling back to single-instance mode (check REDIS_URL).`);
      }
      return;
    }
    if (kind === 'quota') {
      quotaCooldownUntil = Date.now() + QUOTA_COOLDOWN_MS;
      console.warn(`[redis] ${role} quota reached — cooling down for 5 min and falling back to single-instance mode.`);
      return;
    }
    console.warn(`[redis] ${role} error: ${err.message}`);
  }

  const reconnectStrategy = (retries) => {
    if (authFailed) return new Error('Redis authentication failed; stopping reconnect loop.');
    if (retries >= 12) return 10000;
    return Math.min(retries * 300, 5000);
  };

  const clientOptions = {
    url: redisUrl,
    socket: {
      reconnectStrategy,
      connectTimeout: 5000,
      // Explicitly enable TLS verification when rediss:// is used (e.g. Upstash)
      tls: redisUrl.startsWith('rediss://') ? true : undefined,
    },
  };

  const pubClient = createClient(clientOptions);
  const subClient = pubClient.duplicate();

  pubClient.on('ready', () => {
    pubReady = true;
    authFailed = false;
    console.log(`[redis] publisher connected (${redactRedisUrl(redisUrl)})`);
  });
  pubClient.on('end', () => { pubReady = false; });
  pubClient.on('error', (err) => handleError('publisher', err));

  subClient.on('ready', () => {
    subReady = true;
    console.log(`[redis] subscriber connected (${resolvedId})`);
  });
  subClient.on('end', () => { subReady = false; });
  subClient.on('error', (err) => handleError('subscriber', err));

  async function sendControl(controlType) {
    if (!pubReady || !pubClient.isOpen || authFailed || isQuotaCoolingDown()) return false;
    try {
      await pubClient.publish(
        CHANNEL,
        JSON.stringify({ origin: resolvedId, control: controlType, ts: Date.now() })
      );
      publishCount += 1;
      return true;
    } catch (err) {
      handleError('publisher', err);
      return false;
    }
  }

  function currentMode() {
    if (authFailed) return 'redis-auth-fallback';
    if (isQuotaCoolingDown()) return 'redis-quota-fallback';
    if (pubReady && subReady && pubClient.isOpen && subClient.isOpen) return 'redis-pubsub';
    return 'redis-degraded';
  }

  function getStatus() {
    return {
      mode: currentMode(),
      connected: currentMode() === 'redis-pubsub',
      tls: redisUrl.startsWith('rediss://'),
      pubReady,
      subReady,
      peerCount: peers.size,
      publishCount,
      skippedNoPeerCount,
      publishFailures,
      authFailed,
      quotaCoolingDown: isQuotaCoolingDown(),
      instanceId: resolvedId,
    };
  }

  async function closeClients() {
    if (announceTimer) {
      clearInterval(announceTimer);
      announceTimer = null;
    }
    try {
      if (pubReady && pubClient.isOpen && peers.size > 0) {
        await sendControl('peer_bye');
      }
    } catch (_err) {
      // ignore during shutdown
    }
    try {
      if (subClient.isOpen) await subClient.unsubscribe(CHANNEL);
    } catch (_err) {
      // ignore during shutdown
    }
    await Promise.allSettled([
      subClient.isOpen ? subClient.destroy() : Promise.resolve(),
      pubClient.isOpen ? pubClient.destroy() : Promise.resolve(),
    ]);
  }

  // Attempt initial connection cleanly — NEVER crash server on bad Redis URL or outage
  try {
    await Promise.all([pubClient.connect(), subClient.connect()]);
    await subClient.subscribe(CHANNEL, (raw) => {
      try {
        const envelope = JSON.parse(raw);
        if (!envelope || envelope.origin === resolvedId) return;

        // Handle lightweight peer presence control frames
        if (envelope.control === 'peer_hello') {
          peers.add(envelope.origin);
          sendControl('peer_ack').catch(() => {});
          return;
        }
        if (envelope.control === 'peer_ack') {
          peers.add(envelope.origin);
          return;
        }
        if (envelope.control === 'peer_bye') {
          peers.delete(envelope.origin);
          return;
        }

        // Any real event from another instance proves that peer is alive
        peers.add(envelope.origin);
        if (messageHandler && envelope.matchId && envelope.message) {
          messageHandler(envelope.matchId, envelope.message);
        }
      } catch (err) {
        console.warn('[redis] failed to parse pub/sub event:', err.message);
      }
    });

    // Announce presence so sibling instances immediately begin cross-instance fan-out
    await sendControl('peer_hello');
    announceTimer = setInterval(() => {
      sendControl('peer_hello').catch(() => {});
    }, PEER_ANNOUNCE_INTERVAL_MS);
    if (typeof announceTimer.unref === 'function') announceTimer.unref();
  } catch (err) {
    handleError('startup', err);
    await closeClients();
    return {
      enabled: false,
      instanceId: resolvedId,
      isConnected: () => false,
      getPeerCount: () => 0,
      getStatus,
      publish: async () => false,
      checkRateLimit: async () => null,
      setMessageHandler: (fn) => { messageHandler = fn; },
      close: async () => {},
    };
  }

  function isConnected() {
    return currentMode() === 'redis-pubsub';
  }

  async function publish(matchId, message) {
    if (!isConnected()) {
      publishFailures += 1;
      return false;
    }
    // Command-budget optimization for Upstash 500k/mo free tier:
    // skip publishing when no sibling instance is subscribed (saves ~2M cmds/month!)
    if (!alwaysPublish && peers.size === 0) {
      skippedNoPeerCount += 1;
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
      publishCount += 1;
      return true;
    } catch (err) {
      publishFailures += 1;
      handleError('publisher', err);
      return false;
    }
  }

  async function checkRateLimit(scopeKey, maxReq, windowMs) {
    if (!isConnected()) {
      return null; // graceful degradation to local in-memory limiter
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
      handleError('ratelimit', err);
      return null;
    }
  }

  return {
    enabled: true,
    instanceId: resolvedId,
    isConnected,
    getPeerCount: () => peers.size,
    getStatus,
    publish,
    checkRateLimit,
    setMessageHandler: (fn) => { messageHandler = fn; },
    close: closeClients,
  };
}

module.exports = { createRedisBus, classifyRedisError, redactRedisUrl, CHANNEL };
