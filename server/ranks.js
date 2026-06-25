/**
 * Cryzen Comp - Rank System
 * ---------------------------------
 * 12 ranks across 4 tiers:
 *   Bronze 3 -> Bronze 2 -> Bronze 1
 *   Silver 3 -> Silver 2 -> Silver 1
 *   Gold 3   -> Gold 2   -> Gold 1
 *   Champ 3  -> Champ 2  -> Champ 1 (highest)
 *
 * Points are ordered from lowest (Bronze 3) to highest (Champ 1).
 * Each tier has 3 divisions; division 1 is the highest inside a tier.
 */

const RANKS = [
  // Bronze (lowest tier)
  { id: 'bronze_3', tier: 'Bronze', division: 3, minPoints: 0,     color: '#cd7f32', icon: 'B' },
  { id: 'bronze_2', tier: 'Bronze', division: 2, minPoints: 150,   color: '#cd7f32', icon: 'B' },
  { id: 'bronze_1', tier: 'Bronze', division: 1, minPoints: 350,   color: '#cd7f32', icon: 'B' },
  // Silver
  { id: 'silver_3', tier: 'Silver', division: 3, minPoints: 650,   color: '#c0c0c0', icon: 'S' },
  { id: 'silver_2', tier: 'Silver', division: 2, minPoints: 1050,  color: '#c0c0c0', icon: 'S' },
  { id: 'silver_1', tier: 'Silver', division: 1, minPoints: 1550,  color: '#c0c0c0', icon: 'S' },
  // Gold
  { id: 'gold_3',   tier: 'Gold',   division: 3, minPoints: 2200,  color: '#ffd700', icon: 'G' },
  { id: 'gold_2',   tier: 'Gold',   division: 2, minPoints: 3000,  color: '#ffd700', icon: 'G' },
  { id: 'gold_1',   tier: 'Gold',   division: 1, minPoints: 4000,  color: '#ffd700', icon: 'G' },
  // Champ (highest tier)
  { id: 'champ_3',  tier: 'Champ',  division: 3, minPoints: 5500,  color: '#9b59b6', icon: 'C' },
  { id: 'champ_2',  tier: 'Champ',  division: 2, minPoints: 7500,  color: '#9b59b6', icon: 'C' },
  { id: 'champ_1',  tier: 'Champ',  division: 1, minPoints: 10000, color: '#9b59b6', icon: 'C' },
];

/**
 * Points awarded per event. Wins give the most, kills give a small amount,
 * headshot kills give a small bonus on top of the kill reward.
 */
const POINT_VALUES = {
  win:        100,  // match win            - biggest reward
  kill:       10,   // any kill             - small reward
  headshot:   15,   // headshot kill        - kill + headshot bonus (so 25 total)
  assist:     5,    // assist               - tiny reward
  match:      5,    // match participation  - tiny reward (played but lost)
  mvp:        25,   // MVP of the match     - bonus
};

/**
 * Compute the rank object for a given total points value.
 * Returns the highest rank whose minPoints is <= points.
 */
function getRankByPoints(points) {
  let current = RANKS[0];
  for (const r of RANKS) {
    if (points >= r.minPoints) current = r;
  }
  return current;
}

/**
 * Get the next rank above the given rank id, or null if already max.
 */
function getNextRank(rankId) {
  const idx = RANKS.findIndex(r => r.id === rankId);
  if (idx === -1 || idx === RANKS.length - 1) return null;
  return RANKS[idx + 1];
}

/**
 * Returns progress info: current rank, next rank, points into current rank,
 * points needed for next rank, percentage progress through current rank.
 */
function getRankProgress(points) {
  const current = getRankByPoints(points);
  const next = getNextRank(current.id);
  const pointsInto = points - current.minPoints;
  const span = next ? (next.minPoints - current.minPoints) : 0;
  const pointsNeeded = next ? (next.minPoints - points) : 0;
  const pct = next ? Math.min(100, Math.round((pointsInto / span) * 100)) : 100;
  return {
    current,
    next,
    pointsInto,
    pointsNeeded,
    pct,
  };
}

/**
 * Calculate points for an event. Headshots are treated as kills + bonus.
 */
function pointsForEvent(eventType, isHeadshot = false) {
  let pts = 0;
  if (eventType === 'win') pts += POINT_VALUES.win;
  if (eventType === 'kill') {
    pts += POINT_VALUES.kill;
    if (isHeadshot) pts += POINT_VALUES.headshot;
  }
  if (eventType === 'assist') pts += POINT_VALUES.assist;
  if (eventType === 'match')  pts += POINT_VALUES.match;
  if (eventType === 'mvp')    pts += POINT_VALUES.mvp;
  return pts;
}

module.exports = {
  RANKS,
  POINT_VALUES,
  getRankByPoints,
  getNextRank,
  getRankProgress,
  pointsForEvent,
};
