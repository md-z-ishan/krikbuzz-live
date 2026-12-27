const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const config = require('./config');
const { User, Match, Ball } = require('./models');
const { createRedisBus } = require('./lib/redis');
const { createLeaseManager } = require('./sim/lease');
const { createWsHub } = require('./ws/hub');
const { createSimulator } = require('./sim/simulator');
const { generateBallCommentary, generateInningsSummary, getAiStatus } = require('./lib/ai');
const { computeScorecard } = require('./lib/scorecard');
const authRouter = require('./routes/auth');
const { createMatchesRouter } = require('./routes/matches');
const { createPredictionsRouter, scoreCompletedOver } = require('./routes/predictions');
const { createChatRouter } = require('./routes/chat');
const askRouter = require('./routes/ask');
const { createPushRouter, sendWicketPushNotifications, isWebPushEnabled } = require('./routes/push');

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
    return;
  }

  let changed = false;
  if (existing.role !== 'admin') {
    existing.role = 'admin';
    changed = true;
  }
  // Sync password hash when ADMIN_PASSWORD env var is rotated
  const passwordMatches = await bcrypt.compare(config.adminPassword, existing.passwordHash);
  if (!passwordMatches) {
    existing.passwordHash = await bcrypt.hash(config.adminPassword, 10);
    changed = true;
    console.log(`[auth] Updated admin password hash for: ${config.adminEmail}`);
  }
  if (changed) {
    await existing.save();
  }
}

function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'microphone=(self), geolocation=(), camera=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self';"
  );
  next();
}

async function start() {
  if (!config.mongoUri) {
    console.error('[startup] Missing MONGODB_URI in environment. Copy .env.example to .env.');
    process.exit(1);
  }
  if (config.isProd && (!config.jwtSecret || config.jwtSecret.length < 24)) {
    console.error('[startup] Production requires a strong JWT_SECRET (min 24 chars).');
    process.exit(1);
  }

  await mongoose.connect(config.mongoUri);
  console.log('[db] Connected to MongoDB');

  await seedAdmin();

  const redisBus = await createRedisBus({
    redisUrl: config.redisUrl,
    instanceId: config.instanceId,
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(
    cors({
      origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
      credentials: false,
    })
  );
  app.use(express.json({ limit: '256kb' }));

  // Exact required health contract
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  const server = http.createServer(app);
  const wsHub = createWsHub(server, { redisBus });

  // Use MongoDB single-writer lease whenever Redis multi-instance mode is enabled
  const leaseManager = redisBus.enabled
    ? createLeaseManager({
        leaseKey: `sim_lease:${config.demoMatchId}`,
        ownerId: redisBus.instanceId,
        ttlMs: Math.max(6000, config.ballIntervalMs * 3),
      })
    : null;

  // Non-sensitive runtime diagnostics (never exposes secrets or URIs)
  app.get('/api/status', (_req, res) => {
    res.json({
      status: 'ok',
      instanceId: redisBus.instanceId,
      simulatorOwner: leaseManager ? leaseManager.isOwner() : true,
      redis: redisBus.getStatus(),
      ws: wsHub.getStats(),
      ai: getAiStatus(),
      webPushEnabled: isWebPushEnabled(),
    });
  });

  const simulator = createSimulator({
    wsHub,
    leaseManager,
    // M6a: Generate one line of AI commentary AFTER the ball has already been broadcast
    onBallSaved: async (ball) => {
      if (ball.wicket) {
        sendWicketPushNotifications(ball).catch((err) => {
          console.warn('[push] wicket notification error:', err.message);
        });
      }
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
    // M4: Score predictions idempotently when an over ends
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
  app.use('/api/push', createPushRouter());
  app.use('/api/matches', createMatchesRouter(simulator));
  app.use('/api/matches', createPredictionsRouter(wsHub));
  app.use('/api/matches', createChatRouter(wsHub, { redisBus }));
  app.use('/api/matches', askRouter);

  // Static mobile-first client (no build step)
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API route not found.' });
    }
    return res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  });

  // Sanitized error handler (never leaks stack traces or internal details)
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON request body.' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload too large.' });
    }
    console.error('[http] unhandled error:', err?.message || err);
    return res.status(500).json({ error: 'Internal server error.' });
  });

  server.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[server] Krikbuzz Live (${redisBus.instanceId}) listening on port ${config.port} | mode=${redisBus.getStatus().mode} | groq=${config.groqModel}`
    );
  });

  simulator.start().catch((err) => {
    console.error('[sim] failed to start:', err.message);
  });

  const shutdown = async () => {
    simulator.stop();
    if (leaseManager) await leaseManager.release();
    wsHub.close();
    server.close();
    await redisBus.close();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('[startup] Fatal error:', err.message);
  process.exit(1);
});
