/**
 * Pure scorecard calculator.
 * Given an array of persisted balls for one matchNumber (sorted by seq ascending),
 * computes exact runs, wickets, overs (legal balls only), run rate, batters, bowlers,
 * current over strip, and innings breakdown.
 */

function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

function computeRunRate(runs, legalBalls) {
  if (legalBalls <= 0) return '0.00';
  return ((runs * 6) / legalBalls).toFixed(2);
}

function computeInningsStats(balls, inningsNumber) {
  const inningBalls = balls.filter((b) => b.innings === inningsNumber);
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let wides = 0;
  let noballs = 0;
  let fours = 0;
  let sixes = 0;

  const battersMap = new Map();
  const bowlersMap = new Map();

  function getBatter(name) {
    if (!battersMap.has(name)) {
      battersMap.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: null,
        strikeRate: '0.0',
      });
    }
    return battersMap.get(name);
  }

  function getBowler(name) {
    if (!bowlersMap.has(name)) {
      bowlersMap.set(name, {
        name,
        legalBalls: 0,
        overs: '0.0',
        runs: 0,
        wickets: 0,
        economy: '0.00',
      });
    }
    return bowlersMap.get(name);
  }

  for (const ball of inningBalls) {
    const ballRunsBat = Number(ball.runsBat || 0);
    const ballRunsExtra = Number(ball.runsExtra || 0);
    const total = Number(ball.totalRuns != null ? ball.totalRuns : ballRunsBat + ballRunsExtra);
    const isLegal = Boolean(ball.legal);

    runs += total;
    if (isLegal) legalBalls += 1;
    if (ball.extraType === 'wide') wides += ballRunsExtra;
    if (ball.extraType === 'noball') noballs += ballRunsExtra;
    if (ballRunsBat === 4) fours += 1;
    if (ballRunsBat === 6) sixes += 1;

    if (ball.batter) {
      const bt = getBatter(ball.batter);
      bt.runs += ballRunsBat;
      if (isLegal || ball.extraType === 'noball') {
        bt.balls += 1;
      }
      if (ballRunsBat === 4) bt.fours += 1;
      if (ballRunsBat === 6) bt.sixes += 1;
    }

    if (ball.wicket) {
      wickets += 1;
      const outName = ball.dismissedBatter || ball.batter;
      if (outName) {
        const bt = getBatter(outName);
        bt.out = true;
        bt.dismissal = ball.wicketType || 'out';
      }
    }

    if (ball.bowler) {
      const bw = getBowler(ball.bowler);
      bw.runs += total;
      if (isLegal) bw.legalBalls += 1;
      if (ball.wicket && ball.wicketType !== 'run out') {
        bw.wickets += 1;
      }
    }
  }

  const batters = Array.from(battersMap.values()).map((b) => ({
    ...b,
    strikeRate: b.balls > 0 ? ((b.runs * 100) / b.balls).toFixed(1) : '0.0',
  }));

  const bowlers = Array.from(bowlersMap.values()).map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy: computeRunRate(bw.runs, bw.legalBalls),
  }));

  // Over-by-over summary map
  const overRunsMap = new Map();
  for (const ball of inningBalls) {
    const key = ball.over;
    if (!overRunsMap.has(key)) {
      overRunsMap.set(key, { over: key, runs: 0, wickets: 0, legalBalls: 0, balls: [] });
    }
    const entry = overRunsMap.get(key);
    const total = Number(ball.totalRuns != null ? ball.totalRuns : (ball.runsBat || 0) + (ball.runsExtra || 0));
    entry.runs += total;
    if (ball.wicket) entry.wickets += 1;
    if (ball.legal) entry.legalBalls += 1;
    entry.balls.push(ball.eventLabel || String(total));
  }

  const lastBall = inningBalls.length > 0 ? inningBalls[inningBalls.length - 1] : null;
  const activeOver = lastBall ? lastBall.over : 0;
  const currentOverBalls = overRunsMap.has(activeOver) ? overRunsMap.get(activeOver).balls : [];

  return {
    innings: inningsNumber,
    battingTeam: lastBall ? lastBall.battingTeam : null,
    bowlingTeam: lastBall ? lastBall.bowlingTeam : null,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    extras: wides + noballs,
    wides,
    noballs,
    fours,
    sixes,
    batters,
    bowlers,
    currentOver: activeOver,
    currentOverBalls,
    oversBreakdown: Array.from(overRunsMap.values()).sort((a, b) => a.over - b.over),
    totalBallsRecorded: inningBalls.length,
    lastSeq: lastBall ? lastBall.seq : 0,
  };
}

