const { Match, Ball, nextSeq } = require('../models');
const { computeScorecard } = require('../lib/scorecard');
const config = require('../config');

const TEAMS = {
  A: {
    name: 'Mumbai Mavericks',
    short: 'MUM',
    batters: [
      'Rohit Sharma',
      'Ishan Kishan',
      'Suryakumar Yadav',
      'Tilak Varma',
      'Hardik Pandya',
      'Tim David',
      'Nehal Wadhera',
      'Piyush Chawla',
      'Jasprit Bumrah',
      'Trent Boult',
      'Akash Madhwal',
    ],
    bowlers: [
      'Jasprit Bumrah',
      'Trent Boult',
      'Hardik Pandya',
      'Piyush Chawla',
      'Akash Madhwal',
    ],
  },
  B: {
    name: 'Chennai Challengers',
    short: 'CHE',
    batters: [
      'Ruturaj Gaikwad',
      'Devon Conway',
      'Ajinkya Rahane',
      'Shivam Dube',
      'Ravindra Jadeja',
      'MS Dhoni',
      'Moeen Ali',
      'Deepak Chahar',
      'Matheesha Pathirana',
      'Ravichandran Ashwin',
      'Tushar Deshpande',
    ],
    bowlers: [
      'Deepak Chahar',
      'Matheesha Pathirana',
      'Ravindra Jadeja',
      'Ravichandran Ashwin',
      'Tushar Deshpande',
    ],
  },
};

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'caught behind', 'run out'];

function pickDeliveryOutcome() {
  const r = Math.random();
  if (r < 0.24) return { runsBat: 0, runsExtra: 0, extraType: 'none', legal: true, wicket: false, eventLabel: '0' };
  if (r < 0.56) return { runsBat: 1, runsExtra: 0, extraType: 'none', legal: true, wicket: false, eventLabel: '1' };
  if (r < 0.68) return { runsBat: 2, runsExtra: 0, extraType: 'none', legal: true, wicket: false, eventLabel: '2' };
  if (r < 0.70) return { runsBat: 3, runsExtra: 0, extraType: 'none', legal: true, wicket: false, eventLabel: '3' };
  if (r < 0.81) return { runsBat: 4, runsExtra: 0, extraType: 'none', legal: true, wicket: false, eventLabel: '4' };
  if (r < 0.88) return { runsBat: 6, runsExtra: 0, extraType: 'none', legal: true, wicket: false, eventLabel: '6' };
  if (r < 0.92) return { runsBat: 0, runsExtra: 1, extraType: 'wide', legal: false, wicket: false, eventLabel: 'Wd' };
  if (r < 0.95) {
    const nbRuns = Math.random() < 0.4 ? 1 : 0;
    return {
      runsBat: nbRuns,
      runsExtra: 1,
      extraType: 'noball',
      legal: false,
      wicket: false,
      eventLabel: nbRuns > 0 ? `Nb+${nbRuns}` : 'Nb',
    };
  }
  const wicketType = WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)];
  return {
    runsBat: 0,
    runsExtra: 0,
    extraType: 'none',
    legal: true,
    wicket: true,
    wicketType,
    eventLabel: 'W',
  };
}

function buildTemplateCommentary(ball) {
  if (ball.wicket) {
    return `OUT! ${ball.bowler} strikes — ${ball.dismissedBatter || ball.batter} is ${ball.wicketType}! Big moment for ${ball.bowlingTeam}.`;
  }
  if (ball.extraType === 'wide') {
    return `${ball.bowler} strays down leg, signalled wide. ${ball.totalRuns} extra run to ${ball.battingTeam}.`;
  }
  if (ball.extraType === 'noball') {
    return `Overstepped! No-ball from ${ball.bowler}. Free hit coming up after ${ball.totalRuns} run(s).`;
  }
  if (ball.runsBat === 6) {
    return `SIX! ${ball.batter} launches ${ball.bowler} deep into the stands for a massive maximum!`;
  }
  if (ball.runsBat === 4) {
    return `FOUR! Crisp timing from ${ball.batter} off ${ball.bowler}, races away to the fence.`;
  }
  if (ball.runsBat === 0) {
    return `Dot ball. Tight line from ${ball.bowler}, ${ball.batter} plays it back solidly.`;
  }
  return `${ball.batter} works ${ball.bowler} into the gap for ${ball.runsBat} run${ball.runsBat > 1 ? 's' : ''}.`;
}

