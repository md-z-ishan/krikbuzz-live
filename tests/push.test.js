/**
 * Tests for genuine background Web Push subscription API, atomic duplicate
 * notification prevention (lastNotifiedSeq), and expired 404/410 cleanup.
 * Runs against isolated local MongoDB with an injected mock sender.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { PushSubscription } = require('../src/models');
const { sendWicketPushNotifications } = require('../src/routes/push');

const MONGO_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27018/krikbuzz_push_test';

test('push: sends wicket notification once per seq and removes expired 410 subscriptions', async (t) => {
  try {
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 3000 });
  } catch {
    t.skip('Local MongoDB not running');
    return;
  }

  const sentTo = [];
  const mockSender = async (sub, payload) => {
    const parsed = JSON.parse(payload);
    if (sub.endpoint.includes('expired')) {
      const err = new Error('Gone');
      err.statusCode = 410;
      throw err;
    }
    sentTo.push({ endpoint: sub.endpoint, seq: parsed.seq, title: parsed.title });
    return { statusCode: 201 };
  };

  const matchId = `push_${Date.now()}`;
  try {
    await PushSubscription.create([
      { matchId, endpoint: `https://push.example.com/active-${matchId}`, keys: { p256dh: 'abc', auth: 'def' }, lastNotifiedSeq: 0 },
      { matchId, endpoint: `https://push.example.com/expired-${matchId}`, keys: { p256dh: 'abc', auth: 'def' }, lastNotifiedSeq: 0 },
    ]);

    const wicketBall = {
      matchId, seq: 15, wicket: true, wicketType: 'bowled',
      batter: 'Rohit Sharma', dismissedBatter: 'Rohit Sharma', bowler: 'Deepak Chahar',
      over: 2, ballInOver: 3,
    };

    const [r1, r2] = await Promise.all([
      sendWicketPushNotifications(wicketBall, { sendFn: mockSender }),
      sendWicketPushNotifications(wicketBall, { sendFn: mockSender }),
    ]);

    assert.equal(sentTo.length, 1, 'Active subscription must receive exactly 1 notification');
    assert.equal(sentTo[0].seq, 15);
    assert.equal(r1.removed + r2.removed, 1, 'Expired 410 subscription must be auto-removed');

    const remaining = await PushSubscription.find({ matchId }).lean();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].lastNotifiedSeq, 15);

    const noWicket = await sendWicketPushNotifications({ ...wicketBall, seq: 16, wicket: false }, { sendFn: mockSender });
    assert.equal(noWicket.sent, 0);
  } finally {
    await PushSubscription.deleteMany({ matchId });
    await mongoose.disconnect();
  }
});
