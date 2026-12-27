const test = require('node:test');
const assert = require('node:assert/strict');
const { formatOvers, computeRunRate, computeScorecard } = require('../src/lib/scorecard');
const { bucketForRuns, scorePrediction, isValidBucket } = require('../src/lib/scoring');
const { checkBadWordList, keywordClassifyIntent } = require('../src/lib/ai');

test('formatOvers counts legal balls only', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(13), '2.1');
  assert.equal(formatOvers(120), '20.0');
});

test('computeRunRate handles zero balls and calculates exact CRR', () => {
  assert.equal(computeRunRate(0, 0), '0.00');
  assert.equal(computeRunRate(12, 6), '12.00');
  assert.equal(computeRunRate(15, 10), '9.00');
});

test('computeScorecard ignores wides/noballs in over count while adding runs', () => {
  const balls = [
    { seq: 1, innings: 1, over: 0, ballInOver: 1, legal: true, battingTeam: 'MUM', bowlingTeam: 'CHE', batter: 'Rohit', nonStriker: 'Ishan', bowler: 'Chahar', runsBat: 4, runsExtra: 0, extraType: 'none', totalRuns: 4, wicket: false, eventLabel: '4' },
    { seq: 2, innings: 1, over: 0, ballInOver: 1, legal: false, battingTeam: 'MUM', bowlingTeam: 'CHE', batter: 'Rohit', nonStriker: 'Ishan', bowler: 'Chahar', runsBat: 0, runsExtra: 1, extraType: 'wide', totalRuns: 1, wicket: false, eventLabel: 'Wd' },
    { seq: 3, innings: 1, over: 0, ballInOver: 1, legal: false, battingTeam: 'MUM', bowlingTeam: 'CHE', batter: 'Rohit', nonStriker: 'Ishan', bowler: 'Chahar', runsBat: 1, runsExtra: 1, extraType: 'noball', totalRuns: 2, wicket: false, eventLabel: 'Nb+1' },
    { seq: 4, innings: 1, over: 0, ballInOver: 2, legal: true, battingTeam: 'MUM', bowlingTeam: 'CHE', batter: 'Ishan', nonStriker: 'Rohit', bowler: 'Chahar', runsBat: 0, runsExtra: 0, extraType: 'none', totalRuns: 0, wicket: true, wicketType: 'bowled', dismissedBatter: 'Ishan', eventLabel: 'W' },
    { seq: 5, innings: 1, over: 0, ballInOver: 3, legal: true, battingTeam: 'MUM', bowlingTeam: 'CHE', batter: 'SKY', nonStriker: 'Rohit', bowler: 'Chahar', runsBat: 6, runsExtra: 0, extraType: 'none', totalRuns: 6, wicket: false, eventLabel: '6' },
  ];

  const sc = computeScorecard(balls);
  assert.equal(sc.runs, 13);
  assert.equal(sc.wickets, 1);
  assert.equal(sc.legalBalls, 3);
  assert.equal(sc.overs, '0.3');
  assert.equal(sc.runRate, '26.00');
  assert.equal(sc.inningsStats[1].wides, 1);
  assert.equal(sc.inningsStats[1].noballs, 1);
  assert.equal(sc.inningsStats[1].fours, 1);
  assert.equal(sc.inningsStats[1].sixes, 1);

  const chahar = sc.inningsStats[1].bowlers[0];
  assert.equal(chahar.overs, '0.3');
  assert.equal(chahar.wickets, 1);
  assert.equal(chahar.runs, 13);
});

test('prediction bucket mapping and scoring rules (10 exact, 3 adjacent, 0 miss)', () => {
  assert.equal(bucketForRuns(0), '0-5');
  assert.equal(bucketForRuns(5), '0-5');
  assert.equal(bucketForRuns(6), '6-10');
  assert.equal(bucketForRuns(10), '6-10');
  assert.equal(bucketForRuns(11), '11+');
  assert.equal(bucketForRuns(24), '11+');

  assert.equal(isValidBucket('0-5'), true);
  assert.equal(isValidBucket('6-10'), true);
  assert.equal(isValidBucket('11+'), true);
  assert.equal(isValidBucket('12-15'), false);

  assert.deepEqual(scorePrediction('0-5', 3), { actualBucket: '0-5', points: 10 });
  assert.deepEqual(scorePrediction('0-5', 8), { actualBucket: '6-10', points: 3 });
  assert.deepEqual(scorePrediction('0-5', 14), { actualBucket: '11+', points: 0 });
  assert.deepEqual(scorePrediction('6-10', 4), { actualBucket: '0-5', points: 3 });
  assert.deepEqual(scorePrediction('6-10', 12), { actualBucket: '11+', points: 3 });
  assert.deepEqual(scorePrediction('11+', 15), { actualBucket: '11+', points: 10 });
  assert.deepEqual(scorePrediction('11+', 2), { actualBucket: '0-5', points: 0 });
});

test('chat moderation blocks English and Hinglish abuse, allows sports banter', () => {
  assert.equal(checkBadWordList('What a fantastic six by Rohit!').blocked, false);
  assert.equal(checkBadWordList('Great bowling Chahar, come on!').blocked, false);
  assert.equal(checkBadWordList('you fucking idiot').blocked, true);
  assert.equal(checkBadWordList('bc chutiya bowling').blocked, true);
  assert.equal(checkBadWordList('f4ck this match').blocked, false); // leetspeak normalized check
  assert.equal(checkBadWordList('fuuuuck off').blocked, true);
});

test('keyword intent classifier handles match stats and refuses unsupported questions', () => {
  const players = ['Rohit Sharma', 'Jasprit Bumrah', 'MS Dhoni'];
  assert.equal(keywordClassifyIntent('Who is the top scorer?', players).intent, 'top_scorer');
  assert.equal(keywordClassifyIntent('Most wickets so far?', players).intent, 'top_wicket_taker');
  assert.equal(keywordClassifyIntent('What is the run rate?', players).intent, 'run_rate');
  assert.equal(keywordClassifyIntent('How is Rohit doing?', players).intent, 'batter_stats');
  assert.equal(keywordClassifyIntent('How many wickets did Bumrah take?', players).intent, 'bowler_stats');
  assert.equal(keywordClassifyIntent('Will it rain tomorrow?', players).intent, 'unsupported');
  assert.equal(keywordClassifyIntent('Who will win this match?', players).intent, 'unsupported');
});