/**
 * Pure delivery transition helper (used by simulator and deterministic unit tests).
 * Handles free-hit protection, extras, odd-run strike swap, end-of-over swap,
 * wicket replacement, and innings completion detection.
 */
function applyDelivery(prevState, rawOutcome) {
  const next = { ...prevState };
  const outcome = { ...rawOutcome };
  const isFreeHit = Boolean(prevState.freeHit);

  // On a free hit, only a run out can dismiss the batter
  if (isFreeHit && outcome.wicket && outcome.wicketType !== 'run out') {
    outcome.wicket = false;
    outcome.wicketType = null;
    outcome.runsBat = 0;
    outcome.eventLabel = '0';
  }

  const over = Math.floor(prevState.legalBalls / 6);
  const legalBallInOver = outcome.legal
    ? (prevState.legalBalls % 6) + 1
    : Math.max(1, prevState.legalBalls % 6);
  const totalRuns = Number(outcome.runsBat || 0) + Number(outcome.runsExtra || 0);

  next.runs = prevState.runs + totalRuns;
  if (outcome.legal) {
    next.legalBalls = prevState.legalBalls + 1;
  }

  if (outcome.wicket) {
    next.wickets = prevState.wickets + 1;
    if (prevState.nextBatterIdx < prevState.battingOrder.length) {
      next.strikerIdx = prevState.nextBatterIdx;
      next.nextBatterIdx = prevState.nextBatterIdx + 1;
    }
  } else if (Number(outcome.runsBat || 0) % 2 === 1) {
    const tmp = next.strikerIdx;
    next.strikerIdx = next.nonStrikerIdx;
    next.nonStrikerIdx = tmp;
  }

  const overJustEnded = outcome.legal && next.legalBalls % 6 === 0;
  if (overJustEnded) {
    const tmp = next.strikerIdx;
    next.strikerIdx = next.nonStrikerIdx;
    next.nonStrikerIdx = tmp;
  }

  // Free hit triggers on no-ball, stays active across wides/no-balls, clears after a legal ball
  if (outcome.extraType === 'noball') {
    next.freeHit = true;
  } else if (outcome.legal) {
    next.freeHit = false;
  } else {
    next.freeHit = isFreeHit;
  }

  const inningsFinished =
    next.legalBalls >= next.totalOvers * 6 ||
    next.wickets >= 10 ||
    (next.innings === 2 && next.target !== null && next.runs >= next.target);

  return {
    nextState: next,
    appliedOutcome: outcome,
    over,
    ballInOver: legalBallInOver,
    totalRuns,
    isFreeHit,
    overJustEnded,
    inningsFinished,
  };
}

