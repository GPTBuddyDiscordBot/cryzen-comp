/**
 * Cryzen Comp - Simple JSON file-backed storage
 * ----------------------------------------------
 * Uses lowdb-style atomic JSON persistence so the entire state is a single
 * file under ./data/state.json. This works on Render.com with a persistent
 * disk mounted at ./data. For larger scale, swap this out for PostgreSQL.
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DEFAULT_STATE = {
  season: {
    id: 1,
    name: 'Season 1',
    startedAt: Date.now(),
    endsAt: null,            // null = never ends; or epoch ms
    durationDays: 30,        // default season length
  },
  players: {},               // playerId -> player object
  matches: [],               // array of match records (capped to last 1000)
  events: [],                // array of recent events (capped to last 2000)
};

let state = loadState();

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      // Merge with defaults to forward-proof
      return { ...DEFAULT_STATE, ...parsed,
        season: { ...DEFAULT_STATE.season, ...(parsed.season || {}) },
        players: parsed.players || {},
        matches: parsed.matches || [],
        events: parsed.events || [],
      };
    }
  } catch (e) {
    console.error('[db] failed to load state, starting fresh:', e.message);
  }
  return JSON.parse(JSON.stringify(DEFAULT_STATE));
}

let saveTimer = null;
function persist() {
  // Debounced save - coalesce rapid writes into a single disk write
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const tmp = STATE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
      fs.renameSync(tmp, STATE_FILE);
    } catch (e) {
      console.error('[db] failed to persist state:', e.message);
    }
  }, 500);
}

function getState() { return state; }

function getPlayer(playerId) {
  return state.players[playerId] || null;
}

function getOrCreatePlayer(playerId, name) {
  if (!state.players[playerId]) {
    state.players[playerId] = {
      id: playerId,
      name: name || ('Player-' + playerId.slice(0, 6)),
      createdAt: Date.now(),
      // Season stats (reset every season)
      seasonPoints: 0,
      kills: 0,
      headshots: 0,
      deaths: 0,
      assists: 0,
      wins: 0,
      losses: 0,
      matches: 0,
      mvps: 0,
      // Career stats (never reset)
      careerPoints: 0,
      careerKills: 0,
      careerHeadshots: 0,
      careerWins: 0,
      careerMatches: 0,
      // Match history (player-scoped, last 50)
      history: [],
      lastSeen: Date.now(),
    };
  }
  if (name && state.players[playerId].name !== name) {
    state.players[playerId].name = name;
  }
  state.players[playerId].lastSeen = Date.now();
  return state.players[playerId];
}

function recordEvent(playerId, eventType, details = {}) {
  const player = getOrCreatePlayer(playerId, details.name);
  const isHeadshot = !!details.isHeadshot;
  const pts = require('./ranks').pointsForEvent(eventType, isHeadshot);

  // Update season stats
  player.seasonPoints += pts;
  player.matches += (eventType === 'match' || eventType === 'win') ? 1 : 0;
  player.wins += (eventType === 'win') ? 1 : 0;
  player.kills += (eventType === 'kill') ? 1 : 0;
  player.headshots += (eventType === 'kill' && isHeadshot) ? 1 : 0;
  player.assists += (eventType === 'assist') ? 1 : 0;
  player.mvps += (eventType === 'mvp') ? 1 : 0;
  player.losses += (eventType === 'match' && details.result === 'loss') ? 1 : 0;

  // Update career stats
  player.careerPoints += pts;
  player.careerKills += (eventType === 'kill') ? 1 : 0;
  player.careerHeadshots += (eventType === 'kill' && isHeadshot) ? 1 : 0;
  player.careerWins += (eventType === 'win') ? 1 : 0;
  player.careerMatches += (eventType === 'match' || eventType === 'win') ? 1 : 0;

  player.lastSeen = Date.now();

  // Record event in global event log
  const eventRecord = {
    id: 'ev_' + Math.random().toString(36).slice(2, 10),
    playerId,
    playerName: player.name,
    eventType,
    isHeadshot,
    points: pts,
    timestamp: Date.now(),
    details,
  };
  state.events.push(eventRecord);
  if (state.events.length > 2000) state.events = state.events.slice(-2000);

  persist();
  return { player, eventRecord, pointsAwarded: pts };
}

function recordMatch(playerId, matchData) {
  const player = getOrCreatePlayer(playerId, matchData.playerName);
  const matchRecord = {
    id: 'm_' + Math.random().toString(36).slice(2, 10),
    playerId,
    playerName: player.name,
    result: matchData.result, // 'win' | 'loss' | 'draw'
    kills: matchData.kills || 0,
    deaths: matchData.deaths || 0,
    assists: matchData.assists || 0,
    headshots: matchData.headshots || 0,
    mvp: !!matchData.mvp,
    points: matchData.points || 0,
    map: matchData.map || 'unknown',
    durationSec: matchData.durationSec || 0,
    timestamp: Date.now(),
  };

  state.matches.push(matchRecord);
  if (state.matches.length > 1000) state.matches = state.matches.slice(-1000);

  // Add to player's own history (last 50)
  player.history = player.history || [];
  player.history.push(matchRecord);
  if (player.history.length > 50) player.history = player.history.slice(-50);

  persist();
  return matchRecord;
}

function getLeaderboard(limit = 100) {
  const players = Object.values(state.players);
  players.sort((a, b) => b.seasonPoints - a.seasonPoints);
  return players.slice(0, limit).map((p, idx) => ({
    rank: idx + 1,
    id: p.id,
    name: p.name,
    seasonPoints: p.seasonPoints,
    kills: p.kills,
    headshots: p.headshots,
    wins: p.wins,
    matches: p.matches,
    mvps: p.mvps,
    lastSeen: p.lastSeen,
  }));
}

function getPlayerHistory(playerId, limit = 50) {
  const p = state.players[playerId];
  if (!p || !p.history) return [];
  return p.history.slice(-limit).reverse();
}

function getRecentEvents(limit = 50) {
  return state.events.slice(-limit).reverse();
}

function resetSeason() {
  const newSeasonId = state.season.id + 1;
  // Snapshot career stats (already tracked separately), reset season stats
  for (const p of Object.values(state.players)) {
    p.seasonPoints = 0;
    p.kills = 0;
    p.headshots = 0;
    p.deaths = 0;
    p.assists = 0;
    p.wins = 0;
    p.losses = 0;
    p.matches = 0;
    p.mvps = 0;
    p.history = [];
  }
  state.season = {
    id: newSeasonId,
    name: 'Season ' + newSeasonId,
    startedAt: Date.now(),
    endsAt: state.season.durationDays
      ? Date.now() + state.season.durationDays * 86400000
      : null,
    durationDays: state.season.durationDays,
  };
  persist();
  return state.season;
}

function checkSeasonRoll() {
  if (state.season.endsAt && Date.now() >= state.season.endsAt) {
    return resetSeason();
  }
  return state.season;
}

module.exports = {
  getState,
  getPlayer,
  getOrCreatePlayer,
  recordEvent,
  recordMatch,
  getLeaderboard,
  getPlayerHistory,
  getRecentEvents,
  resetSeason,
  checkSeasonRoll,
  persist,
};
