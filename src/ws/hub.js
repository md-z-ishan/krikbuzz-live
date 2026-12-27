const { WebSocketServer } = require('ws');
const { URL } = require('url');
const { Ball, Match } = require('../models');

/**
 * WebSocket Hub mounted at /ws?matchId=<id>&since=<seq>
 *
 * Key guarantee for reconnecting clients (M3):
 * When a client connects with ?since=N, we do NOT lose live balls that arrive
 * while MongoDB is fetching missed balls [N+1 .. latest].
 * 1) Mark client.replaying = true and initialize client.buffer = [] and client.sentSeq = N
 * 2) Query MongoDB for all balls with seq > N, ordered ascending by seq
 * 3) Send each DB ball with seq > client.sentSeq, updating client.sentSeq
 * 4) Drain client.buffer (live balls queued during the DB read), deduplicating by seq > client.sentSeq
 * 5) Flip client.replaying = false so subsequent broadcasts go directly over the socket.
 */
function createWsHub(server) {
  const wss = new WebSocketServer({ noServer: true });
  const rooms = new Map(); // matchId -> Set<WebSocket>

  function getRoom(matchId) {
    if (!rooms.has(matchId)) {
      rooms.set(matchId, new Set());
    }
    return rooms.get(matchId);
  }

  function safeSend(ws, payloadObj) {
    if (ws.readyState !== 1) return; // OPEN
    const data = typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj);
    try {
      ws.send(data);
    } catch (_err) {
      // Socket closed mid-send; cleanup handled on 'close'
    }
  }

  function broadcast(matchId, message) {
    const room = rooms.get(matchId);
    if (!room || room.size === 0) return;

    const raw = JSON.stringify(message);
    for (const client of room) {
      if (client.readyState !== 1) continue;

      if (message.type === 'ball' && client.replaying) {
        client.buffer.push(message);
        continue;
      }

      if (message.type === 'ball') {
        if (typeof message.seq === 'number' && message.seq <= client.sentSeq) {
          continue;
        }
        client.sentSeq = message.seq;
      }

      safeSend(client, raw);
    }
  }

  function getConnectionCount(matchId) {
    const room = rooms.get(matchId);
    if (!room) return 0;
    let count = 0;
    for (const c of room) {
      if (c.readyState === 1) count += 1;
    }
    return count;
  }

  server.on('upgrade', (req, socket, head) => {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      if (parsed.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req, parsed);
      });
    } catch (_err) {
      socket.destroy();
    }
  });

  wss.on('connection', async (ws, _req, parsedUrl) => {
    const matchId = (parsedUrl.searchParams.get('matchId') || 'demo').trim();
    const hasSince = parsedUrl.searchParams.has('since');
    const rawSince = parsedUrl.searchParams.get('since');
    const sinceSeq = hasSince && rawSince !== '' && !Number.isNaN(Number(rawSince))
      ? Math.max(0, Math.floor(Number(rawSince)))
      : null;

    ws.matchId = matchId;
    ws.isAlive = true;
    ws.replaying = sinceSeq !== null;
    ws.buffer = [];
    ws.sentSeq = sinceSeq !== null ? sinceSeq : 0;

    const room = getRoom(matchId);
    room.add(ws);

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === 'ping') {
          safeSend(ws, { type: 'pong', ts: Date.now() });
        }
      } catch (_err) {
        // ignore invalid client frames
      }
    });

    ws.on('close', () => {
      const currentRoom = rooms.get(matchId);
      if (currentRoom) {
        currentRoom.delete(ws);
        if (currentRoom.size === 0) rooms.delete(matchId);
      }
    });

    ws.on('error', () => {
      // handled on close
    });

    // Acknowledge connection immediately
    safeSend(ws, {
      type: 'connected',
      matchId,
      since: sinceSeq,
      ts: Date.now(),
    });

    if (sinceSeq !== null) {
      try {
        const match = await Match.findOne({ matchId }).select('lastSeq matchNumber').lean();
        const missedBalls = await Ball.find({
          matchId,
          seq: { $gt: sinceSeq },
        })
          .sort({ seq: 1 })
          .limit(500)
          .lean();

        for (const ball of missedBalls) {
          if (ws.readyState !== 1) return;
          if (ball.seq > ws.sentSeq) {
            ws.sentSeq = ball.seq;
            safeSend(ws, {
              type: 'ball',
              replay: true,
              ...serializeBall(ball),
            });
          }
        }

        // Flush any live balls that arrived while reading from MongoDB
        ws.buffer.sort((a, b) => a.seq - b.seq);
        for (const bufferedBall of ws.buffer) {
          if (ws.readyState !== 1) return;
          if (bufferedBall.seq > ws.sentSeq) {
            ws.sentSeq = bufferedBall.seq;
            safeSend(ws, bufferedBall);
          }
        }

        ws.buffer = [];
        ws.replaying = false;

        safeSend(ws, {
          type: 'replay_complete',
          matchId,
          matchNumber: match ? match.matchNumber : 1,
          lastSeq: ws.sentSeq,
        });
      } catch (err) {
        ws.replaying = false;
        ws.buffer = [];
        safeSend(ws, {
          type: 'error',
          message: 'Failed to replay missed balls.',
        });
        console.error('[ws] replay error:', err.message);
      }
    } else {
      // Fresh client without since: set sentSeq to current lastSeq so live balls flow immediately
      try {
        const lastBall = await Ball.findOne({ matchId }).sort({ seq: -1 }).select('seq').lean();
        if (lastBall && lastBall.seq > ws.sentSeq) {
          ws.sentSeq = lastBall.seq;
        }
      } catch (_err) {
        // non-fatal
      }
    }
  });

  // Heartbeat every 25s to clean up dead mobile sockets
  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch (_err) {
        // ignore
      }
    }
  }, 25000);

  wss.on('close', () => {
    clearInterval(heartbeatTimer);
  });

  return {
    wss,
    broadcast,
    getConnectionCount,
    serializeBall,
    close: () => {
      clearInterval(heartbeatTimer);
      wss.close();
    },
  };
}

function serializeBall(ball) {
  return {
    matchId: ball.matchId,
    matchNumber: ball.matchNumber,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over,
    ballInOver: ball.ballInOver,
    legal: ball.legal,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runsBat: ball.runsBat,
    runsExtra: ball.runsExtra,
    extraType: ball.extraType,
    totalRuns: ball.totalRuns,
    wicket: ball.wicket,
    wicketType: ball.wicketType,
    dismissedBatter: ball.dismissedBatter,
    freeHit: Boolean(ball.freeHit),
    eventLabel: ball.eventLabel,
    commentary: ball.commentary || '',
    commentarySource: ball.commentarySource || 'pending',
    timestamp: ball.timestamp,
  };
}

module.exports = { createWsHub, serializeBall };