function createSimulator({ wsHub, onBallSaved, onOverComplete, onInningsComplete, leaseManager = null }) {
  const matchId = config.demoMatchId;
  let timer = null;
  let isTicking = false;
  let state = null;

  function makeFreshInningsState(inningsNum) {
    const batTeam = inningsNum === 1 ? TEAMS.A : TEAMS.B;
    const bowlTeam = inningsNum === 1 ? TEAMS.B : TEAMS.A;
    return {
      innings: inningsNum,
      battingTeam: batTeam.name,
      bowlingTeam: bowlTeam.name,
      battingOrder: batTeam.batters,
      bowlers: bowlTeam.bowlers,
      strikerIdx: 0,
      nonStrikerIdx: 1,
      nextBatterIdx: 2,
      legalBalls: 0,
      wickets: 0,
      runs: 0,
      freeHit: false,
      totalOvers: 20,
    };
  }

  async function ensureDemoMatch() {
    let match = await Match.findOne({ matchId });
    if (!match) {
      match = await Match.create({
        matchId,
        title: `${TEAMS.A.short} vs ${TEAMS.B.short} — Live T20 Thriller`,
        venue: 'Wankhede Stadium, Mumbai',
        format: 'T20',
        teamA: TEAMS.A.name,
        teamB: TEAMS.B.name,
        teamAShort: TEAMS.A.short,
        teamBShort: TEAMS.B.short,
        status: 'live',
        matchNumber: 1,
        currentInnings: 1,
        target: null,
        totalOvers: 20,
        lastSeq: 0,
      });
    }
    return match;
  }

  async function hydrateState() {
    const match = await ensureDemoMatch();
    const balls = await Ball.find({ matchId, matchNumber: match.matchNumber })
      .sort({ seq: 1 })
      .lean();

    if (balls.length === 0) {
      state = {
        matchNumber: match.matchNumber,
        target: null,
        ...makeFreshInningsState(1),
      };
      return;
    }

    const sc = computeScorecard(balls, { totalOvers: match.totalOvers });
    const inn = sc.innings;
    const innStats = sc.inningsStats[inn];
    const base = makeFreshInningsState(inn);

    // Reconstruct active batters from last ball without losing continuity after restart
    const last = balls[balls.length - 1];
    const outNames = new Set(innStats.batters.filter((b) => b.out).map((b) => b.name));
    let strikerIdx = base.battingOrder.indexOf(last.batter);
    let nonStrikerIdx = base.battingOrder.indexOf(last.nonStriker);
    if (strikerIdx === -1 || outNames.has(base.battingOrder[strikerIdx])) {
      strikerIdx = base.battingOrder.findIndex((n, i) => !outNames.has(n) && i !== nonStrikerIdx);
    }
    if (nonStrikerIdx === -1 || outNames.has(base.battingOrder[nonStrikerIdx])) {
      nonStrikerIdx = base.battingOrder.findIndex((n, i) => !outNames.has(n) && i !== strikerIdx);
    }
    const usedCount = Math.max(strikerIdx, nonStrikerIdx, innStats.wickets + 1) + 1;

    state = {
      matchNumber: match.matchNumber,
      target: inn === 2 ? sc.inningsStats[1].runs + 1 : null,
      innings: inn,
      battingTeam: base.battingTeam,
      bowlingTeam: base.bowlingTeam,
      battingOrder: base.battingOrder,
      bowlers: base.bowlers,
      strikerIdx: Math.max(0, strikerIdx),
      nonStrikerIdx: Math.max(0, nonStrikerIdx),
      nextBatterIdx: Math.min(usedCount, base.battingOrder.length),
      legalBalls: innStats.legalBalls,
      wickets: innStats.wickets,
      runs: innStats.runs,
      freeHit: Boolean(last.extraType === 'noball' || (last.freeHit && !last.legal)),
      totalOvers: match.totalOvers,
    };
  }

  async function step({ bypassLease = false } = {}) {
    if (isTicking) return null;
    if (leaseManager && !bypassLease) {
      const owns = await leaseManager.ensureLease();
      if (!owns) return null;
      // Re-hydrate from MongoDB when taking over ownership after another instance died
      if (leaseManager.didJustAcquire()) {
        await hydrateState();
      }
    }
    isTicking = true;
    try {
      if (!state) await hydrateState();

      // Determine current over & ball slot before delivering
      const rawOver = Math.floor(state.legalBalls / 6);
      const bowler = state.bowlers[rawOver % state.bowlers.length];
      const batter = state.battingOrder[state.strikerIdx] || state.battingOrder[0];
      const nonStriker = state.battingOrder[state.nonStrikerIdx] || state.battingOrder[1];

      const rawOutcome = pickDeliveryOutcome();
      const transition = applyDelivery(state, rawOutcome);
      const {
        nextState,
        appliedOutcome: outcome,
        over,
        ballInOver,
        totalRuns,
        isFreeHit,
        overJustEnded,
        inningsFinished,
      } = transition;

      const seq = await nextSeq(matchId);

      const ballDoc = {
        matchId,
        matchNumber: state.matchNumber,
        seq,
        innings: state.innings,
        over,
        ballInOver,
        legal: outcome.legal,
        battingTeam: state.battingTeam,
        bowlingTeam: state.bowlingTeam,
        batter,
        nonStriker,
        bowler,
        runsBat: outcome.runsBat,
        runsExtra: outcome.runsExtra,
        extraType: outcome.extraType,
        totalRuns,
        wicket: outcome.wicket,
        wicketType: outcome.wicket ? outcome.wicketType : null,
        dismissedBatter: outcome.wicket ? batter : null,
        freeHit: isFreeHit,
        eventLabel: outcome.eventLabel,
        commentary: '',
        commentarySource: 'pending',
        timestamp: new Date(),
      };

      const saved = await Ball.create(ballDoc);

      // Update match lastSeq & metadata
      await Match.updateOne(
        { matchId },
        {
          $set: {
            lastSeq: seq,
            currentInnings: state.innings,
            target: state.target,
            matchNumber: state.matchNumber,
            status: 'live',
          },
        }
      );

      // Commit pure transition state
      state = nextState;

      // Immediately broadcast ball BEFORE any AI call so live feed never blocks (<1s)
      const serialized = wsHub.serializeBall(saved);
      wsHub.broadcast(matchId, {
        type: 'ball',
        ...serialized,
        serverSentAt: Date.now(),
        liveScore: {
          innings: state.innings,
          runs: state.runs,
          wickets: state.wickets,
          overs: `${Math.floor(state.legalBalls / 6)}.${state.legalBalls % 6}`,
          runRate: state.legalBalls > 0 ? ((state.runs * 6) / state.legalBalls).toFixed(2) : '0.00',
          target: state.target,
          freeHit: state.freeHit,
        },
      });

      // Async commentary hook (never awaited so it cannot block the feed)
      if (onBallSaved) {
        Promise.resolve(onBallSaved(saved)).catch((err) => {
          console.error('[sim] onBallSaved error:', err.message);
        });
      }

      // Score predictions once an over finishes
      if (overJustEnded && onOverComplete) {
        Promise.resolve(onOverComplete(matchId, state.matchNumber, state.innings, over)).catch((err) => {
          console.error('[sim] onOverComplete error:', err.message);
        });
      }

      if (inningsFinished) {
        const finishedInnings = state.innings;
        const finishedMatchNumber = state.matchNumber;

        if (onInningsComplete) {
          Promise.resolve(onInningsComplete(matchId, finishedMatchNumber, finishedInnings)).catch(
            (err) => console.error('[sim] onInningsComplete error:', err.message)
          );
        }

        if (state.innings === 1) {
          const target = state.runs + 1;
          state = {
            matchNumber: finishedMatchNumber,
            target,
            ...makeFreshInningsState(2),
          };
          await Match.updateOne(
            { matchId },
            { $set: { currentInnings: 2, target } }
          );
          wsHub.broadcast(matchId, {
            type: 'innings_change',
            matchId,
            matchNumber: finishedMatchNumber,
            innings: 2,
            target,
          });
        } else {
          // Loop forever into a brand new matchNumber while seq keeps increasing forever!
          const nextMatchNumber = finishedMatchNumber + 1;
          state = {
            matchNumber: nextMatchNumber,
            target: null,
            ...makeFreshInningsState(1),
          };
          await Match.updateOne(
            { matchId },
            {
              $set: {
                matchNumber: nextMatchNumber,
                currentInnings: 1,
                target: null,
                inningsSummary: { 1: null, 2: null },
              },
            }
          );
          wsHub.broadcast(matchId, {
            type: 'match_reset',
            matchId,
            matchNumber: nextMatchNumber,
          });
        }
      }

      return saved;
    } finally {
      isTicking = false;
    }
  }

  async function start() {
    await hydrateState();
    if (timer) return;
    // Emit one initial ball only if match is empty AND this instance holds the simulator lease
    if (state.legalBalls === 0 && state.innings === 1 && state.runs === 0) {
      await step();
    }
    timer = setInterval(() => {
      step().catch((err) => console.error('[sim] tick error:', err.message));
    }, config.ballIntervalMs);
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function getState() {
    return state ? { ...state } : null;
  }

  return { start, stop, step, hydrateState, ensureDemoMatch, getState };
}

module.exports = { createSimulator, buildTemplateCommentary, applyDelivery, TEAMS };
