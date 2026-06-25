/**
 * Cryzen Comp - WSS Server (Render.com deployable)
 * -------------------------------------------------
 * Endpoints:
 *   GET  /                  -> health check + landing
 *   GET  /api/season        -> current season info
 *   GET  /api/ranks         -> rank ladder definition
 *   GET  /api/leaderboard   -> top players (default 100)
 *   GET  /api/player/:id    -> player profile + rank progress
 *   GET  /api/player/:id/history -> player's recent matches
 *   GET  /api/events        -> recent event feed (last 50)
 *   POST /api/admin/reset-season -> manually reset season (use secret token)
 *
 * WebSocket: /ws
 *   Client -> Server messages:
 *     { type: 'register', playerId, name }
 *     { type: 'event', eventType: 'kill'|'win'|'assist'|'match'|'mvp', isHeadshot, details }
 *     { type: 'match', result, kills, deaths, assists, headshots, mvp, map, durationSec }
 *     { type: 'ping' }
 *   Server -> Client messages:
 *     { type: 'welcome', player, rankProgress }
 *     { type: 'event-ack', eventRecord, pointsAwarded, rankProgress }
 *     { type: 'match-ack', matchRecord, rankProgress }
 *     { type: 'leaderboard', leaderboard }  (broadcast on changes)
 *     { type: 'season', season }            (broadcast on season roll)
 *     { type: 'pong' }
 */

const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const url = require('url');

const db = require('./db');
const { getRankProgress, getRankByPoints, RANKS, pointsForEvent } = require('./ranks');

const PORT = process.env.PORT || 3000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'change-me-please';

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// CORS - allow the leaderboard page and the userscript to call REST endpoints
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Serve the leaderboard static site (optional - you can also host separately)
const LEADERBOARD_DIR = path.join(__dirname, '..', 'leaderboard');
app.use('/leaderboard', express.static(LEADERBOARD_DIR));

// ---------------------------------------------------------------------------
// REST API
// ---------------------------------------------------------------------------

app.get('/', (req, res) => {
  res.json({
    name: 'Cryzen Comp',
    status: 'online',
    season: db.getState().season,
    endpoints: [
      '/api/season',
      '/api/ranks',
      '/api/leaderboard',
      '/api/player/:id',
      '/api/player/:id/history',
      '/api/events',
      '/leaderboard/ (static site)',
      '/ws (WebSocket)',
    ],
  });
});

app.get('/api/season', (req, res) => {
  db.checkSeasonRoll();
  res.json(db.getState().season);
});

app.get('/api/ranks', (req, res) => {
  res.json({ ranks: RANKS, pointValues: require('./ranks').POINT_VALUES });
});

app.get('/api/leaderboard', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
  res.json({ leaderboard: db.getLeaderboard(limit), season: db.getState().season });
});

app.get('/api/player/:id', (req, res) => {
  const p = db.getPlayer(req.params.id);
  if (!p) return res.status(404).json({ error: 'Player not found' });
  const rankProgress = getRankProgress(p.seasonPoints);
  const kd = p.deaths > 0 ? (p.kills / p.deaths) : p.kills;
  const winRate = p.matches > 0 ? (p.wins / p.matches) : 0;
  res.json({
    player: {
      id: p.id,
      name: p.name,
      createdAt: p.createdAt,
      lastSeen: p.lastSeen,
      // Season stats
      seasonPoints: p.seasonPoints,
      kills: p.kills,
      headshots: p.headshots,
      deaths: p.deaths,
      assists: p.assists,
      wins: p.wins,
      losses: p.losses,
      matches: p.matches,
      mvps: p.mvps,
      // Career stats
      careerPoints: p.careerPoints,
      careerKills: p.careerKills,
      careerHeadshots: p.careerHeadshots,
      careerWins: p.careerWins,
      careerMatches: p.careerMatches,
      // Derived
      kd: parseFloat(kd.toFixed(2)),
      winRate: parseFloat((winRate * 100).toFixed(1)),
      hsPercent: p.kills > 0 ? parseFloat(((p.headshots / p.kills) * 100).toFixed(1)) : 0,
    },
    rankProgress,
  });
});

app.get('/api/player/:id/history', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
  res.json({ history: db.getPlayerHistory(req.params.id, limit) });
});

app.get('/api/events', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
  res.json({ events: db.getRecentEvents(limit) });
});

app.post('/api/admin/reset-season', (req, res) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  if (token !== ADMIN_TOKEN) return res.status(403).json({ error: 'Forbidden' });
  const season = db.resetSeason();
  broadcast({ type: 'season', season });
  broadcastLeaderboard();
  res.json({ ok: true, season });
});

// ---------------------------------------------------------------------------
// WebSocket server
// ---------------------------------------------------------------------------

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const clients = new Map(); // ws -> { playerId, name }

function broadcast(message) {
  const payload = JSON.stringify(message);
  for (const client of clients.keys()) {
    if (client.readyState === 1) client.send(payload);
  }
}

let leaderboardDirty = false;
function broadcastLeaderboard() {
  leaderboardDirty = false;
  broadcast({ type: 'leaderboard', leaderboard: db.getLeaderboard(100), season: db.getState().season });
}
function markLeaderboardDirty() {
  if (leaderboardDirty) return;
  leaderboardDirty = true;
  setTimeout(() => { if (leaderboardDirty) broadcastLeaderboard(); }, 1500);
}

