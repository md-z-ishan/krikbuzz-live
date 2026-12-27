let lastSeq = 0;
let ws = null;
const balls = new Map();

function render() {
  const feed = document.getElementById('ball-feed');
  const sorted = Array.from(balls.values()).sort((a, b) => b.seq - a.seq);
  feed.innerHTML = sorted
    .slice(0, 30)
    .map(
      (b) =>
        `<li class="ball-item"><strong>${b.over}.${b.ballInOver} (${b.eventLabel})</strong> — ${b.bowler} to ${b.batter}<div class="muted">${b.commentary || 'Updating commentary…'}</div></li>`
    )
    .join('');
}

async function boot() {
  const res = await fetch('/api/matches/demo/scorecard');
  if (res.ok) {
    const data = await res.json();
    document.getElementById('match-title').textContent = data.match.title;
    document.getElementById('score-team').textContent = data.scorecard.battingTeam || 'MUM';
    document.getElementById('score-main').textContent = `${data.scorecard.runs}/${data.scorecard.wickets}`;
    document.getElementById('score-overs').textContent = `(${data.scorecard.overs})`;
    document.getElementById('score-meta').textContent = `CRR ${data.scorecard.runRate}`;
  }
  const ballRes = await fetch('/api/matches/demo/balls?since=0');
  if (ballRes.ok) {
    const bData = await ballRes.json();
    for (const b of bData.balls) {
      balls.set(b.seq, b);
      lastSeq = Math.max(lastSeq, b.seq);
    }
    render();
  }
  connectWs();
}

function connectWs() {
  const badge = document.getElementById('conn-badge');
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws?matchId=demo&since=${lastSeq}`);
  ws.onopen = () => { badge.textContent = 'LIVE'; };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'ball') {
      balls.set(msg.seq, msg);
      lastSeq = Math.max(lastSeq, msg.seq);
      if (msg.liveScore) {
        document.getElementById('score-team').textContent = msg.battingTeam || 'MUM';
        document.getElementById('score-main').textContent = `${msg.liveScore.runs}/${msg.liveScore.wickets}`;
        document.getElementById('score-overs').textContent = `(${msg.liveScore.overs})`;
        document.getElementById('score-meta').textContent = `CRR ${msg.liveScore.runRate}`;
      }
      render();
    } else if (msg.type === 'commentary' && balls.has(msg.seq)) {
      balls.get(msg.seq).commentary = msg.commentary;
      render();
    }
  };
  ws.onclose = () => {
    badge.textContent = 'Reconnecting…';
    setTimeout(connectWs, 1500);
  };
}

boot();
