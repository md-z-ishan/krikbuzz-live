const express = require('express');
const { Match, Ball } = require('../models');
const { computeScorecard } = require('../lib/scorecard');
const { requireAuth, requireRole } = require('../middleware/auth');
const { serializeBall } = require('../ws/hub');

const MATCH_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

function createMatchesRouter(simulator) {
  const router = express.Router();

  router.param('id', (_req, res, next, id) => {
    if (!MATCH_ID_RE.test(id)) {
      return res.status(400).json({ error: 'Invalid match id.' });
    }
    return next();
  });

  // GET /api/matches
  router.get('/', async (_req, res) => {
    try {
      const matches = await Match.find({}).sort({ updatedAt: -1 }).lean();
      const enriched = await Promise.all(
        matches.map(async (m) => {
          const balls = await Ball.find({ matchId: m.matchId, matchNumber: m.matchNumber })
            .sort({ seq: 1 })
            .lean();
          const scorecard = computeScorecard(balls, {
            totalOvers: m.totalOvers,
            target: m.target,
          });
          return {
            id: m.matchId,
            matchId: m.matchId,
            title: m.title,
            venue: m.venue,
            format: m.format,
            teamA: m.teamA,
            teamB: m.teamB,
            teamAShort: m.teamAShort,
            teamBShort: m.teamBShort,
            status: m.status,
            matchNumber: m.matchNumber,
            currentInnings: scorecard.innings,
            target: scorecard.target,
            lastSeq: m.lastSeq,
            scorecard,
            inningsSummary: m.inningsSummary || {},
          };
        })
      );
      return res.json({ matches: enriched });
    } catch (err) {
      console.error('[matches/list]', err.message);
      return res.status(500).json({ error: 'Failed to load matches.' });
    }
  });

  // GET /api/matches/:id/balls?since=<seq>
  router.get('/:id/balls', async (req, res) => {
    try {
      const matchId = req.params.id;
      const sinceParam = req.query.since;
      const since =
        sinceParam !== undefined && sinceParam !== '' && !Number.isNaN(Number(sinceParam))
          ? Math.max(0, Math.floor(Number(sinceParam)))
          : 0;

      const balls = await Ball.find({ matchId, seq: { $gt: since } })
        .sort({ seq: 1 })
        .limit(500)
        .lean();

      return res.json({
        matchId,
        since,
        balls: balls.map(serializeBall),
      });
    } catch (err) {
      console.error('[matches/balls]', err.message);
      return res.status(500).json({ error: 'Failed to load balls.' });
    }
  });

  // GET /api/matches/:id/scorecard
  router.get('/:id/scorecard', async (req, res) => {
    try {
      const matchId = req.params.id;
      const match = await Match.findOne({ matchId }).lean();
      if (!match) {
        return res.status(404).json({ error: 'Match not found.' });
      }
      const balls = await Ball.find({ matchId, matchNumber: match.matchNumber })
        .sort({ seq: 1 })
        .lean();
      const scorecard = computeScorecard(balls, {
        totalOvers: match.totalOvers,
        target: match.target,
      });
      const innBalls = balls.filter((b) => b.innings === scorecard.innings);
      const maxStartedOver = innBalls.reduce((mx, b) => Math.max(mx, b.over), -1);
      const nextPredictableOver = Math.min(match.totalOvers - 1, maxStartedOver + 1);
      return res.json({
        match: {
          id: match.matchId,
          matchId: match.matchId,
          title: match.title,
          venue: match.venue,
          teamA: match.teamA,
          teamB: match.teamB,
          teamAShort: match.teamAShort,
          teamBShort: match.teamBShort,
          matchNumber: match.matchNumber,
          status: match.status,
          lastSeq: match.lastSeq,
          nextPredictableOver,
          inningsSummary: match.inningsSummary || {},
        },
        scorecard,
      });
    } catch (err) {
      console.error('[matches/scorecard]', err.message);
      return res.status(500).json({ error: 'Failed to load scorecard.' });
    }
  });

  // POST /api/matches/:id/simulate — admin only
  router.post('/:id/simulate', requireAuth, requireRole('admin'), async (req, res) => {
    try {
      const matchId = req.params.id;
      if (matchId !== 'demo') {
        return res.status(404).json({ error: 'Only demo match supports simulation.' });
      }
      const count = Math.min(6, Math.max(1, Number(req.body?.count) || 1));
      const created = [];
      for (let i = 0; i < count; i += 1) {
        const ball = await simulator.step();
        if (ball) created.push(serializeBall(ball));
      }
      return res.json({ ok: true, count: created.length, balls: created });
    } catch (err) {
      console.error('[matches/simulate]', err.message);
      return res.status(500).json({ error: 'Failed to simulate delivery.' });
    }
  });

  return router;
}

module.exports = { createMatchesRouter };
