const express = require('express');
const { Match } = require('../models');
const { answerMatchQuestion } = require('../lib/ask');

const router = express.Router();

// POST /api/matches/:id/ask { question } -> { answer, intent, source }
router.post('/:id/ask', async (req, res) => {
  try {
    const matchId = req.params.id;
    const question = String(req.body?.question || '').trim();
    if (!question) {
      return res.status(400).json({ error: 'question is required.' });
    }
    const result = await answerMatchQuestion(matchId, question);
    return res.json(result);
  } catch (err) {
    console.error('[ask]', err.message);
    return res.status(500).json({ error: 'Failed to answer match question.' });
  }
});

// GET /api/matches/:id/summary — AI innings summaries (3 grounded highlights)
router.get('/:id/summary', async (req, res) => {
  try {
    const match = await Match.findOne({ matchId: req.params.id }).select('inningsSummary matchNumber').lean();
    if (!match) {
      return res.status(404).json({ error: 'Match not found.' });
    }
    return res.json({
      matchId: req.params.id,
      matchNumber: match.matchNumber,
      summaries: match.inningsSummary || {},
    });
  } catch (err) {
    console.error('[summary]', err.message);
    return res.status(500).json({ error: 'Failed to fetch innings summary.' });
  }
});

module.exports = router;
