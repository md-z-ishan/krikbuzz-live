const { Ball, Match } = require('../models');
const { computeScorecard } = require('./scorecard');
const { classifyAskIntent } = require('./ai');

function findPlayerInList(list, candidate) {
  if (!candidate) return null;
  const target = candidate.toLowerCase().trim();
  return (
    list.find((item) => item.name.toLowerCase() === target) ||
    list.find((item) => item.name.toLowerCase().includes(target)) ||
    list.find((item) =>
      item.name
        .toLowerCase()
        .split(' ')
        .some((part) => part.length >= 4 && target.includes(part))
    ) ||
    null
  );
}

/**
 * Grounded "Ask the match" engine.
 * Step 1: AI (or keyword fallback) classifies ONLY the intent.
 * Step 2: Deterministic JS code reads MongoDB balls & computes the exact answer.
 * Zero LLM-generated stats -> zero hallucination.
 */
async function answerMatchQuestion(matchId, question) {
  const cleanQuestion = String(question || '').trim();
  if (!cleanQuestion) {
    return {
      answer: 'Please ask a question about the live match, like "who is the top scorer?" or "what is the current score?".',
      intent: 'empty',
      source: 'system',
    };
  }

  const match = await Match.findOne({ matchId }).lean();
  if (!match) {
    return {
      answer: `Match "${matchId}" was not found in our database.`,
      intent: 'unsupported',
      source: 'system',
    };
  }

  const balls = await Ball.find({ matchId, matchNumber: match.matchNumber })
    .sort({ seq: 1 })
    .lean();

  if (balls.length === 0) {
    return {
      answer: 'No deliveries have been bowled in this match yet, so I cannot answer stats questions right now.',
      intent: 'empty',
      source: 'system',
    };
  }

  const sc = computeScorecard(balls, { totalOvers: match.totalOvers, target: match.target });
  const activeInn = sc.inningsStats[sc.innings];
  const allBatters = [...sc.inningsStats[1].batters, ...sc.inningsStats[2].batters];
  const allBowlers = [...sc.inningsStats[1].bowlers, ...sc.inningsStats[2].bowlers];
  const knownPlayers = Array.from(
    new Set([...allBatters.map((b) => b.name), ...allBowlers.map((b) => b.name)])
  );

  const { intent, playerName, source } = await classifyAskIntent(cleanQuestion, knownPlayers);

  switch (intent) {
    case 'score': {
      let msg = `${sc.battingTeam || 'Batting team'} are ${sc.runs}/${sc.wickets} in ${sc.overs} overs (CRR ${sc.runRate}) in innings ${sc.innings}.`;
      if (sc.target !== null) {
        msg += ` Target is ${sc.target}.`;
      }
      if (sc.equation) {
        msg += ` ${sc.equation}.`;
      }
      return { answer: msg, intent, source };
    }

    case 'top_scorer': {
      const candidates = allBatters.length > 0 ? allBatters : activeInn.batters;
      const top = [...candidates].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
      if (!top) {
        return { answer: 'No batting data is recorded yet.', intent, source };
      }
      const foursWord = top.fours === 1 ? 'four' : 'fours';
      const sixesWord = top.sixes === 1 ? 'six' : 'sixes';
      return {
        answer: `${top.name} is the top scorer so far with ${top.runs} runs off ${top.balls} balls (${top.fours} ${foursWord}, ${top.sixes} ${sixesWord}, SR ${top.strikeRate}).`,
        intent,
        source,
      };
    }

    case 'top_wicket_taker': {
      const candidates = allBowlers.length > 0 ? allBowlers : activeInn.bowlers;
      const top = [...candidates].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
      if (!top || top.wickets === 0) {
        return {
          answer: 'No bowler has taken a wicket yet in this match.',
          intent,
          source,
        };
      }
      return {
        answer: `${top.name} is the leading wicket-taker with ${top.wickets} wicket${top.wickets > 1 ? 's' : ''} for ${top.runs} runs in ${top.overs} overs (Econ ${top.economy}).`,
        intent,
        source,
      };
    }

    case 'run_rate': {
      let msg = `Current run rate is ${sc.runRate} (${sc.runs} runs in ${sc.overs} overs).`;
      if (sc.requiredRunRate !== null) {
        msg += ` Required run rate is ${sc.requiredRunRate} for the target of ${sc.target}.`;
      }
      return { answer: msg, intent, source };
    }

    case 'last_over': {
      const breakdown = activeInn.oversBreakdown;
      if (breakdown.length === 0) {
        return { answer: 'No over data is available yet.', intent, source };
      }
      const targetOver =
        breakdown.length > 1 && breakdown[breakdown.length - 1].legalBalls < 6
          ? breakdown[breakdown.length - 2]
          : breakdown[breakdown.length - 1];
      return {
        answer: `Over ${targetOver.over + 1} produced ${targetOver.runs} run${targetOver.runs !== 1 ? 's' : ''} and ${targetOver.wickets} wicket${targetOver.wickets !== 1 ? 's' : ''} (${targetOver.balls.join(' ')}).`,
        intent,
        source,
      };
    }

    case 'last_ball': {
      const last = sc.lastBall;
      if (!last) {
        return { answer: 'No delivery recorded yet.', intent, source };
      }
      return {
        answer: `Latest ball (${last.over}.${last.ballInOver}): ${last.bowler} to ${last.batter} — ${last.eventLabel}. ${last.commentary || ''}`.trim(),
        intent,
        source,
      };
    }

    case 'batter_stats': {
      const bt = findPlayerInList(allBatters, playerName || cleanQuestion);
      if (!bt) {
        return {
          answer: `I could not find batting stats for that player in the current match data.`,
          intent,
          source,
        };
      }
      const status = bt.out ? `out (${bt.dismissal})` : 'not out';
      return {
        answer: `${bt.name} has scored ${bt.runs} runs off ${bt.balls} balls (${bt.fours} fours, ${bt.sixes} sixes, SR ${bt.strikeRate}) — ${status}.`,
        intent,
        source,
      };
    }

    case 'bowler_stats': {
      const bw = findPlayerInList(allBowlers, playerName || cleanQuestion);
      if (!bw) {
        return {
          answer: `I could not find bowling figures for that player in the current match data.`,
          intent,
          source,
        };
      }
      return {
        answer: `${bw.name} has bowling figures of ${bw.wickets}/${bw.runs} in ${bw.overs} overs (Economy ${bw.economy}).`,
        intent,
        source,
      };
    }

    case 'boundaries': {
      const fours = sc.inningsStats[1].fours + sc.inningsStats[2].fours;
      const sixes = sc.inningsStats[1].sixes + sc.inningsStats[2].sixes;
      return {
        answer: `There have been ${fours} fours and ${sixes} sixes hit in this match so far (${fours + sixes} total boundaries).`,
        intent,
        source,
      };
    }

    case 'extras': {
      const wides = sc.inningsStats[1].wides + sc.inningsStats[2].wides;
      const noballs = sc.inningsStats[1].noballs + sc.inningsStats[2].noballs;
      return {
        answer: `Total extras recorded so far: ${wides + noballs} (${wides} wides and ${noballs} no-balls).`,
        intent,
        source,
      };
    }

    case 'innings_summary': {
      const s1 = match.inningsSummary?.[1];
      if (s1 && s1.highlights?.length) {
        return {
          answer: `Innings 1 summary: ${s1.highlights.join(' ')}`,
          intent,
          source,
        };
      }
      const i1 = sc.inningsStats[1];
      return {
        answer: `Innings 1 total so far: ${i1.battingTeam || 'Batting team'} ${i1.runs}/${i1.wickets} in ${i1.overs} overs (CRR ${i1.runRate}). Full AI summary generates when the innings ends.`,
        intent,
        source,
      };
    }

    default:
      return {
        answer:
          'I can only answer questions backed by live match ball data — such as current score, top scorer, leading wicket-taker, run rate, last over, boundaries, extras, or a player’s stats. I cannot answer weather, toss, future predictions, or off-match trivia.',
        intent: 'unsupported',
        source,
      };
  }
}

module.exports = { answerMatchQuestion };