wss.on('connection', (ws, req) => {
  const parsed = url.parse(req.url, true);
  // Allow register via query string for tampermonkey which may not send a register msg first
  const qPlayerId = parsed.query.playerId;
  const qName = parsed.query.name;
  if (qPlayerId) {
    const player = db.getOrCreatePlayer(qPlayerId, qName);
    clients.set(ws, { playerId: qPlayerId, name: player.name });
    ws.send(JSON.stringify({
      type: 'welcome',
      player: sanitizePlayer(player),
      rankProgress: getRankProgress(player.seasonPoints),
      season: db.getState().season,
    }));
  } else {
    clients.set(ws, {});
  }

  // Send current leaderboard immediately
  ws.send(JSON.stringify({
    type: 'leaderboard',
    leaderboard: db.getLeaderboard(100),
    season: db.getState().season,
  }));

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) {
      return ws.send(JSON.stringify({ type: 'error', error: 'Invalid JSON' }));
    }

    const ctx = clients.get(ws) || {};

    switch (msg.type) {
      case 'register': {
        if (!msg.playerId) return ws.send(JSON.stringify({ type: 'error', error: 'playerId required' }));
        const player = db.getOrCreatePlayer(msg.playerId, msg.name);
        clients.set(ws, { playerId: msg.playerId, name: player.name });
        ws.send(JSON.stringify({
          type: 'welcome',
          player: sanitizePlayer(player),
          rankProgress: getRankProgress(player.seasonPoints),
          season: db.getState().season,
        }));
        markLeaderboardDirty();
        break;
      }

      case 'event': {
        if (!ctx.playerId) return ws.send(JSON.stringify({ type: 'error', error: 'Register first' }));
        const { player, eventRecord, pointsAwarded } = db.recordEvent(ctx.playerId, msg.eventType, {
          name: ctx.name,
          isHeadshot: !!msg.isHeadshot,
          result: msg.details && msg.details.result,
          map: msg.details && msg.details.map,
        });
        const rankProgress = getRankProgress(player.seasonPoints);
        ws.send(JSON.stringify({
          type: 'event-ack',
          eventRecord,
          pointsAwarded,
          rankProgress,
          player: sanitizePlayer(player),
        }));
        markLeaderboardDirty();
        break;
      }

      case 'match': {
        if (!ctx.playerId) return ws.send(JSON.stringify({ type: 'error', error: 'Register first' }));
        const matchRecord = db.recordMatch(ctx.playerId, msg);
        // Award win / mvp / match-played points. Per-kill and per-assist points
        // are NOT re-awarded here because the userscript already sent live
        // 'event' messages for those during the match (so we'd double-count).
        // If a client only sends the match summary without live events, the
        // win/mvp/match-played points still apply — kills in this case are
        // recorded in stats but earn no points. The userscript always sends
        // live events, so this is the correct flow.
        if (msg.result === 'win') {
          db.recordEvent(ctx.playerId, 'win', { name: ctx.name });
          if (msg.mvp) db.recordEvent(ctx.playerId, 'mvp', { name: ctx.name });
        } else if (msg.result === 'loss' || msg.result === 'draw') {
          db.recordEvent(ctx.playerId, 'match', { name: ctx.name, result: msg.result });
        }
        const updated = db.getPlayer(ctx.playerId);
        const rankProgress = getRankProgress(updated.seasonPoints);
        ws.send(JSON.stringify({
          type: 'match-ack',
          matchRecord,
          rankProgress,
          player: sanitizePlayer(updated),
        }));
        markLeaderboardDirty();
        break;
      }

      case 'ping':
        ws.send(JSON.stringify({ type: 'pong' }));
        break;

      default:
        ws.send(JSON.stringify({ type: 'error', error: 'Unknown message type: ' + msg.type }));
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
  });
});

function sanitizePlayer(p) {
  return {
    id: p.id,
    name: p.name,
    seasonPoints: p.seasonPoints,
    kills: p.kills,
    headshots: p.headshots,
    deaths: p.deaths,
    assists: p.assists,
    wins: p.wins,
    losses: p.losses,
    matches: p.matches,
    mvps: p.mvps,
    careerPoints: p.careerPoints,
    careerKills: p.careerKills,
    careerWins: p.careerWins,
    careerMatches: p.careerMatches,
    lastSeen: p.lastSeen,
  };
}

// Periodic season check (every 10 min)
setInterval(() => {
  const before = db.getState().season.id;
  db.checkSeasonRoll();
  const after = db.getState().season.id;
  if (before !== after) {
    broadcast({ type: 'season', season: db.getState().season });
    broadcastLeaderboard();
  }
}, 10 * 60 * 1000);

server.listen(PORT, () => {
  console.log('[Cryzen Comp] server listening on port ' + PORT);
  console.log('[Cryzen Comp] leaderboard:  http://localhost:' + PORT + '/leaderboard/');
  console.log('[Cryzen Comp] websocket:    ws://localhost:' + PORT + '/ws');
});
