const config = require('../config');
const { buildTemplateCommentary } = require('../sim/simulator');

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

// Fast deterministic English + Hindi/Hinglish abuse list (checked before LLM)
const BAD_WORDS = [
  'fuck', 'fucker', 'fucking', 'shit', 'bitch', 'asshole', 'bastard', 'dick',
  'pussy', 'cunt', 'slut', 'whore', 'moron', 'idiot', 'stupid', 'retard',
  'nigger', 'faggot', 'kill yourself', 'kys', 'die', 'rape', 'terrorist',
  // Hindi / Hinglish profanity (transliterated)
  'madarchod', 'mc', 'behenchod', 'bhenchod', 'bc', 'chutiya', 'chutiye',
  'bhosdike', 'bsdk', 'bhosdi', 'gaandu', 'gandu', 'harami', 'kamina',
  'kamine', 'randi', 'lund', 'lauda', 'loda', 'chodu', 'jhatu', 'suar',
  'kutta', 'kutti', 'saala', 'sala', 'ullu ka pattha', 'tatti', 'nikal lawde',
  'lawde', 'lavde', 'bkl', 'mkc', 'bkmc',
];

function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's')
    .replace(/(.)\1{2,}/g, '$1$1') // collapse stretched chars like fuuuuck -> fuuck
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function checkBadWordList(text) {
  const normalized = normalizeText(text);
  const padded = ` ${normalized} `;
  for (const word of BAD_WORDS) {
    if (padded.includes(` ${word} `)) {
      return { blocked: true, reason: 'Inappropriate language detected by safety filter.', source: 'wordlist' };
    }
  }
  return { blocked: false };
}

