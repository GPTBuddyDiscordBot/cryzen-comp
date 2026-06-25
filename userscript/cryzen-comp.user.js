// ==UserScript==
// @name         Cryzen Comp - Competitive Ranking Mod
// @namespace    https://cryzen-comp.local/
// @version      1.0.0
// @description  Adds a competitive ranking system to cryzen.io. Tracks kills, headshots, wins and ranks you across Bronze/Silver/Gold/Champ tiers. Connects to a WSS backend that powers a global leaderboard.
// @author       Cryzen Comp
// @match        https://cryzen.io/*
// @match        https://www.cryzen.io/*
// @match        https://play.cryzen.io/*
// @icon         https://cryzen.io/favicon.ico
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @run-at       document-idle
// @connect      *.onrender.com
// @connect      localhost
// @connect      127.0.0.1
// ==/UserScript==

/* global GM_getValue, GM_setValue, GM_addStyle */

(function () {
  'use strict';

  // ===========================================================================
  // CONFIG - edit SERVER_URL after deploying to Render.com
  // ===========================================================================
  const SERVER_URL = (GM_getValue('cryzenComp_serverUrl') || 'http://localhost:3000').replace(/\/+$/, '');
  const WS_URL     = SERVER_URL.replace(/^http/, 'ws') + '/ws';

  // ===========================================================================
  // Player identity - persisted in GM storage
  // ===========================================================================
  let playerId = GM_getValue('cryzenComp_playerId');
  if (!playerId) {
    playerId = 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    GM_setValue('cryzenComp_playerId', playerId);
  }
  let playerName = GM_getValue('cryzenComp_playerName') || '';

  // ===========================================================================
  // State
  // ===========================================================================
  const state = {
    connected: false,
    socket: null,
    reconnectTimer: null,
    player: null,
    rankProgress: null,
    leaderboard: [],
    season: null,
    // Per-match accumulators - cleared when a new match starts
    currentMatch: {
      active: false,
      startedAt: 0,
      kills: 0,
      headshots: 0,
      deaths: 0,
      assists: 0,
      mvp: false,
      mapName: null,
      events: [],
    },
    // Notification queue
    toasts: [],
  };

  // ===========================================================================
  // CSS - styled to match a clean competitive FPS overlay
  // ===========================================================================
  GM_addStyle(`
    #cc-root {
      position: fixed; top: 0; left: 0; right: 0; bottom: 0;
      pointer-events: none; z-index: 99999;
      font-family: 'Segoe UI', 'Inter', system-ui, sans-serif;
      color: #e8eef5;
    }
    #cc-hud {
      position: absolute; top: 12px; right: 12px;
      pointer-events: auto;
      width: 260px;
      background: rgba(15, 22, 36, 0.92);
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.4);
      backdrop-filter: blur(8px);
      overflow: hidden;
      transition: transform .2s ease;
    }
    #cc-hud.collapsed { transform: translateX(220px); }
    #cc-hud-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 8px 12px; cursor: pointer;
      background: linear-gradient(90deg, rgba(120,90,255,0.25), rgba(120,90,255,0));
      font-size: 12px; font-weight: 700; letter-spacing: 0.5px;
    }
    #cc-hud-header .dot {
      display: inline-block; width: 8px; height: 8px; border-radius: 50%;
      background: #f04; margin-right: 6px; box-shadow: 0 0 8px currentColor;
    }
    #cc-hud-header .dot.connected { background: #2ee68a; }
    #cc-hud-body { padding: 10px 12px 12px; font-size: 12px; }
    .cc-row { display: flex; justify-content: space-between; padding: 2px 0; }
    .cc-row .k { color: #9aa7bd; }
    .cc-row .v { font-weight: 700; }
    .cc-rank-badge {
      display: inline-block; padding: 2px 8px; border-radius: 4px;
      font-weight: 800; font-size: 11px; letter-spacing: 0.5px;
      margin-right: 6px;
    }
    .cc-progress {
      height: 6px; background: rgba(255,255,255,0.1); border-radius: 3px;
      margin-top: 6px; overflow: hidden;
    }
    .cc-progress > div {
      height: 100%; background: linear-gradient(90deg, #7c5cff, #4ad6ff);
      transition: width .4s ease;
    }
    .cc-actions { margin-top: 8px; display: flex; gap: 6px; flex-wrap: wrap; }
    .cc-btn {
      flex: 1; min-width: 0;
      background: rgba(124,92,255,0.2); border: 1px solid rgba(124,92,255,0.5);
      color: #d6d0ff; padding: 4px 8px; border-radius: 6px;
      font-size: 11px; cursor: pointer; transition: all .15s ease;
    }
    .cc-btn:hover { background: rgba(124,92,255,0.45); color: #fff; }
    .cc-btn.danger { background: rgba(240,60,80,0.2); border-color: rgba(240,60,80,0.5); color: #ffb4be; }
    .cc-btn.danger:hover { background: rgba(240,60,80,0.45); }
    .cc-match {
      margin-top: 8px; padding: 6px 8px; border-radius: 6px;
      background: rgba(255,255,255,0.04); font-size: 11px;
    }
    .cc-section { margin-top: 8px; padding-top: 6px; border-top: 1px dashed rgba(255,255,255,0.1); }

    #cc-modal-backdrop {
      position: absolute; inset: 0; background: rgba(0,0,0,0.6);
      pointer-events: auto; display: none; align-items: center; justify-content: center;
    }
    #cc-modal-backdrop.show { display: flex; }
    #cc-modal {
      width: 360px; background: #0f1624; border: 1px solid rgba(255,255,255,0.1);
      border-radius: 12px; padding: 18px; box-shadow: 0 16px 40px rgba(0,0,0,0.6);
    }
    #cc-modal h2 {
      margin: 0 0 4px; font-size: 18px;
      background: linear-gradient(90deg, #7c5cff, #4ad6ff);
      -webkit-background-clip: text; background-clip: text; color: transparent;
    }
    #cc-modal p { margin: 0 0 12px; color: #9aa7bd; font-size: 12px; }
    #cc-modal label { display: block; margin: 8px 0 4px; font-size: 11px; color: #9aa7bd; }
    #cc-modal input {
      width: 100%; box-sizing: border-box;
      background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1);
      color: #fff; padding: 8px 10px; border-radius: 6px; font-size: 13px;
    }
    #cc-modal .modal-actions { display: flex; gap: 8px; margin-top: 14px; }
    #cc-modal .modal-actions button { flex: 1; padding: 8px; border-radius: 6px; cursor: pointer; font-weight: 700; }
    #cc-modal .modal-actions .primary {
      background: linear-gradient(90deg, #7c5cff, #4ad6ff); border: 0; color: #fff;
    }
    #cc-modal .modal-actions .secondary {
      background: transparent; border: 1px solid rgba(255,255,255,0.2); color: #cfd6e4;
    }

    #cc-toasts {
      position: absolute; top: 12px; left: 50%; transform: translateX(-50%);
      display: flex; flex-direction: column; gap: 6px; align-items: center;
      pointer-events: none;
    }
    .cc-toast {
      padding: 8px 14px; border-radius: 8px;
      background: rgba(15, 22, 36, 0.92); border: 1px solid rgba(255,255,255,0.1);
      font-size: 13px; font-weight: 600;
      animation: cc-toast-in .3s ease, cc-toast-out .3s ease 2.7s forwards;
      box-shadow: 0 6px 16px rgba(0,0,0,0.4);
    }
    .cc-toast.good { border-color: rgba(46, 230, 138, 0.5); color: #2ee68a; }
    .cc-toast.bad  { border-color: rgba(240, 60, 80, 0.5); color: #ff8090; }
    .cc-toast.info { border-color: rgba(124, 92, 255, 0.5); color: #b9a8ff; }
    @keyframes cc-toast-in { from { opacity: 0; transform: translateY(-10px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes cc-toast-out { to { opacity: 0; transform: translateY(-10px); } }
  `);

  // ===========================================================================
  // DOM Bootstrap
  // ===========================================================================
  const root = document.createElement('div');
  root.id = 'cc-root';
  root.innerHTML = `
    <div id="cc-hud">
      <div id="cc-hud-header">
        <span><span class="dot" id="cc-dot"></span>CRYZEN COMP</span>
        <span id="cc-collapse-toggle">_</span>
      </div>
      <div id="cc-hud-body">
        <div id="cc-player-info">
          <div class="cc-row"><span class="k">Status</span><span class="v" id="cc-status">connecting…</span></div>
        </div>
        <div id="cc-rank-info" class="cc-section"></div>
        <div id="cc-season-stats" class="cc-section"></div>
        <div id="cc-match-info" class="cc-section"></div>
        <div class="cc-actions">
          <button class="cc-btn" id="cc-btn-name">Set Name</button>
          <button class="cc-btn" id="cc-btn-server">Server</button>
          <button class="cc-btn" id="cc-btn-leaderboard">Top 10</button>
          <button class="cc-btn danger" id="cc-btn-endmatch">End Match</button>
        </div>
      </div>
    </div>
    <div id="cc-toasts"></div>
    <div id="cc-modal-backdrop">
      <div id="cc-modal"></div>
    </div>
  `;
  document.body.appendChild(root);

  // ===========================================================================
  // UI helpers
  // ===========================================================================
  function toast(message, kind = 'info') {
    const el = document.createElement('div');
    el.className = 'cc-toast ' + kind;
    el.textContent = message;
    document.getElementById('cc-toasts').appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  function showModal(html) {
    const m = document.getElementById('cc-modal');
    m.innerHTML = html;
    document.getElementById('cc-modal-backdrop').classList.add('show');
  }
  function hideModal() {
    document.getElementById('cc-modal-backdrop').classList.remove('show');
  }
  document.getElementById('cc-modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'cc-modal-backdrop') hideModal();
  });

  function rankBadge(rank) {
    if (!rank) return '<span class="cc-rank-badge" style="background:#444;color:#fff">UNRANKED</span>';
    return `<span class="cc-rank-badge" style="background:${rank.color};color:#0f1624">${rank.tier} ${rank.division}</span>`;
  }

  function renderHUD() {
    const statusEl = document.getElementById('cc-status');
    const dotEl = document.getElementById('cc-dot');
    if (state.connected) {
      statusEl.textContent = 'online';
      statusEl.style.color = '#2ee68a';
      dotEl.classList.add('connected');
    } else {
      statusEl.textContent = 'offline';
      statusEl.style.color = '#ff8090';
      dotEl.classList.remove('connected');
    }

    // Rank info
    const rankEl = document.getElementById('cc-rank-info');
    if (state.rankProgress) {
      const rp = state.rankProgress;
      const next = rp.next
        ? `${rp.pointsNeeded} pts to ${rp.next.tier} ${rp.next.division}`
        : 'Max rank reached!';
      rankEl.innerHTML = `
        <div class="cc-row"><span class="k">Rank</span><span>${rankBadge(rp.current)} ${state.player ? state.player.seasonPoints + ' pts' : ''}</span></div>
        <div class="cc-progress"><div style="width:${rp.pct}%"></div></div>
        <div class="cc-row" style="margin-top:4px"><span class="k">${next}</span><span>${rp.pct}%</span></div>
      `;
    } else {
      rankEl.innerHTML = `<div class="cc-row"><span class="k">Rank</span><span>—</span></div>`;
    }

    // Season stats
    const statsEl = document.getElementById('cc-season-stats');
    if (state.player) {
      const p = state.player;
      statsEl.innerHTML = `
        <div class="cc-row"><span class="k">Kills</span><span class="v">${p.kills}</span></div>
        <div class="cc-row"><span class="k">Headshots</span><span class="v">${p.headshots}</span></div>
        <div class="cc-row"><span class="k">Wins</span><span class="v">${p.wins}</span></div>
        <div class="cc-row"><span class="k">Matches</span><span class="v">${p.matches}</span></div>
        <div class="cc-row"><span class="k">MVPs</span><span class="v">${p.mvps}</span></div>
      `;
    } else {
      statsEl.innerHTML = `<div class="cc-row"><span class="k">No stats yet</span><span></span></div>`;
    }

    // Current match info
    const matchEl = document.getElementById('cc-match-info');
    if (state.currentMatch.active) {
      const m = state.currentMatch;
      matchEl.innerHTML = `
        <div class="cc-row"><span class="k">Live Match</span><span class="v" style="color:#2ee68a">REC</span></div>
        <div class="cc-row"><span class="k">Kills (HS)</span><span class="v">${m.kills} (${m.headshots})</span></div>
        <div class="cc-row"><span class="k">Deaths</span><span class="v">${m.deaths}</span></div>
        <div class="cc-row"><span class="k">Assists</span><span class="v">${m.assists}</span></div>
      `;
    } else {
      matchEl.innerHTML = `<div class="cc-row"><span class="k">No active match</span><span></span></div>`;
    }
  }

  // ===========================================================================
  // Name modal
  // ===========================================================================
  function showNameModal() {
    showModal(`
      <h2>Set Your Name</h2>
      <p>This name appears on the global leaderboard.</p>
      <label>Display Name</label>
      <input id="cc-name-input" maxlength="20" placeholder="e.g. ShadowFragger" value="${playerName.replace(/"/g, '&quot;')}">
      <div class="modal-actions">
        <button class="secondary" id="cc-name-cancel">Cancel</button>
        <button class="primary" id="cc-name-save">Save</button>
      </div>
    `);
    document.getElementById('cc-name-input').focus();
    document.getElementById('cc-name-cancel').onclick = hideModal;
    document.getElementById('cc-name-save').onclick = () => {
      const v = document.getElementById('cc-name-input').value.trim();
      if (!v) return toast('Name cannot be empty', 'bad');
      playerName = v;
      GM_setValue('cryzenComp_playerName', v);
      hideModal();
      if (state.socket && state.socket.readyState === 1) {
        state.socket.send(JSON.stringify({ type: 'register', playerId, name: v }));
      }
      toast('Name saved: ' + v, 'good');
    };
  }

  function showServerModal() {
    showModal(`
      <h2>Server URL</h2>
      <p>Where the Cryzen Comp backend is hosted (Render.com URL or local).</p>
      <label>Server URL</label>
      <input id="cc-server-input" placeholder="https://your-app.onrender.com" value="${SERVER_URL}">
      <div class="modal-actions">
        <button class="secondary" id="cc-server-cancel">Cancel</button>
        <button class="primary" id="cc-server-save">Save & Reconnect</button>
      </div>
    `);
    document.getElementById('cc-server-cancel').onclick = hideModal;
    document.getElementById('cc-server-save').onclick = () => {
      const v = document.getElementById('cc-server-input').value.trim().replace(/\/+$/, '');
      if (!v) return toast('URL required', 'bad');
      GM_setValue('cryzenComp_serverUrl', v);
      hideModal();
      toast('Reloading to reconnect…', 'info');
      setTimeout(() => location.reload(), 800);
    };
  }

  function showLeaderboardModal() {
    const rows = (state.leaderboard || []).slice(0, 10).map((p, i) => {
      const rank = stateRankForPoints(p.seasonPoints);
      const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : ('' + (i + 1));
      return `<tr>
        <td style="text-align:center;padding:4px 6px">${medal}</td>
        <td style="padding:4px 6px">${escapeHtml(p.name)}</td>
        <td style="padding:4px 6px"><span class="cc-rank-badge" style="background:${rank.color};color:#0f1624;font-size:9px;padding:1px 5px">${rank.tier[0]}${rank.division}</span></td>
        <td style="text-align:right;padding:4px 6px;font-weight:700">${p.seasonPoints}</td>
        <td style="text-align:right;padding:4px 6px">${p.kills}</td>
        <td style="text-align:right;padding:4px 6px">${p.wins}</td>
      </tr>`;
    }).join('');
    showModal(`
      <h2>Top 10 - ${state.season ? escapeHtml(state.season.name) : ''}</h2>
      <p>Live global leaderboard.</p>
      <table style="width:100%;font-size:11px;border-collapse:collapse">
        <thead>
          <tr style="color:#9aa7bd;text-align:left;border-bottom:1px solid rgba(255,255,255,0.1)">
            <th style="padding:4px 6px;text-align:center">#</th>
            <th style="padding:4px 6px">Player</th>
            <th style="padding:4px 6px">Rank</th>
            <th style="padding:4px 6px;text-align:right">Pts</th>
            <th style="padding:4px 6px;text-align:right">K</th>
            <th style="padding:4px 6px;text-align:right">W</th>
          </tr>
        </thead>
        <tbody>${rows || '<tr><td colspan="6" style="text-align:center;padding:10px;color:#9aa7bd">No players yet</td></tr>'}</tbody>
      </table>
      <div class="modal-actions">
        <button class="primary" id="cc-lb-close">Close</button>
      </div>
    `);
    document.getElementById('cc-lb-close').onclick = hideModal;
  }

  function stateRankForPoints(pts) {
    // Mirror of server ranks.js - keep in sync if you change thresholds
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
    let r = RANKS[0];
    for (const x of RANKS) if (pts >= x.minPoints) r = x;
    return r;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  // Bind buttons
  document.getElementById('cc-btn-name').onclick = showNameModal;
  document.getElementById('cc-btn-server').onclick = showServerModal;
  document.getElementById('cc-btn-leaderboard').onclick = showLeaderboardModal;
  document.getElementById('cc-btn-endmatch').onclick = () => endMatch('loss');
  document.getElementById('cc-hud-header').onclick = () => {
    document.getElementById('cc-hud').classList.toggle('collapsed');
  };

  // ===========================================================================
  // WebSocket client
  // ===========================================================================
  function connect() {
    if (state.socket && (state.socket.readyState === 0 || state.socket.readyState === 1)) return;
    try {
      const params = playerName ? `?playerId=${encodeURIComponent(playerId)}&name=${encodeURIComponent(playerName)}` : `?playerId=${encodeURIComponent(playerId)}`;
      const s = new WebSocket(WS_URL + params);
      state.socket = s;

      s.addEventListener('open', () => {
        state.connected = true;
        renderHUD();
        toast('Connected to Cryzen Comp', 'good');
        if (playerName) {
          s.send(JSON.stringify({ type: 'register', playerId, name: playerName }));
        }
      });

      s.addEventListener('message', (e) => {
        let msg; try { msg = JSON.parse(e.data); } catch { return; }
        handleServerMessage(msg);
      });

      s.addEventListener('close', () => {
        state.connected = false;
        renderHUD();
        scheduleReconnect();
      });

      s.addEventListener('error', () => {
        // close handler will reconnect
      });
    } catch (e) {
      toast('WS connect failed: ' + e.message, 'bad');
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    if (state.reconnectTimer) return;
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      connect();
    }, 3000);
  }

  function send(obj) {
    if (state.socket && state.socket.readyState === 1) {
      state.socket.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  function handleServerMessage(msg) {
    switch (msg.type) {
      case 'welcome':
        state.player = msg.player;
        state.rankProgress = msg.rankProgress;
        state.season = msg.season;
        renderHUD();
        break;
      case 'event-ack':
        state.player = msg.player;
        state.rankProgress = msg.rankProgress;
        renderHUD();
        if (msg.pointsAwarded > 0) {
          toast(`+${msg.pointsAwarded} pts — ${msg.eventRecord.eventType}${msg.eventRecord.isHeadshot ? ' (HS)' : ''}`, 'good');
        }
        checkRankUp(msg.rankProgress);
        break;
      case 'match-ack':
        state.player = msg.player;
        state.rankProgress = msg.rankProgress;
        renderHUD();
        toast(`Match recorded — ${msg.matchRecord.result.toUpperCase()}`, 'good');
        checkRankUp(msg.rankProgress);
        break;
      case 'leaderboard':
        state.leaderboard = msg.leaderboard;
        state.season = msg.season;
        break;
      case 'season':
        state.season = msg.season;
        toast(`New season started: ${msg.season.name}`, 'info');
        break;
      case 'pong':
        break;
      default:
        // ignore
    }
  }

  function checkRankUp(rp) {
    if (!rp || !state._lastRankId) { state._lastRankId = rp && rp.current && rp.current.id; return; }
    if (rp.current.id !== state._lastRankId) {
      const oldRank = state._lastRankId;
      state._lastRankId = rp.current.id;
      const isUp = true; // events only ever increase points, so always up
      if (isUp) {
        toast(`RANK UP! → ${rp.current.tier} ${rp.current.division}`, 'good');
      }
    }
  }

  // Heartbeat
  setInterval(() => send({ type: 'ping' }), 25000);

  // ===========================================================================
  // Match tracking
  // ===========================================================================
  function startMatch(mapName) {
    state.currentMatch = {
      active: true,
      startedAt: Date.now(),
      kills: 0,
      headshots: 0,
      deaths: 0,
      assists: 0,
      mvp: false,
      mapName: mapName || null,
      events: [],
    };
    toast('Match started - tracking', 'info');
    renderHUD();
  }

  function recordKill(isHeadshot) {
    if (!state.currentMatch.active) startMatch();
    state.currentMatch.kills++;
    if (isHeadshot) state.currentMatch.headshots++;
    send({ type: 'event', eventType: 'kill', isHeadshot: !!isHeadshot, details: { map: state.currentMatch.mapName } });
    renderHUD();
  }

  function recordAssist() {
    if (!state.currentMatch.active) startMatch();
    state.currentMatch.assists++;
    send({ type: 'event', eventType: 'assist', details: { map: state.currentMatch.mapName } });
    renderHUD();
  }

  function recordDeath() {
    if (!state.currentMatch.active) startMatch();
    state.currentMatch.deaths++;
    renderHUD();
  }

  function endMatch(result) {
    if (!state.currentMatch.active) {
      // No live match - send a manual match record anyway with what we have
    }
    const m = state.currentMatch;
    const matchPayload = {
      result: result || 'loss',
      kills: m.kills,
      deaths: m.deaths,
      assists: m.assists,
      headshots: m.headshots,
      mvp: m.mvp,
      map: m.mapName || 'unknown',
      durationSec: m.startedAt ? Math.round((Date.now() - m.startedAt) / 1000) : 0,
      playerName,
    };
    send({ type: 'match', ...matchPayload });
    toast(`Match ended (${result}) - ${m.kills} kills / ${m.deaths} deaths`, 'info');
    state.currentMatch = {
      active: false, startedAt: 0, kills: 0, headshots: 0, deaths: 0, assists: 0, mvp: false, mapName: null, events: [],
    };
    renderHUD();
  }

  // ===========================================================================
  // GAME EVENT DETECTION
  // ---------------------------------------------------------------------------
  // cryzen.io is a browser FPS. We don't have official hooks, so we use a
  // layered detection strategy:
  //
  //   1) Network hook - intercept the game's WebSocket traffic and look for
  //      kill / death / match-end JSON messages.
  //   2) DOM hook - watch the killfeed and scoreboard DOM for text changes
  //      that look like "You killed X" or "You were killed by X".
  //   3) Manual hook - expose unsafeWindow.CryzenComp with helper methods so
  //      advanced users can wire events manually.
  //   4) Fallback - manual buttons in the HUD let you record events by hand
  //      if auto-detection fails.
  // ===========================================================================

  function tryParse(str) {
    try { return JSON.parse(str); } catch { return null; }
  }

  // ---- 1) Hook native WebSocket to spy on game traffic ----------------------
  const NativeWS = window.WebSocket;
  function HookedWS(url, protocols) {
    const ws = protocols ? new NativeWS(url, protocols) : new NativeWS(url);
    // Don't intercept our own connection to the comp server
    const isOurs = typeof url === 'string' && url.indexOf('/ws') !== -1 && url.indexOf('cryzen-comp') !== -1;
    if (isOurs) return ws;

    ws.addEventListener('message', (e) => {
      try {
        const data = typeof e.data === 'string' ? e.data : '';
        if (!data) return;
        // Skip our own protocol messages (they always start with {"type":"...")
        // and only contain comp-related fields
        const parsed = tryParse(data);
        if (parsed && parsed.type && ['welcome','event-ack','match-ack','leaderboard','season','pong','ping'].includes(parsed.type)) return;
        inspectGameMessage(parsed, data);
      } catch (_) {}
    });
    return ws;
  }
  HookedWS.prototype = NativeWS.prototype;
  HookedWS.CONNECTING = NativeWS.CONNECTING;
  HookedWS.OPEN = NativeWS.OPEN;
  HookedWS.CLOSING = NativeWS.CLOSING;
  HookedWS.CLOSED = NativeWS.CLOSED;
  // Only hook if safe - wrap in try/catch since some games detect this
  try { window.WebSocket = HookedWS; } catch (_) {}

  function inspectGameMessage(obj, raw) {
    if (!obj) return;
    // Heuristic patterns - cryzen.io-like games typically send kill events with
    // keys like {type:'kill', killer, victim, headshot} or nested under
    // {event:'player_killed', data:{...}}
    const str = typeof raw === 'string' ? raw.toLowerCase() : '';
    const me = (playerName || '').toLowerCase();

    // Look for kill events where our player is the killer
    if (str.indexOf('kill') !== -1 || str.indexOf('death') !== -1 || str.indexOf('frag') !== -1) {
      // Try to extract structured fields
      const killer = findField(obj, ['killer', 'killed_by', 'attacker', 'shooter']);
      const victim = findField(obj, ['victim', 'killed', 'target', 'player']);
      const headshot = !!findField(obj, ['headshot', 'is_headshot', 'hs']);

      // If we can identify ourselves as the killer
      if (killer && matchesName(killer, me)) {
        recordKill(headshot);
      } else if (victim && matchesName(victim, me)) {
        recordDeath();
      }
    }

    // Match start / end
    if (str.indexOf('match_start') !== -1 || str.indexOf('round_start') !== -1 || str.indexOf('game_start') !== -1) {
      const mapName = findField(obj, ['map', 'map_name', 'level']);
      startMatch(typeof mapName === 'string' ? mapName : null);
    }
    if (str.indexOf('match_end') !== -1 || str.indexOf('round_end') !== -1 || str.indexOf('game_over') !== -1) {
      const winner = findField(obj, ['winner', 'winning_team', 'winning_side']);
      const myTeam = findField(obj, ['my_team', 'team']);
      const result = (winner && myTeam && winner === myTeam) ? 'win' : 'loss';
      // Check MVP
      const mvp = findField(obj, ['mvp', 'is_mvp']);
      if (mvp) state.currentMatch.mvp = true;
      endMatch(result);
    }
  }

  function findField(obj, keys) {
    if (!obj || typeof obj !== 'object') return null;
    for (const k of keys) {
      if (obj[k] != null) return obj[k];
    }
    // recurse one level
    for (const k in obj) {
      if (obj[k] && typeof obj[k] === 'object') {
        for (const kk of keys) {
          if (obj[k][kk] != null) return obj[k][kk];
        }
      }
    }
    return null;
  }

  function matchesName(field, name) {
    if (!field || !name) return false;
    if (typeof field === 'string') return field.toLowerCase() === name || field.toLowerCase().indexOf(name) !== -1;
    if (typeof field === 'object') {
      const n = field.name || field.username || field.displayName || field.id;
      if (!n) return false;
      return ('' + n).toLowerCase() === name || ('' + n).toLowerCase().indexOf(name) !== -1;
    }
    return false;
  }

  // ---- 2) DOM hook - watch killfeed text ------------------------------------
  function startDOMWatcher() {
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          inspectDOMNode(node);
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function inspectDOMNode(node) {
    // Look for short text nodes that look like killfeed lines
    const text = (node.textContent || '').trim();
    if (!text || text.length > 120) return;
    const lower = text.toLowerCase();
    // Common patterns: "You killed X" / "X killed You" / "Headshot"
    if (lower.indexOf('you killed') !== -1) {
      const isHs = lower.indexOf('headshot') !== -1 || lower.indexOf('hs') !== -1 || node.querySelector('[class*="headshot"]');
      recordKill(isHs);
    } else if (lower.indexOf('you were killed') !== -1 || lower.indexOf('killed you') !== -1) {
      recordDeath();
    } else if (lower.indexOf('you assisted') !== -1 || lower.indexOf('assist') !== -1) {
      recordAssist();
    }
  }

  // ---- 3) Public API for manual wiring --------------------------------------
  try {
    window.unsafeWindow = window.unsafeWindow || window;
    window.unsafeWindow.CryzenComp = {
      recordKill,
      recordAssist,
      recordDeath,
      startMatch,
      endMatch,
      state,
      send,
      toast,
    };
  } catch (_) {}

  // ---- 4) Fallback manual buttons -------------------------------------------
  // Add small manual controls when HUD is hovered (so users with broken
  // auto-detection can still record events):
  const manualBar = document.createElement('div');
  manualBar.style.cssText = 'position:absolute;top:48px;right:280px;display:none;flex-direction:column;gap:4px;pointer-events:auto';
  manualBar.innerHTML = `
    <button class="cc-btn" id="cc-man-kill">+ Kill</button>
    <button class="cc-btn" id="cc-man-hs">+ Headshot</button>
    <button class="cc-btn" id="cc-man-assist">+ Assist</button>
    <button class="cc-btn" id="cc-man-death">+ Death</button>
    <button class="cc-btn" id="cc-man-win">End: WIN</button>
    <button class="cc-btn" id="cc-man-loss">End: LOSS</button>
  `;
  document.getElementById('cc-root').appendChild(manualBar);
  document.getElementById('cc-hud').addEventListener('mouseenter', () => manualBar.style.display = 'flex');
  document.getElementById('cc-hud').addEventListener('mouseleave', () => manualBar.style.display = 'none');
  document.getElementById('cc-man-kill').onclick = () => recordKill(false);
  document.getElementById('cc-man-hs').onclick = () => recordKill(true);
  document.getElementById('cc-man-assist').onclick = recordAssist;
  document.getElementById('cc-man-death').onclick = recordDeath;
  document.getElementById('cc-man-win').onclick = () => endMatch('win');
  document.getElementById('cc-man-loss').onclick = () => endMatch('loss');

  // ===========================================================================
  // Boot
  // ===========================================================================
  if (!playerName) {
    // First-time setup - prompt for a name immediately
    setTimeout(showNameModal, 1500);
  } else {
    connect();
  }
  startDOMWatcher();

  // If user closes the name modal without saving, still try to connect
  document.addEventListener('click', (e) => {
    if (e.target && e.target.id === 'cc-name-save') {
      setTimeout(connect, 200);
    }
  });

  // Try to connect after a short delay regardless
  setTimeout(() => { if (!state.connected) connect(); }, 3000);

  console.log('%c[Cryzen Comp] v1.0.0 loaded', 'color:#7c5cff;font-weight:bold');
  console.log('[Cryzen Comp] Server:', SERVER_URL);
  console.log('[Cryzen Comp] Player ID:', playerId);
  console.log('[Cryzen Comp] Manual API: window.CryzenComp.recordKill(), .recordAssist(), .recordDeath(), .startMatch(), .endMatch()');
})();
