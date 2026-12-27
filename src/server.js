const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const config = require('./config');
const { User, Match, Ball } = require('./models');
const { createWsHub } = require('./ws/hub');
const { createSimulator } = require('./sim/simulator');
const { generateBallCommentary, generateInningsSummary } = require('./lib/ai');
const { computeScorecard } = require('./lib/scorecard');
const authRouter = require('./routes/auth');
const { createMatchesRouter } = require('./routes/matches');
const { createPredictionsRouter, scoreCompletedOver } = require('./routes/predictions');
const { createChatRouter } = require('./routes/chat');
const askRouter = require('./routes/ask');

async function seedAdmin() {
  if (!config.adminEmail || !config.adminPassword) {
    console.warn('[auth] ADMIN_EMAIL or ADMIN_PASSWORD missing — skipping admin seed.');
    return;
  }
  const existing = await User.findOne({ email: config.adminEmail });
  if (!existing) {
    const passwordHash = await bcrypt.hash(config.adminPassword, 10);
    await User.create({
      name: 'Krikbuzz Admin',
      email: config.adminEmail,
      passwordHash,
      role: 'admin',
    });
    console.log(`[auth] Seeded admin user: ${config.adminEmail}`);
  } else if (existing.role !== 'admin') {
    existing.role = 'admin';
    await existing.save();
    console.log(`[auth] Promoted existing user to admin: ${config.adminEmail}`);
  }
}

async function start() {
  if (!config.mongoUri) {
    console.error('[startup] Missing MONGODB_URI in environment. Copy .env.example to .env.');
    process.exit(1);
  }

  await mongoose.connect(config.mongoUri);
  console.log('[db] Connected to MongoDB');

  await seedAdmin();

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  // Exact required health contract
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  const server = http.createServer(app);
  const wsHub = createWsHub(server);

  const simulator = createSimulator({
    wsHub,
    // M6a: Generate one line of AI commentary AFTER the ball has already been broadcast
    onBallSaved: async (ball) => {
      const activeListeners = wsHub.getConnectionCount(ball.matchId);
      const { commentary, source } = await generateBallCommentary(ball, { activeListeners });
      await Ball.updateOne(
        { _id: ball._id },
        { $set: { commentary, commentarySource: source } }
      );
      wsHub.broadcast(ball.matchId, {
        type: 'commentary',
        matchId: ball.matchId,
        seq: ball.seq,
        commentary,
        source,
      });
    },
    // M4: Score predictions automatically when an over ends
    onOverComplete: async (matchId, matchNumber, innings, over) => {
      await scoreCompletedOver(matchId, matchNumber, innings, over, wsHub);
    },
    // G2: AI innings summary with 3 grounded highlights when an innings ends
    onInningsComplete: async (matchId, matchNumber, innings) => {
      const balls = await Ball.find({ matchId, matchNumber }).sort({ seq: 1 }).lean();
      const sc = computeScorecard(balls);
      const innStats = sc.inningsStats[innings];
      if (!innStats) return;

      const summary = await generateInningsSummary(innStats, innings);
      await Match.updateOne(
        { matchId, matchNumber },
        { $set: { [`inningsSummary.${innings}`]: summary } }
      );
      wsHub.broadcast(matchId, {
        type: 'innings_summary',
        matchId,
        matchNumber,
        innings,
        summary,
      });
    },
  });

  app.use('/api/auth', authRouter);
  app.use('/api/matches', createMatchesRouter(simulator));
  app.use('/api/matches', createPredictionsRouter(wsHub));
  app.use('/api/matches', createChatRouter(wsHub));
  app.use('/api/matches', askRouter);

  // Static mobile-first client (no build step)
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API route not found.' });
    }
    return res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  });

  server.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[server] Krikbuzz Live listening on port ${config.port} (Groq model: ${config.groqModel}, key: ${config.groqApiKey ? 'configured' : 'missing -> template/keyword fallback'})`
    );
  });

  simulator.start().catch((err) => {
    console.error('[sim] failed to start:', err.message);
  });

  const shutdown = async () => {
    simulator.stop();
    wsHub.close();
    server.close();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('[startup] Fatal error:', err);
  process.exit(1);
});
