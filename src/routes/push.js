const express = require('express');
const webpush = require('web-push');
const config = require('../config');
const { PushSubscription } = require('../models');

let vapidConfigured = false;
if (config.vapidPublicKey && config.vapidPrivateKey) {
  try {
    webpush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
    vapidConfigured = true;
  } catch (err) {
    console.warn('[push] invalid VAPID keys, disabling background Web Push:', err.message);
  }
}

function isWebPushEnabled() {
  return vapidConfigured;
}

/**
 * Send background Web Push notifications for a wicket delivery.
 * Atomically updates lastNotifiedSeq so concurrent calls never duplicate alerts.
 * Automatically deletes expired/revoked endpoints (HTTP 404 / 410).
 */
async function sendWicketPushNotifications(ball, { sendFn = null } = {}) {
  const activeSender = sendFn || ((sub, payload, opts) => webpush.sendNotification(sub, payload, opts));
  if ((!vapidConfigured && !sendFn) || !ball || !ball.wicket) return { sent: 0, removed: 0 };

  const subs = await PushSubscription.find({
    matchId: ball.matchId,
    lastNotifiedSeq: { $lt: ball.seq },
  }).lean();

  if (subs.length === 0) return { sent: 0, removed: 0 };

  const payload = JSON.stringify({
    title: 'WICKET! — Krikbuzz Live',
    body: `${ball.dismissedBatter || ball.batter} is ${ball.wicketType || 'out'} (b ${ball.bowler}) • ${ball.over}.${ball.ballInOver}`,
    seq: ball.seq,
    matchId: ball.matchId,
    url: '/',
  });

  let sent = 0;
  let removed = 0;

  await Promise.allSettled(
    subs.map(async (sub) => {
      // Atomic duplicate guard per subscription + seq
      const claimed = await PushSubscription.findOneAndUpdate(
        { _id: sub._id, lastNotifiedSeq: { $lt: ball.seq } },
        { $set: { lastNotifiedSeq: ball.seq } },
        { returnDocument: 'after' }
      );
      if (!claimed) return;

      try {
        await activeSender(
          { endpoint: sub.endpoint, keys: sub.keys },
          payload,
          { TTL: 60 }
        );
        sent += 1;
      } catch (err) {
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          await PushSubscription.deleteOne({ _id: sub._id });
          removed += 1;
        }
      }
    })
  );

  return { sent, removed };
}

function createPushRouter() {
  const router = express.Router();

  // GET /api/push/vapid-public-key
  router.get('/vapid-public-key', (_req, res) => {
    res.json({
      enabled: vapidConfigured,
      publicKey: vapidConfigured ? config.vapidPublicKey : null,
    });
  });

  // POST /api/push/subscribe { matchId, subscription }
  router.post('/subscribe', async (req, res) => {
    try {
      if (!vapidConfigured) {
        return res.status(503).json({
          error: 'Background Web Push is not configured on this server (missing VAPID keys).',
        });
      }
      const matchId = String(req.body?.matchId || 'demo').trim();
      const sub = req.body?.subscription;
      if (
        !sub ||
        typeof sub.endpoint !== 'string' ||
        !sub.endpoint.startsWith('https://') ||
        !sub.keys?.p256dh ||
        !sub.keys?.auth
      ) {
        return res.status(400).json({ error: 'Invalid Web Push subscription payload.' });
      }

      await PushSubscription.findOneAndUpdate(
        { endpoint: sub.endpoint },
        {
          $set: {
            matchId,
            endpoint: sub.endpoint,
            keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) },
          },
        },
        { upsert: true, returnDocument: 'after' }
      );

      return res.status(201).json({ ok: true });
    } catch (err) {
      console.error('[push/subscribe]', err.message);
      return res.status(500).json({ error: 'Could not save push subscription.' });
    }
  });

  // DELETE /api/push/unsubscribe { endpoint }
  router.delete('/unsubscribe', async (req, res) => {
    try {
      const endpoint = String(req.body?.endpoint || '').trim();
      if (!endpoint) {
        return res.status(400).json({ error: 'endpoint is required.' });
      }
      await PushSubscription.deleteOne({ endpoint });
      return res.json({ ok: true });
    } catch (err) {
      console.error('[push/unsubscribe]', err.message);
      return res.status(500).json({ error: 'Could not remove push subscription.' });
    }
  });

  return router;
}

module.exports = { createPushRouter, sendWicketPushNotifications, isWebPushEnabled };
