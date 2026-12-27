const { WebSocketServer } = require('ws');
const { URL } = require('url');
const { Ball, Match } = require('../models');

const MATCH_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_REPLAY_LIMIT = 500;
const MAX_REPLAY_BUFFER = 200;
const MAX_BUFFERED_AMOUNT_BYTES = 1024 * 1024; // 1 MB backpressure guard per client

/**
 * WebSocket Hub mounted at /ws?matchId=<id>&since=<seq>
 *
 * Key guarantees (M3 + G1):
 * - Reconnect replay: buffer live balls -> query MongoDB seq > since -> merge & deduplicate -> flip live.
 * - Multi-instance fan-out: broadcasts locally first, then publishes via Redis Pub/Sub (origin-tagged
 *   so the publisher never double-broadcasts its own events).
 * - Backpressure: terminates stalled slow clients exceeding 1 MB bufferedAmount.
 */
function createWsHub(server, { redisBus = null } = {}) {
  const wss = new WebSocketServer({ noServer: true });
  const rooms = new Map(); // matchId -> Set<WebSocket>
  const stats = {
    totalBroadcasts: 0,
    totalRemoteReceived: 0,
    droppedSlowClients: 0,
    rejectedConnections: 0,
  };

  function getRoom(matchId) {
    if (!rooms.has(matchId)) {
      rooms.set(matchId, new Set());
    }
    return rooms.get(matchId);
  }

  function safeSend(ws, payloadObj) {
    if (ws.readyState !== 1) return false;
    if (ws.bufferedAmount > MAX_BUFFERED_AMOUNT_BYTES) {
      stats.droppedSlowClients += 1;
      try {
        ws.terminate();
      } catch (_err) {
        // ignore
      }
      return false;
    }
    const data = typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj);
    try {
      ws.send(data);
      return true;
    } catch (_err) {
      return false;
    }
  }

  function broadcastLocal(matchId, message) {
    const room = rooms.get(matchId);
    if (!room || room.size === 0) return;

    const raw = JSON.stringify(message);
    for (const client of room) {
      if (client.readyState !== 1) continue;

      if (message.type === 'ball' && client.replaying) {
        if (client.buffer.length < MAX_REPLAY_BUFFER) {
          client.buffer.push(message);
        }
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

  function broadcast(matchId, message) {
    stats.totalBroadcasts += 1;
    broadcastLocal(matchId, message);
    if (redisBus && redisBus.enabled) {
      // Fire-and-forget publish so local fan-out latency is unaffected
      redisBus.publish(matchId, message).catch(() => {});
    }
  }

  // Receive events from sibling Node instances over Redis Pub/Sub (no re-publish!)
  if (redisBus && redisBus.setMessageHandler) {
    redisBus.setMessageHandler((matchId, message) => {
      stats.totalRemoteReceived += 1;
      broadcastLocal(matchId, message);
    });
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

  function getStats() {
    let totalConnections = 0;
    for (const room of rooms.values()) {
      for (const c of room) {
        if (c.readyState === 1) totalConnections += 1;
      }
    }
    return {
      activeConnections: totalConnections,
      activeRooms: rooms.size,
      instanceId: redisBus ? redisBus.instanceId : 'local',
      ...stats,
    };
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
    const rawMatchId = (parsedUrl.searchParams.get('matchId') || 'demo').trim();
    if (!MATCH_ID_PATTERN.test(rawMatchId)) {
      stats.rejectedConnections += 1;
      safeSend(ws, { type: 'error', message: 'Invalid matchId parameter.' });
      ws.close(1008, 'Invalid matchId');
      return;
    }
    const matchId = rawMatchId;

    const hasSince = parsedUrl.searchParams.has('since');
    const rawSince = parsedUrl.searchParams.get('since');
    let sinceSeq = null;
    if (hasSince && rawSince !== '') {
      const parsedSince = Number(rawSince);
      if (!Number.isFinite(parsedSince) || parsedSince < 0) {
        stats.rejectedConnections += 1;
        safeSend(ws, { type: 'error', message: 'Invalid since sequence parameter.' });
        ws.close(1008, 'Invalid since');
        return;
      }
      sinceSeq = Math.floor(parsedSince);
    }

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
      if (data.length > 4096) return; // ignore oversized frames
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
      ws.buffer = [];
      const currentRoom = rooms.get(matchId);
      if (currentRoom) {
        currentRoom.delete(ws);
        if (currentRoom.size === 0) rooms.delete(matchId);
      }
    });

    ws.on('error', () => {
      // handled on close
    });

    safeSend(ws, {
      type: 'connected',
      matchId,
      since: sinceSeq,
      instanceId: redisBus ? redisBus.instanceId : 'local',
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
          .limit(MAX_REPLAY_LIMIT)
          .lean();

        const truncated = missedBalls.length >= MAX_REPLAY_LIMIT;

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
          truncated,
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
    broadcastLocal,
    getConnectionCount,
    getStats,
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
