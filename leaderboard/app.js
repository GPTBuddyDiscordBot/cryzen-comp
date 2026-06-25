/* ============================================================
   Cryzen Comp — Leaderboard app.js
   Fetches data from the Cryzen Comp backend (REST + WebSocket)
   and renders the leaderboard, rank ladder, recent activity feed,
   and player profile modal.
   ============================================================ */

// ---- Config ---------------------------------------------------------------
// SERVER_URL is auto-detected from the current host when the leaderboard is
// served by the backend itself (e.g. https://your-app.onrender.com/leaderboard/).
// Override locally by setting localStorage.cryzenComp_server.
const SERVER_URL = (function () {
  if (localStorage.cryzenComp_server) return localStorage.cryzenComp_server.replace(/\/+$/, '');
  // If we're being served from /leaderboard/, the API is one level up.
  if (location.pathname.indexOf('/leaderboard') !== -1) {
    return location.origin;
  }
  // Default fallback (local dev)
  return 'http://localhost:3000';
})();
const WS_URL = SERVER_URL.replace(/^http/, 'ws') + '/ws';

// ---- Rank palette (mirror of server ranks.js) -----------------------------
const RANKS = [
  { id:'bronze_3', tier:'Bronze', division:3, minPoints:0,     color:'#cd7f32' },
  { id:'bronze_2', tier:'Bronze', division:2, minPoints:150,   color:'#cd7f32' },
  { id:'bronze_1', tier:'Bronze', division:1, minPoints:350,   color:'#cd7f32' },
  { id:'silver_3', tier:'Silver', division:3, minPoints:650,   color:'#c0c0c0' },
  { id:'silver_2', tier:'Silver', division:2, minPoints:1050,  color:'#c0c0c0' },
  { id:'silver_1', tier:'Silver', division:1, minPoints:1550,  color:'#c0c0c0' },
  { id:'gold_3',   tier:'Gold',   division:3, minPoints:2200,  color:'#ffd700' },
  { id:'gold_2',   tier:'Gold',   division:2, minPoints:3000,  color:'#ffd700' },
  { id:'gold_1',   tier:'Gold',   division:1, minPoints:4000,  color:'#ffd700' },
  { id:'champ_3',  tier:'Champ',  division:3, minPoints:5500,  color:'#9b59b6' },
  { id:'champ_2',  tier:'Champ',  division:2, minPoints:7500,  color:'#9b59b6' },
  { id:'champ_1',  tier:'Champ',  division:1, minPoints:10000, color:'#9b59b6' },
];

function rankForPoints(pts) {
  let r = RANKS[0];
  for (const x of RANKS) if (pts >= x.minPoints) r = x;
  return r;
}
function nextRank(rankId) {
  const i = RANKS.findIndex(r => r.id === rankId);
  if (i === -1 || i === RANKS.length - 1) return null;
  return RANKS[i + 1];
}
function rankProgress(pts) {
  const current = rankForPoints(pts);
  const next = nextRank(current.id);
  const into = pts - current.minPoints;
  const span = next ? next.minPoints - current.minPoints : 0;
  const needed = next ? next.minPoints - pts : 0;
  const pct = next ? Math.min(100, Math.round((into / span) * 100)) : 100;
  return { current, next, into, needed, pct };
}

