require('dotenv').config();

const isProd = process.env.NODE_ENV === 'production';

const config = {
  isProd,
  port: Number(process.env.PORT) || 3000,
  mongoUri: process.env.MONGODB_URI || '',
  redisUrl: process.env.REDIS_URL || '',
  instanceId: process.env.INSTANCE_ID || '',
  jwtSecret: process.env.JWT_SECRET || (isProd ? '' : 'dev-insecure-secret-change-in-env'),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase().trim(),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
  groqFallbackModel: process.env.GROQ_FALLBACK_MODEL || 'openai/gpt-oss-20b',
  aiDailyBudgetPerModel: Math.max(1, Number(process.env.AI_DAILY_BUDGET_PER_MODEL) || 90),
  aiReservedInteractive: Math.max(0, Number(process.env.AI_RESERVED_INTERACTIVE) || 50),
  aiCommentaryMinIntervalMs: Math.max(0, Number(process.env.AI_COMMENTARY_MIN_INTERVAL_MS) || 30000),
  aiCooldownMs: Math.max(5000, Number(process.env.AI_COOLDOWN_MS) || 5 * 60 * 1000),
  ballIntervalMs: Math.max(1000, Number(process.env.BALL_INTERVAL_MS) || 2500),
  ballTtlSeconds: Math.max(3600, Number(process.env.BALL_TTL_SECONDS) || 86400), // 24h keeps >100 T20 loops under Atlas M0 512MB
  chatTtlSeconds: Math.max(3600, Number(process.env.CHAT_TTL_SECONDS) || 259200), // 3 days
  predictionTtlSeconds: Math.max(3600, Number(process.env.PREDICTION_TTL_SECONDS) || 604800), // 7 days
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY || '',
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || '',
  vapidSubject: process.env.VAPID_SUBJECT || 'mailto:admin@krikbuzz.live',
  demoMatchId: 'demo',
};

module.exports = config;