async function callGroq(messages, { temperature = 0.2, maxTokens = 120, jsonMode = false, timeoutMs = 4500 } = {}) {
  if (!config.groqApiKey) {
    throw new Error('GROQ_API_KEY not configured');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const body = {
      model: config.groqModel,
      messages,
      temperature,
      max_tokens: maxTokens,
    };
    if (jsonMode) {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch(GROQ_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.groqApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Groq HTTP ${res.status}: ${errText.slice(0, 120)}`);
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new Error('Empty response from Groq');
    }
    return content;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Generates ONE crisp line of commentary from THAT ball's data only.
 * Never throws; falls back to deterministic template if offline, errored, or no WS clients connected.
 */
async function generateBallCommentary(ball, { activeListeners = 0 } = {}) {
  const fallback = buildTemplateCommentary(ball);

  if (activeListeners <= 0 || !config.groqApiKey) {
    return { commentary: fallback, source: 'template' };
  }

  const facts = {
    over: `${ball.over}.${ball.ballInOver}`,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    batter: ball.batter,
    bowler: ball.bowler,
    runsBat: ball.runsBat,
    runsExtra: ball.runsExtra,
    extraType: ball.extraType,
    totalRuns: ball.totalRuns,
    wicket: ball.wicket,
    wicketType: ball.wicketType || null,
    dismissedBatter: ball.dismissedBatter || null,
  };

  try {
    const text = await callGroq(
      [
        {
          role: 'system',
          content:
            'You are a crisp T20 cricket commentator. Write EXACTLY one short, exciting English sentence (max 22 words) describing ONLY the provided delivery JSON. Never invent previous balls, match totals, player records, stadium weather, or future predictions. Return plain text without quotes.',
        },
        {
          role: 'user',
          content: `Delivery facts: ${JSON.stringify(facts)}`,
        },
      ],
      { temperature: 0.4, maxTokens: 60, timeoutMs: 3500 }
    );
    const cleaned = text.replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned.length > 220) {
      return { commentary: fallback, source: 'template' };
    }
    return { commentary: cleaned, source: 'ai' };
  } catch (_err) {
    return { commentary: fallback, source: 'template' };
  }
}

/**
 * Hybrid chat moderation:
 * 1) Fast English + Hindi/Hinglish word list
 * 2) Groq safety classifier (if configured)
 */
async function moderateChatMessage(text) {
  const listHit = checkBadWordList(text);
  if (listHit.blocked) return listHit;

  if (!config.groqApiKey) {
    return { blocked: false, source: 'wordlist' };
  }

  try {
    const raw = await callGroq(
      [
        {
          role: 'system',
          content:
            'You are a strict live cricket fan-chat moderator. Detect abusive language, slurs, harassment, threats, hate speech, sexual content, or profanity in English, Hindi, or Hinglish (including obfuscated spelling). Normal sports banter like "good shot", "out", "what a six", "weak bowling", "go team" is ALLOWED. Reply ONLY with valid JSON: {"blocked": true|false, "reason": "short reason"}.',
        },
        {
          role: 'user',
          content: `Message: ${String(text).slice(0, 300)}`,
        },
      ],
      { temperature: 0, maxTokens: 60, jsonMode: true, timeoutMs: 3000 }
    );
    const parsed = JSON.parse(raw);
    if (parsed && parsed.blocked === true) {
      return {
        blocked: true,
        reason: parsed.reason || 'Message flagged as abusive by AI moderation.',
        source: 'ai',
      };
    }
    return { blocked: false, source: 'ai' };
  } catch (_err) {
    // Graceful degradation: word list already passed
    return { blocked: false, source: 'wordlist-fallback' };
  }
}

const ALLOWED_INTENTS = [
  'score',
  'top_scorer',
  'top_wicket_taker',
  'run_rate',
  'last_over',
  'last_ball',
  'batter_stats',
  'bowler_stats',
  'boundaries',
  'extras',
  'innings_summary',
  'unsupported',
];

function keywordClassifyIntent(question, knownPlayers = []) {
  const q = String(question || '').toLowerCase().trim();

  // Explicitly refuse questions the match data cannot answer
  const unsupportedPatterns = [
    /\b(weather|rain|temperature|pitch|toss|umpire|crowd|stadium capacity|ticket|fantasy)\b/,
    /\b(who will win|predict|prediction|chance of winning|probability|next ball|next over)\b/,
    /\b(career|world cup|ipl history|age|wife|salary|born|net worth|captain of india)\b/,
  ];
  for (const rx of unsupportedPatterns) {
    if (rx.test(q)) {
      return { intent: 'unsupported', playerName: null, source: 'keyword' };
    }
  }

  // Check if question mentions a known player
  const matchedPlayer = knownPlayers.find((p) => {
    const parts = p.toLowerCase().split(' ');
    return q.includes(p.toLowerCase()) || parts.some((part) => part.length >= 4 && q.includes(part));
  });

  if (/\b(top scorer|highest scorer|most runs|leading scorer|orange cap|best batter|best batsman|top batter)\b/.test(q)) {
    return { intent: 'top_scorer', playerName: null, source: 'keyword' };
  }
  if (/\b(most wickets|top wicket|leading wicket|best bowler|purple cap|top bowler|highest wicket)\b/.test(q)) {
    return { intent: 'top_wicket_taker', playerName: null, source: 'keyword' };
  }
  if (/\b(run rate|crr|rrr|required rate|economy)\b/.test(q)) {
    return { intent: 'run_rate', playerName: null, source: 'keyword' };
  }
  if (/\b(last over|previous over|this over|recent over)\b/.test(q)) {
    return { intent: 'last_over', playerName: null, source: 'keyword' };
  }
  if (/\b(last ball|latest ball|previous ball|what just happened|current ball)\b/.test(q)) {
    return { intent: 'last_ball', playerName: null, source: 'keyword' };
  }
  if (/\b(six|sixes|four|fours|boundary|boundaries)\b/.test(q)) {
    return { intent: 'boundaries', playerName: null, source: 'keyword' };
  }
  if (/\b(wide|wides|no ball|noball|extras)\b/.test(q)) {
    return { intent: 'extras', playerName: null, source: 'keyword' };
  }
  if (/\b(summary|highlight|highlights|innings summary|recap)\b/.test(q)) {
    return { intent: 'innings_summary', playerName: null, source: 'keyword' };
  }

  if (matchedPlayer) {
    if (/\b(bowl|bowling|wicket|wickets|economy|overs|figure|figures)\b/.test(q)) {
      return { intent: 'bowler_stats', playerName: matchedPlayer, source: 'keyword' };
    }
    return { intent: 'batter_stats', playerName: matchedPlayer, source: 'keyword' };
  }

  if (/\b(score|runs|wickets|overs|target|how many|status|equation|need|leading)\b/.test(q)) {
    return { intent: 'score', playerName: null, source: 'keyword' };
  }

  return { intent: 'unsupported', playerName: null, source: 'keyword' };
}

/**
 * LLM ONLY classifies the intent of the user's question into JSON.
 * Numbers and answers are NEVER generated by the LLM.
 */
async function classifyAskIntent(question, knownPlayers = []) {
  if (!config.groqApiKey) {
    return keywordClassifyIntent(question, knownPlayers);
  }

  try {
    const raw = await callGroq(
      [
        {
          role: 'system',
          content: `You are an intent router for a live cricket match Q&A engine. You MUST NOT answer the question or output any stats. Choose the single best intent from: ${ALLOWED_INTENTS.join(', ')}. Use "unsupported" for weather, toss, pitch, future predictions ("who will win"), career/historical trivia, or anything not answerable from the current match's ball-by-ball score. Reply ONLY with JSON: {"intent": "...", "playerName": null or exact player name string}.`,
        },
        {
          role: 'user',
          content: `Players in match: ${knownPlayers.join(', ')}\nQuestion: ${String(question).slice(0, 240)}`,
        },
      ],
      { temperature: 0, maxTokens: 70, jsonMode: true, timeoutMs: 3500 }
    );
    const parsed = JSON.parse(raw);
    const intent = ALLOWED_INTENTS.includes(parsed?.intent) ? parsed.intent : 'unsupported';
    const playerName = typeof parsed?.playerName === 'string' && parsed.playerName.trim()
      ? parsed.playerName.trim()
      : null;
    return { intent, playerName, source: 'ai-intent' };
  } catch (_err) {
    return keywordClassifyIntent(question, knownPlayers);
  }
}

