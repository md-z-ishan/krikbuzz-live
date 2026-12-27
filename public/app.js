(() => {
  const MATCH_ID = 'demo';
  const STORAGE_TOKEN_KEY = 'krikbuzz_token';
  const STORAGE_USER_KEY = 'krikbuzz_user';

  const state = {
    token: localStorage.getItem(STORAGE_TOKEN_KEY) || '',
    user: (() => {
      try {
        return JSON.parse(localStorage.getItem(STORAGE_USER_KEY) || 'null');
      } catch {
        return null;
      }
    })(),
    lastSeq: 0,
    balls: new Map(),
    filter: 'all',
    authMode: 'login',
    ws: null,
    reconnectAttempts: 0,
    reconnectTimer: null,
    scorecard: null,
    match: null,
    myPredictions: [],
    leaderboard: [],
    chat: [],
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function ballChipClass(label) {
    if (label === 'W') return 'wicket';
    if (label === '6') return 'six';
    if (label === '4') return 'four';
    if (String(label).startsWith('Wd') || String(label).startsWith('Nb')) return 'extra';
    return '';
  }

  function authHeaders(extra = {}) {
    return state.token
      ? { ...extra, Authorization: `Bearer ${state.token}` }
      : { ...extra };
  }

  function setFeedback(el, text, isError = false) {
    if (!text) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.textContent = text;
    el.classList.remove('hidden');
    el.classList.toggle('error', isError);
  }

  function updateAuthUi() {
    const authBtn = $('auth-btn');
    const adminBar = $('admin-bar');
    const predictAuthNote = $('predict-auth-note');

    if (state.user) {
      const roleTag = state.user.role === 'admin' ? ' (Admin)' : '';
      authBtn.textContent = `${state.user.name.split(' ')[0]}${roleTag} • Log out`;
      adminBar.classList.toggle('hidden', state.user.role !== 'admin');
      predictAuthNote.classList.add('hidden');
    } else {
      authBtn.textContent = 'Sign in';
      adminBar.classList.add('hidden');
      predictAuthNote.classList.remove('hidden');
    }
  }

  function updateConnectionStatus(status, bannerText = '') {
    const badge = $('conn-badge');
    const label = $('conn-label');
    const banner = $('network-banner');
    const bannerEl = $('network-banner-text');

    badge.classList.remove('is-live', 'is-reconnecting', 'is-connecting', 'is-error');
    if (status === 'live') {
      badge.classList.add('is-live');
      label.textContent = 'LIVE';
      banner.classList.add('hidden');
    } else if (status === 'reconnecting') {
      badge.classList.add('is-reconnecting');
      label.textContent = 'Reconnecting';
      bannerEl.textContent = bannerText || 'Connection lost — reconnecting and replaying missed balls…';
      banner.classList.remove('hidden');
    } else if (status === 'error') {
      badge.classList.add('is-error');
      label.textContent = 'Offline';
      bannerEl.textContent = bannerText || 'Unable to reach live server. Retrying…';
      banner.classList.remove('hidden');
    } else {
      badge.classList.add('is-connecting');
      label.textContent = 'Connecting';
      banner.classList.add('hidden');
    }
  }

  function flashLastEvent(label) {
    const el = $('last-event-flash');
    el.textContent = label;
    el.classList.remove('hidden', 'is-six', 'is-four', 'is-wicket', 'is-default');
    if (label === '6') el.classList.add('is-six');
    else if (label === '4') el.classList.add('is-four');
    else if (label === 'W') el.classList.add('is-wicket');
    else el.classList.add('is-default');
    void el.offsetWidth; // trigger reflow to replay pop animation
  }

  function renderScoreboard() {
    const m = state.match;
    const sc = state.scorecard;
    if (!m || !sc) return;

    $('match-title').textContent = m.title;
    $('match-venue').textContent = `SIMULATED LIVE ${m.format || 'T20'} • ${m.venue || 'Live Stadium'}`;
    $('innings-badge').textContent = `INN ${sc.innings}`;
    const freeHitEl = $('free-hit-badge');
    if (freeHitEl) freeHitEl.classList.toggle('hidden', !sc.freeHitActive);

    const isTeamA = sc.battingTeam === m.teamA;
    $('batting-team-short').textContent = isTeamA ? m.teamAShort : sc.battingTeam ? m.teamBShort : m.teamAShort;
    $('batting-team-full').textContent = `${sc.battingTeam || m.teamA} batting • Loop #${m.matchNumber}`;
    $('score-main').textContent = `${sc.runs}/${sc.wickets}`;
    $('score-overs').textContent = `(${sc.overs})`;
    $('crr-val').textContent = sc.runRate;
    $('seq-val').textContent = String(state.lastSeq || sc.lastSeq || 0);

    if (sc.target != null) {
      $('target-pill').classList.remove('hidden');
      $('target-val').textContent = String(sc.target);
    } else {
      $('target-pill').classList.add('hidden');
    }

    if (sc.requiredRunRate != null) {
      $('rrr-pill').classList.remove('hidden');
      $('rrr-val').textContent = String(sc.requiredRunRate);
    } else {
      $('rrr-pill').classList.add('hidden');
    }

    if (sc.equation) {
      $('equation-text').textContent = sc.equation;
      $('equation-text').classList.remove('hidden');
    } else {
      $('equation-text').classList.add('hidden');
    }

    // Current over balls
    $('over-strip-label').textContent = `Over ${sc.currentOver + 1}`;
    const overBalls = sc.currentOverBalls || [];
    $('over-balls').innerHTML = overBalls.length
      ? overBalls
          .map((lbl) => `<span class="ball-chip ${ballChipClass(lbl)}">${escapeHtml(lbl)}</span>`)
          .join('')
      : '<span class="muted small">New over starting…</span>';

    // Active batters
    const activeBatters = sc.activeBatters || [];
    const strikerName = sc.lastBall ? sc.lastBall.batter : '';
    $('active-batters').innerHTML = activeBatters.length
      ? activeBatters
          .map(
            (b) => `
            <div class="crease-row">
              <span>${escapeHtml(b.name)}${b.name === strikerName ? '<span class="striker-dot">*</span>' : ''}</span>
              <strong>${b.runs} (${b.balls}) • ${b.strikeRate}</strong>
            </div>`
          )
          .join('')
      : '<div class="crease-row muted"><span>Waiting for batters…</span><span>—</span></div>';

    // Active bowler
    const bw = sc.activeBowler;
    $('active-bowler').innerHTML = bw
      ? `<div class="crease-row">
          <span>${escapeHtml(bw.name)}</span>
          <strong>${bw.overs} • ${bw.runs}-${bw.wickets} • ${bw.economy}</strong>
        </div>`
      : '<div class="crease-row muted"><span>Waiting for bowler…</span><span>—</span></div>';

    // Predict window
    const openOver = m.nextPredictableOver != null ? m.nextPredictableOver : Math.min(19, sc.currentOver + 1);
    $('predict-over-label').textContent = `Innings ${sc.innings} • Over ${openOver + 1}`;
    $('predict-lock-hint').textContent = `Locks before ball 1 of over ${openOver + 1}`;

    renderSummary(m.inningsSummary);
    renderFullScorecard();
  }

  function renderFullScorecard() {
    const container = $('full-scorecard-content');
    const sc = state.scorecard;
    if (!container || !sc || !sc.inningsStats) return;

    const blocks = [1, 2]
      .map((innNum) => {
        const inn = sc.inningsStats[innNum];
        if (!inn || inn.totalBallsRecorded === 0) return '';

        const batterRows = inn.batters
          .map(
            (b) => `
            <tr>
              <td><strong>${escapeHtml(b.name)}</strong>${b.out ? '' : '*'}<div class="small muted">${b.out ? escapeHtml(b.dismissal || 'out') : 'not out'}</div></td>
              <td class="num"><strong>${b.runs}</strong></td>
              <td class="num">${b.balls}</td>
              <td class="num">${b.fours}</td>
              <td class="num">${b.sixes}</td>
              <td class="num">${b.strikeRate}</td>
            </tr>`
          )
          .join('');

        const bowlerRows = inn.bowlers
          .map(
            (bw) => `
            <tr>
              <td><strong>${escapeHtml(bw.name)}</strong></td>
              <td class="num">${bw.overs}</td>
              <td class="num">${bw.runs}</td>
              <td class="num"><strong>${bw.wickets}</strong></td>
              <td class="num">${bw.economy}</td>
            </tr>`
          )
          .join('');

        return `
          <div class="innings-block">
            <div class="innings-title-row">
              <strong>Innings ${innNum} • ${escapeHtml(inn.battingTeam || 'Team')}</strong>
              <strong>${inn.runs}/${inn.wickets} (${inn.overs} ov)</strong>
            </div>
            <div class="table-wrap">
              <table class="sc-table" aria-label="Innings ${innNum} batting">
                <thead>
                  <tr><th>Batter</th><th class="num">R</th><th class="num">B</th><th class="num">4s</th><th class="num">6s</th><th class="num">SR</th></tr>
                </thead>
                <tbody>${batterRows}</tbody>
              </table>
            </div>
            <p class="sc-extras">Extras: <strong>${inn.extras}</strong> (wd ${inn.wides}, nb ${inn.noballs}) • CRR ${inn.runRate}</p>
            <div class="table-wrap">
              <table class="sc-table" aria-label="Innings ${innNum} bowling">
                <thead>
                  <tr><th>Bowler</th><th class="num">O</th><th class="num">R</th><th class="num">W</th><th class="num">Eco</th></tr>
                </thead>
                <tbody>${bowlerRows}</tbody>
              </table>
            </div>
          </div>`;
      })
      .filter(Boolean);

    container.innerHTML = blocks.length
      ? blocks.join('')
      : '<div class="state-box">No deliveries recorded yet for this match.</div>';
  }

  function renderSummary(summaryObj) {
    const card = $('summary-card');
    if (!summaryObj) {
      card.classList.add('hidden');
      return;
    }
    const latest = summaryObj[2]?.highlights?.length
      ? summaryObj[2]
      : summaryObj[1]?.highlights?.length
        ? summaryObj[1]
        : null;
    if (!latest) {
      card.classList.add('hidden');
      return;
    }
    $('summary-headline').textContent = latest.headline || 'Innings highlights';
    $('summary-highlights').innerHTML = latest.highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('');
    card.classList.remove('hidden');
  }

  function renderBallFeed() {
    const loading = $('feed-loading');
    const empty = $('feed-empty');
    const list = $('ball-feed');

    loading.classList.add('hidden');

    const activeMatchNumber = state.match ? state.match.matchNumber : null;
    const sorted = Array.from(state.balls.values())
      .filter((b) => activeMatchNumber == null || b.matchNumber == null || b.matchNumber === activeMatchNumber)
      .sort((a, b) => b.seq - a.seq);
    const filtered = sorted.filter((b) => {
      if (state.filter === 'wickets') return Boolean(b.wicket);
      if (state.filter === 'boundaries') return b.runsBat === 4 || b.runsBat === 6;
      return true;
    });

    if (filtered.length === 0) {
      empty.classList.remove('hidden');
      list.innerHTML = '';
      return;
    }

    empty.classList.add('hidden');
    list.innerHTML = filtered
      .slice(0, 60)
      .map((b) => {
        const badge =
          b.commentarySource === 'ai'
            ? '<span class="ai-badge">AI</span>'
            : '<span class="ai-badge subtle">Live</span>';
        return `
          <li class="ball-item">
            <div class="ball-left">
              <span class="ball-ov">${b.over}.${b.ballInOver}</span>
              <span class="ball-chip ${ballChipClass(b.eventLabel)}">${escapeHtml(b.eventLabel)}</span>
            </div>
            <div>
              <div class="ball-title">
                <strong>${escapeHtml(b.bowler)} to ${escapeHtml(b.batter)}</strong>
                ${badge}
              </div>
              <p class="ball-comm">${escapeHtml(b.commentary || 'Generating ball commentary…')}</p>
            </div>
          </li>`;
      })
      .join('');
  }

  function renderMyPredictions() {
    const empty = $('my-preds-empty');
    const list = $('my-preds-list');
    if (!state.user || state.myPredictions.length === 0) {
      empty.textContent = state.user
        ? 'No predictions placed in this match yet. Pick a bucket above!'
        : 'Sign in and pick a bucket to start earning points.';
      empty.classList.remove('hidden');
      list.innerHTML = '';
      return;
    }
    empty.classList.add('hidden');
    list.innerHTML = state.myPredictions
      .map((p) => {
        const cls = p.scored ? `pts-${p.points}` : 'pts-0';
        const status = p.scored
          ? `${p.actualRuns} runs (${p.actualBucket}) • +${p.points} pts`
          : 'Pending over completion';
        return `
          <li class="pred-item">
            <div>
              <strong>Inn ${p.innings} • Over ${p.over + 1}</strong>
              <div class="small muted">Picked <strong>${escapeHtml(p.bucket)}</strong> — ${escapeHtml(status)}</div>
            </div>
            <span class="pts-pill ${cls}">${p.scored ? `+${p.points}` : 'WAIT'}</span>
          </li>`;
      })
      .join('');
  }

  function renderLeaderboard() {
    const empty = $('lb-empty');
    const wrap = $('lb-table-wrap');
    const body = $('lb-body');

    if (!state.leaderboard.length) {
      empty.classList.remove('hidden');
      wrap.classList.add('hidden');
      return;
    }
    empty.classList.add('hidden');
    wrap.classList.remove('hidden');
    body.innerHTML = state.leaderboard
      .map((row) => {
        const medal = row.rank === 1 ? '🥇' : row.rank === 2 ? '🥈' : row.rank === 3 ? '🥉' : row.rank;
        return `
          <tr>
            <td>${medal}</td>
            <td>${escapeHtml(row.name)}</td>
            <td>${row.points}</td>
            <td>${row.exactHits}</td>
            <td>${row.closeHits}</td>
          </tr>`;
      })
      .join('');
  }

  function renderChat() {
    const list = $('chat-list');
    if (!state.chat.length) {
      list.innerHTML = '<li class="state-box">No messages yet. Start the cheer!</li>';
      return;
    }
    list.innerHTML = state.chat
      .map((m) => {
        const time = new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const roleCls = m.userRole === 'admin' ? 'is-admin' : '';
        return `
          <li class="chat-msg">
            <div class="chat-msg-head">
              <strong class="${roleCls}">${escapeHtml(m.userName)}${m.userRole === 'admin' ? ' ★' : ''}</strong>
              <span>${escapeHtml(time)}</span>
            </div>
            <p>${escapeHtml(m.text)}</p>
          </li>`;
      })
      .join('');
    list.scrollTop = list.scrollHeight;
  }

  let scorecardTimer = null;
  let scorecardInFlight = false;

  function scheduleScorecardFetch(delayMs = 200) {
    if (scorecardTimer) return;
    scorecardTimer = setTimeout(() => {
      scorecardTimer = null;
      if (!scorecardInFlight) fetchScorecard();
    }, delayMs);
  }

  async function fetchScorecard() {
    if (scorecardInFlight) return;
    scorecardInFlight = true;
    try {
      const res = await fetch(`/api/matches/${MATCH_ID}/scorecard`);
      if (!res.ok) return;
      const data = await res.json();
      state.match = data.match;
      state.scorecard = data.scorecard;
      renderScoreboard();
      renderBallFeed();
    } catch {
      // keep existing state during transient hiccup
    } finally {
      scorecardInFlight = false;
    }
  }

  async function fetchInitialBalls() {
    try {
      const res = await fetch(`/api/matches/${MATCH_ID}/balls?since=0`);
      if (!res.ok) throw new Error('Failed to load balls');
      const data = await res.json();
      for (const b of data.balls || []) {
        state.balls.set(b.seq, b);
        if (b.seq > state.lastSeq) state.lastSeq = b.seq;
      }
      renderBallFeed();
    } catch {
      $('feed-loading').textContent = 'Could not load deliveries right now. Retrying on reconnect…';
    }
  }

  async function fetchLeaderboard() {
    try {
      const res = await fetch(`/api/matches/${MATCH_ID}/leaderboard`);
      if (!res.ok) return;
      const data = await res.json();
      state.leaderboard = data.leaderboard || [];
      renderLeaderboard();
    } catch {
      // non-fatal
    }
  }

  async function fetchMyPredictions() {
    if (!state.token) {
      state.myPredictions = [];
      renderMyPredictions();
      return;
    }
    try {
      const res = await fetch(`/api/matches/${MATCH_ID}/predictions/me`, {
        headers: authHeaders(),
      });
      if (!res.ok) return;
      const data = await res.json();
      state.myPredictions = data.predictions || [];
      renderMyPredictions();
    } catch {
      // non-fatal
    }
  }

  async function fetchChat() {
    try {
      const res = await fetch(`/api/matches/${MATCH_ID}/chat`);
      if (!res.ok) return;
      const data = await res.json();
      state.chat = data.messages || [];
      renderChat();
    } catch {
      // non-fatal
    }
  }

  function connectWs() {
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws?matchId=${encodeURIComponent(MATCH_ID)}&since=${state.lastSeq}`;

    const ws = new WebSocket(url);
    state.ws = ws;

    ws.onopen = () => {
      state.reconnectAttempts = 0;
      updateConnectionStatus('live');
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (msg.type === 'ball') {
        state.balls.set(msg.seq, msg);
        if (msg.seq > state.lastSeq) state.lastSeq = msg.seq;
        $('seq-val').textContent = String(state.lastSeq);
        // Keep replay catch-up fast & zero-storm: batch DOM + scorecard until replay_complete!
        if (msg.replay) {
          return;
        }
        if (msg.liveScore) {
          $('score-main').textContent = `${msg.liveScore.runs}/${msg.liveScore.wickets}`;
          $('score-overs').textContent = `(${msg.liveScore.overs})`;
          $('crr-val').textContent = msg.liveScore.runRate;
          const freeHitEl = $('free-hit-badge');
          if (freeHitEl) freeHitEl.classList.toggle('hidden', !msg.liveScore.freeHit);
        }
        flashLastEvent(msg.eventLabel || '•');
        if (msg.wicket && wicketAlertsEnabled && 'Notification' in window && Notification.permission === 'granted') {
          new Notification('WICKET! — Krikbuzz Live', {
            body: `${msg.dismissedBatter || msg.batter} is ${msg.wicketType || 'out'} (b ${msg.bowler})`,
            icon: '/icon.svg',
          });
        }
        renderBallFeed();
        scheduleScorecardFetch(250);
      } else if (msg.type === 'replay_complete') {
        renderBallFeed();
        scheduleScorecardFetch(50);
      } else if (msg.type === 'commentary') {
        const existing = state.balls.get(msg.seq);
        if (existing) {
          existing.commentary = msg.commentary;
          existing.commentarySource = msg.source;
          renderBallFeed();
        }
      } else if (msg.type === 'chat') {
        if (!state.chat.some((c) => c.id === msg.id)) {
          state.chat.push(msg);
          if (state.chat.length > 80) state.chat.shift();
          renderChat();
        }
      } else if (msg.type === 'leaderboard') {
        state.leaderboard = msg.leaderboard || [];
        renderLeaderboard();
        fetchMyPredictions();
      } else if (msg.type === 'innings_summary') {
        if (state.match) {
          state.match.inningsSummary = {
            ...(state.match.inningsSummary || {}),
            [msg.innings]: msg.summary,
          };
          renderSummary(state.match.inningsSummary);
        }
      } else if (msg.type === 'innings_change' || msg.type === 'match_reset') {
        if (msg.type === 'match_reset' && msg.matchNumber != null) {
          for (const [k, v] of state.balls.entries()) {
            if (v.matchNumber != null && v.matchNumber < msg.matchNumber) {
              state.balls.delete(k);
            }
          }
        }
        scheduleScorecardFetch(100);
        fetchLeaderboard();
        fetchMyPredictions();
      }
    };

    ws.onerror = () => {
      updateConnectionStatus('reconnecting');
    };

    ws.onclose = () => {
      state.reconnectAttempts += 1;
      const delay = Math.min(8000, 1000 * Math.pow(1.4, state.reconnectAttempts - 1));
      updateConnectionStatus(
        'reconnecting',
        `Disconnected — reconnecting in ${(delay / 1000).toFixed(1)}s and replaying from seq ${state.lastSeq}…`
      );
      state.reconnectTimer = setTimeout(connectWs, delay);
    };
  }

  // Tabs (with keyboard ArrowLeft/ArrowRight navigation)
  const tabBtns = Array.from(document.querySelectorAll('.tab-btn'));
  function activateTab(tabName) {
    for (const btn of tabBtns) {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
      const panel = $(`panel-${btn.dataset.tab}`);
      if (panel) panel.classList.toggle('hidden', !active);
    }
    if (tabName === 'leaderboard') fetchLeaderboard();
    if (tabName === 'predict') fetchMyPredictions();
  }

  tabBtns.forEach((btn, idx) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        const next = tabBtns[(idx + 1) % tabBtns.length];
        next.focus();
        activateTab(next.dataset.tab);
      } else if (e.key === 'ArrowLeft') {
        const prev = tabBtns[(idx - 1 + tabBtns.length) % tabBtns.length];
        prev.focus();
        activateTab(prev.dataset.tab);
      }
    });
  });

  // Commentary Filters
  document.querySelectorAll('[data-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('[data-filter]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.filter = chip.dataset.filter;
      renderBallFeed();
    });
  });

  // Auth Modal
  function openAuthModal(mode = 'login') {
    state.authMode = mode;
    $('auth-modal').classList.remove('hidden');
    $('auth-tab-login').classList.toggle('active', mode === 'login');
    $('auth-tab-signup').classList.toggle('active', mode === 'signup');
    $('auth-tab-login').setAttribute('aria-selected', String(mode === 'login'));
    $('auth-tab-signup').setAttribute('aria-selected', String(mode === 'signup'));
    $('auth-name-group').classList.toggle('hidden', mode !== 'signup');
    $('auth-modal-title').textContent = mode === 'login' ? 'Log in to Krikbuzz Live' : 'Create Fan Account';
    $('auth-submit-btn').textContent = mode === 'login' ? 'Log in' : 'Sign up';
    setFeedback($('auth-error'), '');
    $('auth-email').focus();
  }

  function closeAuthModal() {
    $('auth-modal').classList.add('hidden');
  }

  $('auth-btn').addEventListener('click', () => {
    if (state.user) {
      state.token = '';
      state.user = null;
      localStorage.removeItem(STORAGE_TOKEN_KEY);
      localStorage.removeItem(STORAGE_USER_KEY);
      updateAuthUi();
      renderMyPredictions();
    } else {
      openAuthModal('login');
    }
  });
  $('predict-login-link').addEventListener('click', () => openAuthModal('login'));
  $('auth-close-btn').addEventListener('click', closeAuthModal);
  $('auth-modal').addEventListener('click', (e) => {
    if (e.target === $('auth-modal')) closeAuthModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('auth-modal').classList.contains('hidden')) {
      closeAuthModal();
    }
  });
  $('auth-tab-login').addEventListener('click', () => openAuthModal('login'));
  $('auth-tab-signup').addEventListener('click', () => openAuthModal('signup'));

  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('auth-email').value.trim();
    const password = $('auth-password').value;
    const name = $('auth-name').value.trim();
    const endpoint = state.authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
    const body = state.authMode === 'signup' ? { email, password, name } : { email, password };

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback($('auth-error'), data.error || 'Authentication failed.', true);
        return;
      }
      state.token = data.token;
      state.user = data.user;
      localStorage.setItem(STORAGE_TOKEN_KEY, state.token);
      localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(state.user));
      updateAuthUi();
      closeAuthModal();
      $('auth-form').reset();
      fetchMyPredictions();
    } catch {
      setFeedback($('auth-error'), 'Network error. Please try again.', true);
    }
  });

  // Admin Simulate Buttons
  async function triggerSimulate(count) {
    try {
      const res = await fetch(`/api/matches/${MATCH_ID}/simulate`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ count }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || 'Simulation failed');
      }
    } catch {
      alert('Network error while simulating delivery.');
    }
  }
  $('sim-1-btn').addEventListener('click', () => triggerSimulate(1));
  $('sim-6-btn').addEventListener('click', () => triggerSimulate(6));

  // Predictions
  document.querySelectorAll('.bucket-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.user) {
        openAuthModal('login');
        return;
      }
      if (!state.match || !state.scorecard) return;
      const bucket = btn.dataset.bucket;
      const innings = state.scorecard.innings;
      const over =
        state.match.nextPredictableOver != null
          ? state.match.nextPredictableOver
          : Math.min(19, state.scorecard.currentOver + 1);

      setFeedback($('predict-feedback'), 'Locking prediction…');
      try {
        const res = await fetch(`/api/matches/${MATCH_ID}/predictions`, {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ innings, over, bucket }),
        });
        const data = await res.json();
        if (!res.ok) {
          setFeedback($('predict-feedback'), data.error || 'Could not submit prediction.', true);
          return;
        }
        setFeedback($('predict-feedback'), `Locked "${bucket}" for Innings ${innings}, Over ${over + 1}!`);
        fetchMyPredictions();
        fetchLeaderboard();
      } catch {
        setFeedback($('predict-feedback'), 'Network error. Please retry.', true);
      }
    });
  });

  $('refresh-lb-btn').addEventListener('click', fetchLeaderboard);

  // Fan Chat
  $('chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) {
      openAuthModal('login');
      return;
    }
    const text = $('chat-input').value.trim();
    if (!text) return;

    setFeedback($('chat-feedback'), '');
    $('chat-send-btn').disabled = true;
    try {
      const res = await fetch(`/api/matches/${MATCH_ID}/chat`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback($('chat-feedback'), data.error || 'Message could not be sent.', true);
        return;
      }
      $('chat-input').value = '';
    } catch {
      setFeedback($('chat-feedback'), 'Network error sending message.', true);
    } finally {
      $('chat-send-btn').disabled = false;
    }
  });

  // Ask the Match
  async function submitAsk(questionText) {
    const q = questionText.trim();
    if (!q) return;
    $('ask-error').classList.add('hidden');
    $('ask-result').classList.remove('hidden');
    $('ask-intent').textContent = 'checking…';
    $('ask-source').textContent = '';
    $('ask-answer').textContent = 'Computing answer from live ball records…';

    try {
      const res = await fetch(`/api/matches/${MATCH_ID}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q }),
      });
      const data = await res.json();
      if (!res.ok) {
        $('ask-result').classList.add('hidden');
        setFeedback($('ask-error'), data.error || 'Could not answer question.', true);
        return;
      }
      $('ask-intent').textContent = data.intent || 'answer';
      $('ask-source').textContent = data.source ? `via ${data.source}` : '';
      $('ask-answer').textContent = data.answer;
    } catch {
      $('ask-result').classList.add('hidden');
      setFeedback($('ask-error'), 'Network error while asking the match.', true);
    }
  }

  $('ask-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitAsk($('ask-input').value);
  });

  document.querySelectorAll('.ask-suggestion').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('ask-input').value = chip.textContent;
      submitAsk(chip.textContent);
    });
  });

  // Voice Input for Ask the Match (Web Speech API)
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const voiceBtn = $('voice-btn');
  const voiceStatus = $('voice-status');
  if (!SpeechRecognition) {
    voiceBtn.title = 'Voice input not supported in this browser';
    voiceBtn.disabled = true;
    voiceBtn.style.opacity = '0.45';
  } else {
    let recognition = null;
    voiceBtn.addEventListener('click', () => {
      if (recognition) {
        recognition.stop();
        return;
      }
      recognition = new SpeechRecognition();
      recognition.lang = 'en-IN';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      voiceBtn.classList.add('recording');
      voiceStatus.textContent = 'Listening… ask your match question.';
      voiceStatus.classList.remove('hidden');

      recognition.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript || '';
        if (transcript) {
          $('ask-input').value = transcript;
          voiceStatus.textContent = `Heard: "${transcript}"`;
          submitAsk(transcript);
        }
      };
      recognition.onerror = (ev) => {
        if (ev?.error === 'not-allowed' || ev?.error === 'service-not-allowed') {
          voiceStatus.textContent = 'Microphone permission denied. Allow mic access in browser settings or type your question.';
        } else if (ev?.error === 'no-speech') {
          voiceStatus.textContent = 'No speech detected. Tap the mic and try again.';
        } else {
          voiceStatus.textContent = 'Could not hear clearly. Please try again or type your question.';
        }
      };
      recognition.onend = () => {
        voiceBtn.classList.remove('recording');
        recognition = null;
      };
      recognition.start();
    });
  }

  // Wicket Notifications (supports genuine VAPID Web Push + in-page fallback)
  let wicketAlertsEnabled = localStorage.getItem('krikbuzz_notify') === '1';
  let swRegistration = null;
  const notifyBtn = $('notify-btn');

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = window.atob(base64);
    return Uint8Array.from([...raw].map((ch) => ch.charCodeAt(0)));
  }

  function syncNotifyBtn() {
    if (!notifyBtn) return;
    notifyBtn.textContent = wicketAlertsEnabled ? '🔔 On' : '🔕';
    notifyBtn.setAttribute('aria-pressed', String(wicketAlertsEnabled));
  }

  async function tryEnableWebPush() {
    if (!swRegistration || !swRegistration.pushManager) return false;
    try {
      const keyRes = await fetch('/api/push/vapid-public-key');
      if (!keyRes.ok) return false;
      const { enabled, publicKey } = await keyRes.json();
      if (!enabled || !publicKey) return false;

      const sub = await swRegistration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
      await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matchId: MATCH_ID, subscription: sub }),
      });
      return true;
    } catch {
      return false;
    }
  }

  async function tryDisableWebPush() {
    if (!swRegistration || !swRegistration.pushManager) return;
    try {
      const existing = await swRegistration.pushManager.getSubscription();
      if (!existing) return;
      await fetch('/api/push/unsubscribe', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: existing.endpoint }),
      });
      await existing.unsubscribe();
    } catch {
      // non-fatal
    }
  }

  if (notifyBtn) {
    syncNotifyBtn();
    notifyBtn.addEventListener('click', async () => {
      if (!('Notification' in window)) {
        alert('Browser notifications are not supported on this device.');
        return;
      }
      if (wicketAlertsEnabled) {
        wicketAlertsEnabled = false;
        localStorage.setItem('krikbuzz_notify', '0');
        await tryDisableWebPush();
        syncNotifyBtn();
        return;
      }
      const perm = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
      if (perm === 'granted') {
        wicketAlertsEnabled = true;
        localStorage.setItem('krikbuzz_notify', '1');
        await tryEnableWebPush();
      }
      syncNotifyBtn();
    });
  }

  // Offline / Online recovery listeners
  window.addEventListener('offline', () => {
    updateConnectionStatus('error', 'You are offline — showing cached scorecard and balls.');
  });
  window.addEventListener('online', () => {
    updateConnectionStatus('reconnecting', `Back online — replaying missed balls from seq ${state.lastSeq}…`);
    fetchScorecard();
    if (!state.ws || state.ws.readyState !== 1) connectWs();
  });

  // Offline PWA Service Worker (Bonus)
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js')
        .then((reg) => {
          swRegistration = reg;
        })
        .catch(() => {});
    });
  }

  // Boot
  async function boot() {
    updateAuthUi();
    await Promise.all([fetchScorecard(), fetchInitialBalls(), fetchLeaderboard(), fetchChat(), fetchMyPredictions()]);
    connectWs();
  }

  boot();
})();
