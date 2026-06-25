# Cryzen Comp

A fan-made competitive ranking system for **cryzen.io**. Adds a 12-rank ladder (Bronze → Silver → Gold → Champ, each with 3 divisions) on top of normal cryzen matches, with a global season leaderboard, player profiles, and match history.

**Not affiliated with cryzen.io.** This is an unofficial community mod that simply tracks stats from your public matches and ranks you against other players using the same mod.

---

## What you get

| Component | Description |
|---|---|
| **Tampermonkey userscript** (`userscript/cryzen-comp.user.js`) | Injects a competitive HUD into cryzen.io. Lets you set your display name, auto-detects kills / headshots / wins, and streams events to the backend over WebSocket. Also exposes `window.CryzenComp` for manual event recording. |
| **Backend server** (`server/`) | Node.js + Express + `ws`. Hosts the WebSocket endpoint, REST API, JSON file storage, and serves the leaderboard site. Deployable to Render.com (free tier works). |
| **Leaderboard site** (`leaderboard/`) | Static HTML/CSS/JS. Shows the rank ladder, top 100 players, recent activity feed, and a player profile modal with match history. Connects to the backend over WebSocket for live updates. |

---

## How the ranking works

There are 4 tiers, each with 3 divisions (12 ranks total). Division 1 is the highest inside a tier, so Champ 1 is the top rank.

| Rank | Min Points |
|---|---|
| Bronze 3 | 0 |
| Bronze 2 | 150 |
| Bronze 1 | 350 |
| Silver 3 | 650 |
| Silver 2 | 1,050 |
| Silver 1 | 1,550 |
| Gold 3 | 2,200 |
| Gold 2 | 3,000 |
| Gold 1 | 4,000 |
| Champ 3 | 5,500 |
| Champ 2 | 7,500 |
| Champ 1 | 10,000 |

### Points per event

| Event | Points | Notes |
|---|---|---|
| Match Win | **+100** | Biggest reward |
| MVP | +25 | Bonus on top of win |
| Headshot Kill | +25 | +10 for the kill + +15 headshot bonus |
| Regular Kill | +10 | Small boost per kill |
| Assist | +5 | |
| Match Played (loss/draw) | +5 | Tiny consolation |

So a winning match where you go 15-3 with 8 headshots and get MVP gives:
`100 (win) + 25 (mvp) + 8×25 (hs kills) + 7×10 (regular kills) + 5 (match played) = 425 pts`

---

## Deployment guide

### Step 1 — Deploy the backend to Render.com

1. **Push the project to GitHub.** Create a new repo and upload the entire `cryzen-comp/` folder.

2. **Create a Render Blueprint:**
   - Go to <https://dashboard.render.com> → **New** → **Blueprint**
   - Pick your GitHub repo
   - Render will read `render.yaml` and create a web service + persistent disk automatically

3. **Configure environment variables:**
   - In the Render dashboard, open the new service → **Environment**
   - Add `ADMIN_TOKEN` = some long random string (used to manually reset seasons via `POST /api/admin/reset-season` with `Authorization: Bearer <token>`)

4. **Wait for deploy to finish.** Render will give you a URL like `https://cryzen-comp-xxxx.onrender.com`. Verify by visiting it in a browser — you should see JSON with `"status":"online"`.

5. **(Optional) Verify the leaderboard:** visit `https://your-app.onrender.com/leaderboard/` — you should see the dark leaderboard UI with "No players yet" since no one has connected yet.

> The free Render tier spins down after 15 minutes of inactivity. The first request after idle takes ~30s to wake up. For a 24/7 leaderboard, upgrade to a paid plan or use a service like UptimeRobot to ping `https://your-app.onrender.com/` every 5 minutes.

### Step 2 — Install the userscript