/**
 * Generate a 3-highlight innings summary strictly grounded in computed innings stats.
 */
async function generateInningsSummary(inningsStats, inningsNumber) {
  const topBatter = [...inningsStats.batters].sort((a, b) => b.runs - a.runs)[0] || null;
  const topBowler = [...inningsStats.bowlers].sort(
    (a, b) => b.wickets - a.wickets || a.runs - b.runs
  )[0] || null;
  const biggestOver = [...inningsStats.oversBreakdown].sort((a, b) => b.runs - a.runs)[0] || null;

  const fallbackHighlights = [
    `${inningsStats.battingTeam || 'Batting team'} posted ${inningsStats.runs}/${inningsStats.wickets} in ${inningsStats.overs} overs (CRR ${inningsStats.runRate}).`,
    topBatter
      ? `Top scorer: ${topBatter.name} made ${topBatter.runs} off ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes).`
      : `Boundary count: ${inningsStats.fours} fours and ${inningsStats.sixes} sixes.`,
    topBowler
      ? `Pick of the bowlers: ${topBowler.name} finished with ${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs} overs.`
      : `Extras conceded: ${inningsStats.extras} (${inningsStats.wides} wides, ${inningsStats.noballs} no-balls).`,
  ];

  const fallback = {
    headline: `Innings ${inningsNumber} wrap: ${inningsStats.battingTeam || 'Team'} ${inningsStats.runs}/${inningsStats.wickets} (${inningsStats.overs} ov)`,
    highlights: fallbackHighlights,
    source: 'template',
  };

  if (!config.groqApiKey) {
    return fallback;
  }

  const verifiedFacts = {
    innings: inningsNumber,
    battingTeam: inningsStats.battingTeam,
    bowlingTeam: inningsStats.bowlingTeam,
    totalRuns: inningsStats.runs,
    wickets: inningsStats.wickets,
    overs: inningsStats.overs,
    runRate: inningsStats.runRate,
    fours: inningsStats.fours,
    sixes: inningsStats.sixes,
    extras: inningsStats.extras,
    topBatter: topBatter ? { name: topBatter.name, runs: topBatter.runs, balls: topBatter.balls } : null,
    topBowler: topBowler ? { name: topBowler.name, wickets: topBowler.wickets, runs: topBowler.runs, overs: topBowler.overs } : null,
    biggestOver: biggestOver ? { overNumber: biggestOver.over + 1, runs: biggestOver.runs } : null,
  };

  try {
    const raw = await callGroq(
      [
        {
          role: 'system',
          content:
            'Summarize a completed cricket innings using ONLY the JSON numbers provided. Never add, change, or invent any number or player name. Return ONLY JSON: {"headline": "short sentence", "highlights": ["point 1", "point 2", "point 3"]}.',
        },
        {
          role: 'user',
          content: JSON.stringify(verifiedFacts),
        },
      ],
      { temperature: 0.2, maxTokens: 180, jsonMode: true, timeoutMs: 4500 }
    );
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.headline === 'string' &&
      Array.isArray(parsed.highlights) &&
      parsed.highlights.length === 3
    ) {
      return {
        headline: parsed.headline.slice(0, 140),
        highlights: parsed.highlights.map((h) => String(h).slice(0, 180)),
        source: 'ai',
      };
    }
    return fallback;
  } catch (_err) {
    return fallback;
  }
}

module.exports = {
  normalizeText,
  checkBadWordList,
  generateBallCommentary,
  moderateChatMessage,
  classifyAskIntent,
  keywordClassifyIntent,
  generateInningsSummary,
};
