/**
 * Tests for idempotent over scoring, concurrent prediction locking,
 * and admin password rotation sync (runs against isolated local MongoDB).
 * Usage: MONGODB_URI=mongodb://127.0.0.1:27018/krikbuzz_test node --test tests/predictions-idempotency.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { User, Match, Ball, Prediction } = require('../src/models');
const { scoreCompletedOver, buildLeaderboard } = require('../src/routes/predictions');

const MONGO_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27018/krikbuzz_unit_test';

test('predictions: idempotent concurrent scoring awards points exactly once', async (t) => {
  try {
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 3000 });
  } catch {
    t.skip('Local MongoDB not running at MONGODB_URI');
    return;
  }

  try {
    const matchId = `idem_${Date.now()}`;
    await Match.create({
      matchId, title: 'T vs T', teamA: 'A', teamB: 'B', teamAShort: 'A', teamBShort: 'B', matchNumber: 1,
    });

    const user = await User.create({
      name: 'Scorer Fan', email: `${matchId}@example.com`, passwordHash: await bcrypt.hash('pass1234', 10), role: 'fan',
    });

    // 6 legal balls totaling 8 runs -> bucket "6-10"
    const balls = [
      { seq: 1, totalRuns: 1 }, { seq: 2, totalRuns: 2 }, { seq: 3, totalRuns: 0 },
      { seq: 4, totalRuns: 4 }, { seq: 5, totalRuns: 1 }, { seq: 6, totalRuns: 0 },
    ].map((b, i) => ({
      matchId, matchNumber: 1, seq: b.seq, innings: 1, over: 0, ballInOver: i + 1,
      legal: true, battingTeam: 'A', bowlingTeam: 'B', batter: 'X', nonStriker: 'Y', bowler: 'Z',
      runsBat: b.totalRuns, runsExtra: 0, extraType: 'none', totalRuns: b.totalRuns,
    }));
    await Ball.insertMany(balls);

    await Prediction.create({
      matchId, matchNumber: 1, userId: user._id, userName: user.name, innings: 1, over: 0, bucket: '6-10',
    });

    const broadcasts = [];
    const mockHub = { broadcast: (_id, msg) => broadcasts.push(msg) };

    // Fire 4 concurrent scoring calls
    const results = await Promise.all([
      scoreCompletedOver(matchId, 1, 1, 0, mockHub),
      scoreCompletedOver(matchId, 1, 1, 0, mockHub),
      scoreCompletedOver(matchId, 1, 1, 0, mockHub),
      scoreCompletedOver(matchId, 1, 1, 0, mockHub),
    ]);

    const totalNewlyScored = results.reduce((sum, r) => sum + r.scoredCount, 0);
    assert.equal(totalNewlyScored, 1, 'Exactly one caller should score the prediction');
    assert.equal(broadcasts.length, 1, 'Leaderboard broadcast must fire exactly once');

    const lb = await buildLeaderboard(matchId, 1);
    assert.equal(lb[0].points, 10);
    assert.equal(lb[0].exactHits, 1);

    // Cleanup isolated test documents
    await Promise.all([
      Match.deleteMany({ matchId }),
      Ball.deleteMany({ matchId }),
      Prediction.deleteMany({ matchId }),
      User.deleteOne({ _id: user._id }),
    ]);
  } finally {
    await mongoose.disconnect();
  }
});
