const express = require('express');
const { ChatMessage } = require('../models');
const { requireAuth } = require('../middleware/auth');
const { moderateChatMessage } = require('../lib/ai');

const MATCH_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10_000;
const PRUNE_INTERVAL_MS = 60_000;

function createChatRouter(wsHub, { redisBus = null } = {}) {
  const router = express.Router();
  router.param('id', (_req, res, next, id) => {
    if (!MATCH_ID_RE.test(id)) {
      return res.status(400).json({ error: 'Invalid match id.' });
    }
    return next();
  });
  const userTimestamps = new Map(); // userId -> number[]

  // Periodically prune idle users from in-memory fallback map to prevent memory growth
  const pruneTimer = setInterval(() => {
    const now = Date.now();
    for (const [uid, list] of userTimestamps.entries()) {
      const fresh = list.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) userTimestamps.delete(uid);
      else userTimestamps.set(uid, fresh);
    }
  }, PRUNE_INTERVAL_MS);
  if (typeof pruneTimer.unref === 'function') pruneTimer.unref();

  function checkLocalRateLimit(userId) {
    const now = Date.now();
    const list = (userTimestamps.get(userId) || []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    if (list.length >= RATE_LIMIT_MAX) {
      const oldest = list[0];
      const retryAfterMs = Math.max(100, RATE_LIMIT_WINDOW_MS - (now - oldest));
      userTimestamps.set(userId, list);
      return { allowed: false, retryAfterSec: Math.ceil(retryAfterMs / 1000), source: 'memory' };
    }
    list.push(now);
    userTimestamps.set(userId, list);
    return { allowed: true, retryAfterSec: 0, source: 'memory' };
  }

  async function checkRateLimit(matchId, userId) {
    if (redisBus && redisBus.enabled) {
      const distributed = await redisBus.checkRateLimit(
        `chat:${matchId}:${userId}`,
        RATE_LIMIT_MAX,
        RATE_LIMIT_WINDOW_MS
      );
      if (distributed) return distributed;
    }
    return checkLocalRateLimit(userId);
  }

  // GET /api/matches/:id/chat
  router.get('/:id/chat', async (req, res) => {
    try {
      const matchId = req.params.id;
      const docs = await ChatMessage.find({ matchId })
        .sort({ timestamp: -1 })
        .limit(50)
        .lean();

      const messages = docs.reverse().map((m) => ({
        id: String(m._id),
        matchId: m.matchId,
        userId: String(m.userId),
        userName: m.userName,
        userRole: m.userRole,
        text: m.text,
        timestamp: m.timestamp,
      }));
      return res.json({ messages });
    } catch (err) {
      console.error('[chat/list]', err.message);
      return res.status(500).json({ error: 'Failed to load chat messages.' });
    }
  });

  // POST /api/matches/:id/chat { text }
  router.post('/:id/chat', requireAuth, async (req, res) => {
    try {
      const matchId = req.params.id;
      const text = String(req.body?.text || '').trim();

      if (!text) {
        return res.status(400).json({ error: 'Message text is required.' });
      }
      if (text.length > 300) {
        return res.status(400).json({ error: 'Message must be 300 characters or fewer.' });
      }

      // Rate limit: 5 messages per 10 seconds per user (distributed via Redis when enabled)
      const rl = await checkRateLimit(matchId, String(req.user._id));
      if (!rl.allowed) {
        res.set('Retry-After', String(rl.retryAfterSec));
        return res.status(429).json({
          error: `Rate limit exceeded. Max 5 messages every 10 seconds. Try again in ${rl.retryAfterSec}s.`,
          limiter: rl.source,
        });
      }

      // Hybrid moderation: English + Hindi/Hinglish word list, then Groq LLM
      const moderation = await moderateChatMessage(text);
      if (moderation.blocked) {
        return res.status(422).json({
          error: moderation.reason || 'Message blocked by moderation policy.',
          source: moderation.source,
        });
      }

      const saved = await ChatMessage.create({
        matchId,
        userId: req.user._id,
        userName: req.user.name,
        userRole: req.user.role,
        text,
        timestamp: new Date(),
      });

      const payload = {
        id: String(saved._id),
        matchId: saved.matchId,
        userId: String(saved.userId),
        userName: saved.userName,
        userRole: saved.userRole,
        text: saved.text,
        timestamp: saved.timestamp,
      };

      wsHub.broadcast(matchId, {
        type: 'chat',
        ...payload,
      });

      return res.status(201).json({ message: payload });
    } catch (err) {
      console.error('[chat/post]', err.message);
      return res.status(500).json({ error: 'Failed to send chat message.' });
    }
  });

  return router;
}

module.exports = { createChatRouter };