1. Install [Tampermonkey](https://www.tampermonkey.net/) (Chrome / Edge / Firefox / Safari).

2. Click the Tampermonkey icon → **Create a new script**.

3. Delete the default template and paste the entire contents of `userscript/cryzen-comp.user.js`.

4. Edit line 17 to point at your deployed server:
   ```js
   const SERVER_URL = (GM_getValue('cryzenComp_serverUrl') || 'https://your-app.onrender.com').replace(/\/+$/, '');
   ```
   (Or leave it as `http://localhost:3000` for local testing and set it via the in-game "Server" button.)

5. Save (`Ctrl+S`). Visit <https://cryzen.io> — you should see a "CRYZEN COMP" panel in the top-right corner.

6. Click **Set Name**, type your display name, and save. The HUD will connect to your backend and you're ready to play.

### Step 3 — Play and rank up

- The userscript tries to **auto-detect** kills, headshots, deaths, and match results by hooking the game's WebSocket traffic and watching the DOM killfeed.
- If auto-detection doesn't work for a particular game mode, hover the HUD to reveal manual buttons (`+ Kill`, `+ Headshot`, `+ Assist`, `+ Death`, `End: WIN`, `End: LOSS`).
- For power users: `window.CryzenComp.recordKill(true)`, `.recordAssist()`, `.recordDeath()`, `.startMatch('map')`, `.endMatch('win')` are all available from the browser console.

---

## API reference

Base URL: `https://your-app.onrender.com`

| Method | Path | Description |
|---|---|---|
| GET | `/` | Health check + endpoint list |
| GET | `/api/season` | Current season info |
| GET | `/api/ranks` | Rank ladder definition + point values |
| GET | `/api/leaderboard?limit=100` | Top N players (max 500) |
| GET | `/api/player/:id` | Player profile + rank progress |
| GET | `/api/player/:id/history?limit=50` | Player's recent matches |
| GET | `/api/events?limit=50` | Recent event feed (max 500) |
| POST | `/api/admin/reset-season` | Manually reset season (requires `Authorization: Bearer <ADMIN_TOKEN>`) |
| WS | `/ws?playerId=xxx&name=yyy` | Real-time event stream |

### WebSocket message types

**Client → Server:**
```js
{ "type": "register", "playerId": "p_abc123", "name": "ShadowFragger" }
{ "type": "event", "eventType": "kill", "isHeadshot": true, "details": { "map": "dust2" } }
{ "type": "match", "result": "win", "kills": 15, "deaths": 3, "assists": 2, "headshots": 8, "mvp": true, "map": "dust2", "durationSec": 540 }
{ "type": "ping" }
```

**Server → Client:**
```js
{ "type": "welcome", "player": {...}, "rankProgress": {...}, "season": {...} }
{ "type": "event-ack", "eventRecord": {...}, "pointsAwarded": 25, "rankProgress": {...}, "player": {...} }
{ "type": "match-ack", "matchRecord": {...}, "rankProgress": {...}, "player": {...} }
{ "type": "leaderboard", "leaderboard": [...], "season": {...} }   // broadcast
{ "type": "season", "season": {...} }                              // broadcast on season roll
{ "type": "pong" }
```

---

## Local development

```bash
cd server
npm install
npm start
# Server runs on http://localhost:3000
# Leaderboard: http://localhost:3000/leaderboard/
# WebSocket:   ws://localhost:3000/ws
```

The userscript's "Server" button lets you switch between local and production without editing code.

---

## File layout

```
cryzen-comp/
├── render.yaml               # Render.com Blueprint config
├── README.md
├── server/                   # Backend (deploy to Render.com)
│   ├── package.json
│   ├── server.js             # Express + WebSocket entrypoint
│   ├── db.js                 # JSON file storage (atomic writes)
│   ├── ranks.js              # 12-rank ladder + point values
│   └── data/                 # Persistent state.json (auto-created)
├── leaderboard/              # Static site (served by backend at /leaderboard/)
│   ├── index.html
│   ├── styles.css
│   └── app.js
└── userscript/               # Tampermonkey script
    └── cryzen-comp.user.js
```

---

## Customization

### Change rank thresholds

Edit `server/ranks.js` — the `RANKS` array. Then update the mirror copy inside `userscript/cryzen-comp.user.js` (function `stateRankForPoints`) and `leaderboard/app.js` (the `RANKS` constant) so the client UI matches the server.

### Change point values

Edit `POINT_VALUES` in `server/ranks.js`. The leaderboard site reads these dynamically from `/api/ranks`, but you may want to manually update the "How Points Work" card in `leaderboard/index.html`.

### Change season length

Edit `durationDays` in `server/db.js` (`DEFAULT_STATE.season.durationDays`). Set to `0` or `null` for seasons that never auto-reset.

### Use PostgreSQL instead of JSON file

Replace `server/db.js` with a Postgres-backed implementation. Render.com offers free Postgres. Keep the same exported function signatures and the rest of the code will work unchanged.

---

## Troubleshooting

**HUD says "offline" / "connecting…" forever**
- Click the "Server" button in the HUD and verify the URL is correct (no trailing slash, uses `https://` not `http://` for production).
- Open browser DevTools → Console → look for WebSocket errors.
- Make sure Render deployed successfully (visit your app URL in a browser — should show JSON status).

**Auto-detection doesn't record my kills**
- cryzen.io may have updated their game protocol. Open DevTools → Network → WS and inspect the game's WebSocket messages to find the kill event format, then update `inspectGameMessage()` in the userscript.
- As a fallback, hover the HUD and use the manual `+ Kill` / `+ Headshot` buttons.

**Leaderboard shows "No players yet"**
- You need to actually play with the userscript installed. The leaderboard only shows players who have connected at least once.

**Render free tier spins down**
- Use [UptimeRobot](https://uptimerobot.com/) to ping your app every 5 minutes and keep it warm.

---

## License

MIT — do whatever you want. Just don't blame me if cryzen.io changes their protocol and the auto-detection breaks.

## Disclaimer

This is an unofficial fan project. "cryzen.io" is a trademark of its respective owners. Cryzen Comp is not affiliated with, endorsed by, or sponsored by cryzen.io. Use at your own risk and respect the game's terms of service.
