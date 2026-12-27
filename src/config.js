require('dotenv').config();

const config = {
  port: Number(process.env.PORT) || 3000,
  mongoUri: process.env.MONGODB_URI || '',
  jwtSecret: process.env.JWT_SECRET || 'dev-insecure-secret-change-in-env',
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase().trim(),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'llama-3.1-8b-instant',
  ballIntervalMs: Math.max(1000, Number(process.env.BALL_INTERVAL_MS) || 2500),
  demoMatchId: 'demo',
};

module.exports = config;