// ---- Utilities ------------------------------------------------------------
function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstChild;
}
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function timeAgo(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return s + 's ago';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  const d = Math.floor(h / 24);
  if (d < 30) return d + 'd ago';
  return new Date(ts).toLocaleDateString();
}
function initials(name) {
  const parts = (name || '?').trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

// ---- State ----------------------------------------------------------------
const state = {
  leaderboard: [],
  season: null,
  events: [],
  stats: { players: 0, matches: 0, kills: 0, top: null },
  searchQuery: '',
};

// ---- Renderers ------------------------------------------------------------
function renderLadder() {
  const grid = document.getElementById('ladder-grid');
  grid.innerHTML = RANKS.map(r => `
    <div class="rank-tile" style="color:${r.color}">
      <div class="badge" style="color:${r.color}">${r.tier[0]}</div>
      <div class="tier">${r.tier}</div>
      <div class="div">${r.division}</div>
      <div class="pts">${r.minPoints.toLocaleString()} pts</div>
    </div>
  `).join('');
}

function renderHeroStats() {
  document.getElementById('stat-players').textContent = state.stats.players.toLocaleString();
  document.getElementById('stat-matches').textContent = state.stats.matches.toLocaleString();
  document.getElementById('stat-kills').textContent = state.stats.kills.toLocaleString();
  const top = state.stats.top;
  document.getElementById('stat-top').innerHTML = top
    ? `<span style="color:${top.color}">${top.tier} ${top.division}</span>`
    : '—';
}

function renderLeaderboard() {
  const body = document.getElementById('lb-body');
  const q = state.searchQuery.toLowerCase();
  const rows = state.leaderboard.filter(p => !q || (p.name || '').toLowerCase().indexOf(q) !== -1);

  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="9" class="empty">${state.leaderboard.length ? 'No players match your search' : 'No players yet — be the first!'}</td></tr>`;
    return;
  }

  body.innerHTML = rows.map((p, i) => {
    const rank = rankForPoints(p.seasonPoints);
    const kd = (p.matches > 0 && p.deaths != null && p.deaths > 0) ? (p.kills / p.deaths).toFixed(2) : p.kills.toFixed(2);
    const topClass = i < 3 ? ` top${i+1}` : '';
    return `
      <tr class="${topClass}" data-player-id="${escapeHtml(p.id)}">
        <td class="rank-col">${i + 1}</td>
        <td>
          <div class="player-cell">
            <div class="player-avatar">${escapeHtml(initials(p.name))}</div>
            <span class="player-name">${escapeHtml(p.name)}</span>
          </div>
        </td>
        <td>
          <span class="rank-chip" style="color:${rank.color}">
            <span class="dot"></span>${rank.tier} ${rank.division}
          </span>
        </td>
        <td class="num">${p.seasonPoints.toLocaleString()}</td>
        <td class="num">${p.kills.toLocaleString()}</td>
        <td class="num">${p.headshots.toLocaleString()}</td>
        <td class="num">${p.wins.toLocaleString()}</td>
        <td class="num">${p.matches.toLocaleString()}</td>
        <td class="num">${kd}</td>
      </tr>
    `;
  }).join('');

  // Bind row clicks -> open profile
  body.querySelectorAll('tr[data-player-id]').forEach(tr => {
    tr.addEventListener('click', () => openProfile(tr.dataset.playerId));
  });
}

function renderEvents() {
  const list = document.getElementById('events-list');
  if (!state.events.length) {
    list.innerHTML = `<li class="empty">No events yet</li>`;
    return;
  }
  list.innerHTML = state.events.slice(0, 30).map(e => {
    const pts = e.pointsAwarded != null ? e.pointsAwarded : e.points;
    const ptsClass = pts > 0 ? '' : 'zero';
    const ptsLabel = pts > 0 ? `+${pts}` : '0';
    let label = e.eventType;
    if (e.eventType === 'kill' && e.isHeadshot) label = 'headshot kill';
    else if (e.eventType === 'kill') label = 'kill';
    else if (e.eventType === 'win') label = 'match win';
    else if (e.eventType === 'mvp') label = 'MVP';
    else if (e.eventType === 'assist') label = 'assist';
    else if (e.eventType === 'match') label = 'match played';
    return `
      <li>
        <div class="ev-line">
          <span class="ev-points ${ptsClass}">${ptsLabel}</span>
          <span class="ev-type">${escapeHtml(e.playerName)}</span>
        </div>
        <div class="ev-meta">${escapeHtml(label)}</div>
        <div class="ev-time">${timeAgo(e.timestamp)}</div>
      </li>
    `;
  }).join('');
}

function renderSeasonPill() {
  const pill = document.getElementById('season-pill');
  if (!state.season) { pill.hidden = true; return; }
  pill.hidden = false;
  document.getElementById('season-name').textContent = state.season.name;
  if (state.season.endsAt) {
    const days = Math.max(0, Math.ceil((state.season.endsAt - Date.now()) / 86400000));
    document.getElementById('season-ends').textContent = `${days}d left`;
  } else {
    document.getElementById('season-ends').textContent = 'ongoing';
  }
}

function setOnline(online) {
  const pill = document.getElementById('server-status');
  pill.classList.toggle('online', online);
  pill.querySelector('.lbl').textContent = online ? 'Online' : 'Offline';
}

// ---- Data fetching --------------------------------------------------------
async function api(path) {
  try {
    const r = await fetch(SERVER_URL + path, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (e) {
    console.warn('[Cryzen Comp] API error for', path, e.message);
    return null;
  }
}

async function refreshLeaderboard() {
  const data = await api('/api/leaderboard?limit=100');
  if (!data) { setOnline(false); return; }
  setOnline(true);
  state.leaderboard = data.leaderboard || [];
  state.season = data.season || state.season;

  // Compute hero stats from leaderboard (top 100 is a sample, but close enough)
  let totalKills = 0, totalMatches = 0;
  for (const p of state.leaderboard) {
    totalKills += p.kills || 0;
    totalMatches += p.matches || 0;
  }
  // Better: fetch total player count from /api/season? We'll approximate from leaderboard size.
  state.stats.players = state.leaderboard.length;
  state.stats.matches = totalMatches;
  state.stats.kills = totalKills;
  if (state.leaderboard[0]) {
    state.stats.top = rankForPoints(state.leaderboard[0].seasonPoints);
  }

  renderLeaderboard();
  renderHeroStats();
  renderSeasonPill();
}

async function refreshEvents() {
  const data = await api('/api/events?limit=30');
  if (!data) return;
  state.events = data.events || [];
  renderEvents();
}

// ---- Profile modal --------------------------------------------------------
async function openProfile(playerId) {
  const backdrop = document.getElementById('profile-backdrop');
  const content = document.getElementById('profile-content');
  backdrop.hidden = false;
  content.innerHTML = `<div style="text-align:center;padding:40px;color:var(--text-dim)">Loading profile…</div>`;

  const [profileRes, historyRes] = await Promise.all([
    api('/api/player/' + encodeURIComponent(playerId)),
    api('/api/player/' + encodeURIComponent(playerId) + '/history?limit=20'),
  ]);

  if (!profileRes) {
    content.innerHTML = `<div style="text-align:center;padding:40px;color:var(--bad)">Failed to load profile</div>`;
    return;
  }

  const p = profileRes.player;
  const rp = profileRes.rankProgress;
  const history = (historyRes && historyRes.history) || [];

  content.innerHTML = `
    <div class="profile-head">
      <div class="profile-avatar">${escapeHtml(initials(p.name))}</div>
      <div>
        <h2>${escapeHtml(p.name)}</h2>
        <div class="joined">Joined ${new Date(p.createdAt).toLocaleDateString()} · Last seen ${timeAgo(p.lastSeen)}</div>
        <span class="profile-rank-chip" style="color:${rp.current.color}">
          <span class="dot" style="width:8px;height:8px;border-radius:50%;background:currentColor;display:inline-block"></span>
          ${rp.current.tier} ${rp.current.division} · ${p.seasonPoints.toLocaleString()} pts
        </span>
      </div>
    </div>

    <div class="profile-progress">
      <div class="head">
        <span>${rp.current.tier} ${rp.current.division}</span>
        <span>${rp.next ? rp.next.tier + ' ' + rp.next.division + ' in ' + rp.needed + ' pts' : 'Max rank'}</span>
      </div>
      <div class="bar"><div style="width:${rp.pct}%"></div></div>
    </div>

    <div class="profile-stats">
      <div class="profile-stat">
        <div class="lbl">Season Points</div>
        <div class="val">${p.seasonPoints.toLocaleString()}</div>
        <div class="sub">${p.careerPoints.toLocaleString()} career</div>
      </div>
      <div class="profile-stat">
        <div class="lbl">Kills</div>
        <div class="val">${p.kills.toLocaleString()}</div>
        <div class="sub">${p.careerKills.toLocaleString()} career</div>
      </div>
      <div class="profile-stat">
        <div class="lbl">Headshots</div>
        <div class="val">${p.headshots.toLocaleString()}</div>
        <div class="sub">${p.hsPercent}% of kills</div>
      </div>
      <div class="profile-stat">
        <div class="lbl">Wins</div>
        <div class="val">${p.wins.toLocaleString()}</div>
        <div class="sub">${p.winRate}% win rate</div>
      </div>
      <div class="profile-stat">
        <div class="lbl">K/D Ratio</div>
        <div class="val">${p.kd}</div>
        <div class="sub">${p.matches} matches</div>
      </div>
      <div class="profile-stat">
        <div class="lbl">MVPs</div>
        <div class="val">${p.mvps.toLocaleString()}</div>
        <div class="sub">${p.careerWins} career wins</div>
      </div>
    </div>

    <div class="profile-history">
      <h3>Match History</h3>
      <ul class="history-list">
        ${history.length ? history.map(m => `
          <li>
            <span class="history-result ${m.result}">${m.result}</span>
            <span class="history-stats">${m.kills}K / ${m.deaths}D / ${m.assists}A${m.headshots ? ' · ' + m.headshots + ' HS' : ''}${m.mvp ? ' · MVP' : ''}</span>
            <span class="history-points">+${m.points}</span>
            <span class="history-time">${timeAgo(m.timestamp)}</span>
          </li>
        `).join('') : '<li class="empty">No matches played yet</li>'}
      </ul>
    </div>
  `;
}

document.getElementById('profile-close').addEventListener('click', () => {
  document.getElementById('profile-backdrop').hidden = true;
});
document.getElementById('profile-backdrop').addEventListener('click', (e) => {
  if (e.target.id === 'profile-backdrop') {
    document.getElementById('profile-backdrop').hidden = true;
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.getElementById('profile-backdrop').hidden = true;
});

// ---- Search ---------------------------------------------------------------
document.getElementById('search-input').addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderLeaderboard();
});

// ---- Footer links ---------------------------------------------------------
document.getElementById('footer-api').addEventListener('click', (e) => {
  e.preventDefault();
  window.open(SERVER_URL + '/', '_blank');
});
document.getElementById('footer-source').addEventListener('click', (e) => {
  e.preventDefault();
  alert('Cryzen Comp is open source — drop the server/ folder into a GitHub repo and deploy to Render.com');
});

// ---- WebSocket for live updates ------------------------------------------
let ws = null;
function connectWS() {
  try {
    ws = new WebSocket(WS_URL);
    ws.addEventListener('open', () => setOnline(true));
    ws.addEventListener('message', (e) => {
      let msg; try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === 'leaderboard') {
        state.leaderboard = msg.leaderboard || [];
        state.season = msg.season || state.season;
        let totalKills = 0, totalMatches = 0;
        for (const p of state.leaderboard) {
          totalKills += p.kills || 0;
          totalMatches += p.matches || 0;
        }
        state.stats.players = state.leaderboard.length;
        state.stats.matches = totalMatches;
        state.stats.kills = totalKills;
        if (state.leaderboard[0]) state.stats.top = rankForPoints(state.leaderboard[0].seasonPoints);
        renderLeaderboard();
        renderHeroStats();
        renderSeasonPill();
        refreshEvents(); // pull fresh events too
      } else if (msg.type === 'season') {
        state.season = msg.season;
        renderSeasonPill();
        toast('New season started: ' + msg.season.name);
      }
    });
    ws.addEventListener('close', () => {
      setOnline(false);
      setTimeout(connectWS, 3000);
    });
  } catch (e) {
    setTimeout(connectWS, 3000);
  }
}

function toast(text) {
  const t = document.createElement('div');
  t.textContent = text;
  t.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);padding:10px 18px;border-radius:8px;background:rgba(15,22,36,0.95);border:1px solid var(--accent);color:var(--text);font-size:13px;font-weight:600;z-index:200;box-shadow:0 8px 24px rgba(0,0,0,0.4);animation:fade-in .2s ease';
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

// ---- Boot -----------------------------------------------------------------
renderLadder();
refreshLeaderboard();
refreshEvents();
connectWS();

// Periodic refresh as a fallback if WS drops
setInterval(() => {
  if (!ws || ws.readyState !== 1) refreshLeaderboard();
}, 30000);

console.log('[Cryzen Comp] Leaderboard loaded. Server:', SERVER_URL);