function computeScorecard(balls, options = {}) {
  const sorted = [...balls].sort((a, b) => a.seq - b.seq);
  const inn1 = computeInningsStats(sorted, 1);
  const inn2 = computeInningsStats(sorted, 2);

  const activeInningsNum = inn2.totalBallsRecorded > 0 ? 2 : 1;
  const active = activeInningsNum === 2 ? inn2 : inn1;
  const lastBall = sorted.length > 0 ? sorted[sorted.length - 1] : null;
  const totalOvers = options.totalOvers || 20;
  const target = inn2.totalBallsRecorded > 0 ? inn1.runs + 1 : options.target || null;

  let requiredRunRate = null;
  let equation = null;
  let matchResult = null;
  if (activeInningsNum === 2 && target !== null) {
    const runsNeeded = Math.max(0, target - inn2.runs);
    const ballsLeft = Math.max(0, totalOvers * 6 - inn2.legalBalls);
    if (runsNeeded === 0) {
      const wktsLeft = Math.max(0, 10 - inn2.wickets);
      equation = `${inn2.battingTeam || 'Chasing team'} won by ${wktsLeft} wicket${wktsLeft === 1 ? '' : 's'}`;
      matchResult = { winner: inn2.battingTeam, margin: `${wktsLeft} wicket${wktsLeft === 1 ? '' : 's'}`, tied: false };
      requiredRunRate = '0.00';
    } else if (ballsLeft === 0 || inn2.wickets >= 10) {
      const margin = target - 1 - inn2.runs;
      if (margin > 0) {
        equation = `${inn1.battingTeam || 'Defending team'} won by ${margin} run${margin === 1 ? '' : 's'}`;
        matchResult = { winner: inn1.battingTeam, margin: `${margin} run${margin === 1 ? '' : 's'}`, tied: false };
      } else {
        equation = 'Match tied!';
        matchResult = { winner: null, margin: null, tied: true };
      }
      requiredRunRate = null;
    } else {
      requiredRunRate = ((runsNeeded * 6) / ballsLeft).toFixed(2);
      equation = `${inn2.battingTeam || 'Batting team'} need ${runsNeeded} runs in ${ballsLeft} balls`;
    }
  }

  // Recent 12 balls for quick ticker
  const recentBalls = sorted.slice(-12).map((b) => ({
    seq: b.seq,
    overLabel: `${b.over}.${b.ballInOver}`,
    eventLabel: b.eventLabel,
    wicket: b.wicket,
    runsBat: b.runsBat,
    extraType: b.extraType,
  }));

  return {
    innings: activeInningsNum,
    oversPerInnings: totalOvers,
    battingTeam: active.battingTeam,
    bowlingTeam: active.bowlingTeam,
    runs: active.runs,
    wickets: active.wickets,
    overs: active.overs,
    legalBalls: active.legalBalls,
    runRate: active.runRate,
    target,
    requiredRunRate,
    equation,
    matchResult,
    freeHitActive: Boolean(lastBall && (lastBall.extraType === 'noball' || (lastBall.freeHit && !lastBall.legal))),
    currentOver: active.currentOver,
    currentOverBalls: active.currentOverBalls,
    lastBall: lastBall
      ? {
          seq: lastBall.seq,
          over: lastBall.over,
          ballInOver: lastBall.ballInOver,
          batter: lastBall.batter,
          nonStriker: lastBall.nonStriker,
          bowler: lastBall.bowler,
          eventLabel: lastBall.eventLabel,
          freeHit: Boolean(lastBall.freeHit),
          commentary: lastBall.commentary,
        }
      : null,
    activeBatters: lastBall
      ? active.batters.filter(
          (b) => !b.out && (b.name === lastBall.batter || b.name === lastBall.nonStriker)
        )
      : [],
    activeBowler: lastBall
      ? active.bowlers.find((bw) => bw.name === lastBall.bowler) || null
      : null,
    recentBalls,
    inningsStats: {
      1: inn1,
      2: inn2,
    },
    lastSeq: lastBall ? lastBall.seq : 0,
  };
}

module.exports = {
  formatOvers,
  computeRunRate,
  computeInningsStats,
  computeScorecard,
};
