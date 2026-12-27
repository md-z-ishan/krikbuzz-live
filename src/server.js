const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const config = require('./config');
const { User } = require('./models');
const { createWsHub } = require('./ws/hub');
const { createSimulator, buildTemplateCommentary } = require('./sim/simulator');
const authRouter = require('./routes/auth');
const { createMatchesRouter } = require('./routes/matches');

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
    onBallSaved: async (ball) => {
      const commentary = buildTemplateCommentary(ball);
      ball.commentary = commentary;
      ball.commentarySource = 'template';
      await ball.save();
      wsHub.broadcast(ball.matchId, {
        type: 'commentary',
        matchId: ball.matchId,
        seq: ball.seq,
        commentary,
        source: 'template',
      });
    },
  });

  app.use('/api/auth', authRouter);
  app.use('/api/matches', createMatchesRouter(simulator));

  // Static mobile-first client (no build step)
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API route not found.' });
    }
    return res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  });

  server.listen(config.port, '0.0.0.0', () => {
    console.log(`[server] Krikbuzz Live listening on port ${config.port}`);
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
