const mongoose = require('mongoose');
const config = require('./config');

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['fan', 'admin'], default: 'fan' },
  },
  { timestamps: true }
);

const matchSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true },
    venue: { type: String, default: 'Wankhede Stadium, Mumbai' },
    format: { type: String, default: 'T20' },
    teamA: { type: String, required: true },
    teamB: { type: String, required: true },
    teamAShort: { type: String, required: true },
    teamBShort: { type: String, required: true },
    status: { type: String, enum: ['live', 'completed'], default: 'live' },
    matchNumber: { type: Number, default: 1 },
    currentInnings: { type: Number, default: 1 },
    target: { type: Number, default: null },
    totalOvers: { type: Number, default: 20 },
    lastSeq: { type: Number, default: 0 },
    inningsSummary: {
      1: {
        highlights: [String],
        headline: String,
        source: String,
      },
      2: {
        highlights: [String],
        headline: String,
        source: String,
      },
    },
  },
  { timestamps: true }
);

// Atomic sequence counter so ball seq strictly increases forever across restarts & loops
const counterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 },
});

const ballSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    matchNumber: { type: Number, required: true, index: true },
    seq: { type: Number, required: true },
    innings: { type: Number, required: true },
    over: { type: Number, required: true }, // 0-indexed over number (0..19)
    ballInOver: { type: Number, required: true }, // 1..6 for legal balls; stays current legal count for extras
    legal: { type: Boolean, required: true },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    batter: { type: String, required: true },
    nonStriker: { type: String, required: true },
    bowler: { type: String, required: true },
    runsBat: { type: Number, default: 0 },
    runsExtra: { type: Number, default: 0 },
    extraType: { type: String, enum: ['none', 'wide', 'noball'], default: 'none' },
    totalRuns: { type: Number, default: 0 },
    wicket: { type: Boolean, default: false },
    wicketType: { type: String, default: null },
    dismissedBatter: { type: String, default: null },
    freeHit: { type: Boolean, default: false },
    eventLabel: { type: String, default: '0' }, // "0", "1", "4", "6", "W", "Wd", "Nb"
    commentary: { type: String, default: '' },
    commentarySource: { type: String, default: 'pending' }, // 'ai' | 'template' | 'pending'
    timestamp: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, matchNumber: 1, innings: 1, over: 1 });
// TTL index caps Atlas M0 storage (~20-30MB) while Counter.seq strictly increases forever
ballSchema.index({ timestamp: 1 }, { expireAfterSeconds: config.ballTtlSeconds });

const predictionSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    matchNumber: { type: Number, required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    userName: { type: String, required: true },
    innings: { type: Number, required: true },
    over: { type: Number, required: true }, // 0-indexed over being predicted
    bucket: { type: String, enum: ['0-5', '6-10', '11+'], required: true },
    actualRuns: { type: Number, default: null },
    actualBucket: { type: String, default: null },
    points: { type: Number, default: 0 },
    scored: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// Prevent duplicate predictions for the same fan, match loop, innings, and over
predictionSchema.index(
  { matchId: 1, matchNumber: 1, userId: 1, innings: 1, over: 1 },
  { unique: true }
);
predictionSchema.index({ createdAt: 1 }, { expireAfterSeconds: config.predictionTtlSeconds });

const chatMessageSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    userName: { type: String, required: true },
    userRole: { type: String, enum: ['fan', 'admin'], default: 'fan' },
    text: { type: String, required: true, maxlength: 300 },
    timestamp: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

chatMessageSchema.index({ matchId: 1, timestamp: -1 });
chatMessageSchema.index({ timestamp: 1 }, { expireAfterSeconds: config.chatTtlSeconds });

// Distributed single-writer lease so multiple instances never emit duplicate balls
const leaseSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  ownerId: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: true },
  updatedAt: { type: Date, default: Date.now },
});

// Genuine Web Push (VAPID) subscriptions for background wicket notifications
const pushSubscriptionSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    endpoint: { type: String, required: true, unique: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
    lastNotifiedSeq: { type: Number, default: 0 },
  },
  { timestamps: true }
);

const User = mongoose.model('User', userSchema);
const Match = mongoose.model('Match', matchSchema);
const Counter = mongoose.model('Counter', counterSchema);
const Ball = mongoose.model('Ball', ballSchema);
const Prediction = mongoose.model('Prediction', predictionSchema);
const ChatMessage = mongoose.model('ChatMessage', chatMessageSchema);
const Lease = mongoose.model('Lease', leaseSchema);
const PushSubscription = mongoose.model('PushSubscription', pushSubscriptionSchema);

async function nextSeq(matchId) {
  const doc = await Counter.findByIdAndUpdate(
    `ball_seq:${matchId}`,
    { $inc: { seq: 1 } },
    { returnDocument: 'after', upsert: true }
  );
  return doc.seq;
}

module.exports = {
  User,
  Match,
  Counter,
  Ball,
  Prediction,
  ChatMessage,
  Lease,
  PushSubscription,
  nextSeq,
};
