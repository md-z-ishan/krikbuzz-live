const express = require('express');
const { Match, Ball, Prediction } = require('../models');
const { requireAuth } = require('../middleware/auth');
const { isValidBucket, scorePrediction } = require('../lib/scoring');

/**
 * Idempotently score all un-scored predictions for a completed over and broadcast
 * live leaderboard updates. Uses atomic findOneAndUpdate({ _id, scored: false }) so
 * concurrent callers across instances can never double-award points.
 */
async function scoreCompletedOver(matchId, matchNumber, innings, over, wsHub) {
  const overBalls = await Ball.find({ matchId, matchNumber, innings, over }).lean();
  if (overBalls.length === 0) return { scoredCount: 0, actualRuns: 0 };

  const actualRuns = overBalls.reduce(
    (sum, b) => sum + Number(b.totalRuns != null ? b.totalRuns : (b.runsBat || 0) + (b.runsExtra || 0)),
    0
  );

  const pending = await Prediction.find({
    matchId,
    matchNumber,
    innings,
    over,
    scored: false,
  }).lean();

  if (pending.length === 0) return { scoredCount: 0, actualRuns };

  let newlyScored = 0;
  for (const pred of pending) {
    const { actualBucket, points } = scorePrediction(pred.bucket, actualRuns);
    const updated = await Prediction.findOneAndUpdate(
      { _id: pred._id, scored: false },
      {
        $set: {
          actualRuns,
          actualBucket,
          points,
          scored: true,
        },
      },
      { returnDocument: 'after' }
    );
    if (updated) {
      newlyScored += 1;
    }
  }

  if (newlyScored > 0 && wsHub) {
    const leaderboard = await buildLeaderboard(matchId, matchNumber);
    wsHub.broadcast(matchId, {
      type: 'leaderboard',
      matchId,
      innings,
      over,
      actualRuns,
      leaderboard,
    });
  }

  return { scoredCount: newlyScored, actualRuns };
}

async function buildLeaderboard(matchId, matchNumber = null) {
  const filter = { matchId };
  if (matchNumber !== null) {
    filter.matchNumber = matchNumber;
  }

  const rows = await Prediction.aggregate([
    { $match: filter },
    {
      $group: {
        _id: '$userId',
        name: { $last: '$userName' },
        points: { $sum: '$points' },
        predictions: { $sum: 1 },
        scoredCount: { $sum: { $cond: ['$scored', 1, 0] } },
        exactHits: { $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] } },
        closeHits: { $sum: { $cond: [{ $eq: ['$points', 3] }, 1, 0] } },
      },
    },
    { $sort: { points: -1, exactHits: -1, closeHits: -1, name: 1 } },
    { $limit: 50 },
  ]);

  return rows.map((row, idx) => ({
    rank: idx + 1,
    userId: String(row._id),
    name: row.name,
    points: row.points,
    predictions: row.predictions,
    scoredCount: row.scoredCount,
    exactHits: row.exactHits,
    closeHits: row.closeHits,
  }));
}

function createPredictionsRouter(wsHub) {
  const router = express.Router();

  // POST /api/matches/:id/predictions { innings, over, bucket }
  router.post('/:id/predictions', requireAuth, async (req, res) => {
    try {
      const matchId = req.params.id;
      const innings = Number(req.body?.innings);
      const over = Number(req.body?.over);
      const bucket = String(req.body?.bucket || '').trim();

      if (![1, 2].includes(innings)) {
        return res.status(400).json({ error: 'innings must be 1 or 2.' });
      }
      if (!Number.isInteger(over) || over < 0 || over >= 20) {
        return res.status(400).json({ error: 'over must be an integer between 0 and 19 (0-indexed).' });
      }
      if (!isValidBucket(bucket)) {
        return res.status(400).json({ error: 'bucket must be one of "0-5", "6-10", or "11+".' });
      }

      const match = await Match.findOne({ matchId }).lean();
      if (!match) {
        return res.status(404).json({ error: 'Match not found.' });
      }

      // Lock rule: cannot predict a past innings or any over where a ball has already been bowled
      if (innings < match.currentInnings) {
        return res.status(409).json({ error: 'Prediction locked: that innings is already finished.' });
      }

      const overStarted = await Ball.exists({
        matchId,
        matchNumber: match.matchNumber,
        innings,
        over,
      });

      if (overStarted) {
        return res.status(409).json({
          error: `Prediction locked: over ${over} (Over ${over + 1}) has already started.`,
        });
      }

      const prediction = await Prediction.create({
        matchId,
        matchNumber: match.matchNumber,
        userId: req.user._id,
        userName: req.user.name,
        innings,
        over,
        bucket,
      });

      const leaderboard = await buildLeaderboard(matchId, match.matchNumber);
      wsHub.broadcast(matchId, {
        type: 'leaderboard',
        matchId,
        leaderboard,
      });

      return res.status(201).json({
        prediction: {
          id: String(prediction._id),
          matchId: prediction.matchId,
          matchNumber: prediction.matchNumber,
          innings: prediction.innings,
          over: prediction.over,
          bucket: prediction.bucket,
          scored: prediction.scored,
          points: prediction.points,
        },
      });
    } catch (err) {
      if (err.code === 11000) {
        return res.status(409).json({
          error: 'You already submitted a prediction for this over.',
        });
      }
      console.error('[predictions/create]', err.message);
      return res.status(500).json({ error: 'Could not save prediction.' });
    }
  });

  // GET /api/matches/:id/predictions/me
  router.get('/:id/predictions/me', requireAuth, async (req, res) => {
    try {
      const matchId = req.params.id;
      const match = await Match.findOne({ matchId }).lean();
      if (!match) {
        return res.status(404).json({ error: 'Match not found.' });
      }
      const predictions = await Prediction.find({
        matchId,
        matchNumber: match.matchNumber,
        userId: req.user._id,
      })
        .sort({ innings: -1, over: -1 })
        .lean();

      return res.json({ predictions });
    } catch (err) {
      console.error('[predictions/me]', err.message);
      return res.status(500).json({ error: 'Could not load your predictions.' });
    }
  });

  // GET /api/matches/:id/leaderboard
  router.get('/:id/leaderboard', async (req, res) => {
    try {
      const matchId = req.params.id;
      const match = await Match.findOne({ matchId }).lean();
      if (!match) {
        return res.status(404).json({ error: 'Match not found.' });
      }
      const leaderboard = await buildLeaderboard(matchId, match.matchNumber);
      return res.json({
        matchId,
        matchNumber: match.matchNumber,
        leaderboard,
      });
    } catch (err) {
      console.error('[leaderboard]', err.message);
      return res.status(500).json({ error: 'Could not load leaderboard.' });
    }
  });

  return router;
}

module.exports = { createPredictionsRouter, scoreCompletedOver, buildLeaderboard };
