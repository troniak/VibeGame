# VibeGame · Online Sky Lobby & Game Hall

A shared Minecraft-style lobby for Maggie and troniak, using Maggie's **Bedwars Recreation** pixel textures, square menus and controls.

## Play online

Open **https://vibegame-skygarden-lobby.hzhou8.chatgpt.site** in Safari, Chrome, Edge or Firefox. Click **Join online lobby**, enter your name, and choose **Enter public lobby**, **Host a private room**, or enter a friend's six-character private code.

Everyone choosing public play enters the same public hall. Private rooms remain separate; share their code or click **Copy invite link**. Up to 16 players in a private room see one another, move independently, and build or mine the same world. Different codes have separate worlds. Shared builds save on the server and remain when everyone leaves. The game hall and island foundations are protected.

## Circular game hall

Use **Explore game hall** on the menu, or select **0**, press **E**, then choose **Circular game hall** on the compass. There is also a bridge south of the arrival island.

There are 24 walk-through portals: 12 in the outer ring facing inward and 12 in a smaller central ring facing outward. Step through the front of a ready portal to launch the game; E still shows its details:

- **Slot 1: Bedwars Recreation** opens the existing shared online Bedwars game. The portal automatically queues you for an online match. Public players share the public queue; each private room has its own queue. A group of 16 starts immediately. Smaller groups launch after 30 seconds, filling the other spots with bots. When the match finishes, a short victory screen is followed by an automatic return to the same public/private hall.
- **Slot 2: HoodZone** opens its automatically updated Render server. Friends from one hall join its shared queue; its existing gameplay and player caps are preserved.
- **Slot 3: SkyWars** opens solo free-for-all for 16 players on separate floating islands, with shared loot chests, one life, and the actual Bedwars bots and controls. It uses the same full-16 / partial-after-30-seconds / bot-fill / overflow organization and returns to the original hall. See `skywars/README.md`.
- **Slot 4: Arena PvP** opens Singles or Duos matches for 20 players. See `pvp/README.md`.
- **Slot 5: Squat Smash** opens a webcam fitness game on Render. See `squat/README.md`.
- **Slots 6–24** are marked **Coming soon**, ready for future games.

Ready portals have bright colored energy, animated ribbons and sparks: purple for
Bedwars, cyan for HoodZone and gold for SkyWars. Ready games use ordinary textured wool frames contrasting with their portal: green for Bedwars, red for HoodZone and blue for SkyWars. Future slots retain inactive stone frames.

The Bedwars doorway points to **https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site**, rather than embedding an old copy. Every time Bedwars is republished to that address, the doorway opens that updated version. Players already inside Bedwars should finish their match and reload to receive a new published client.

The catalog comes from `game-catalog.json` on this GitHub repository's `main` branch. The hosted server refreshes it about once a minute, and open clients refresh it once a minute too. Allow up to a few minutes for GitHub caching. Add a ready game with its slot number, name, HTTPS URL and description; no hall reconstruction is needed. During a GitHub outage, the last valid catalog or packaged Bedwars entry remains available.

```json
{"number":2,"id":"next-game","name":"Your next game","status":"ready","url":"https://your-published-game.example","description":"A new adventure."}
```

Changing lobby rendering, geometry, shared API or database migrations still requires a tested server build and deployment. Merely committing those files does not redeploy the server. See the deployment notes below for the update workflow.


## Larger lobby map

The game hall is now the center of a larger sky-island group. Nineteen protected bridge routes connect the arrival garden and other larger islands, with eight small outer cloudlets farther out. Seventeen named islands are available from the compass. Existing islands, room codes and saved build coordinates are preserved. Use **0 → E** for fast travel, or explore the bridges on foot.

## Leaving safely before the match ends

Open the game’s pause menu and choose **Return to game hall** when it is enabled. You return to the same public/private room.

- Bedwars: returning is allowed from the queue, Solo play, or after full elimination. The control is disabled during an active online team match, including respawn waits. The server rechecks eligibility so a queue-to-match transition cannot accidentally abandon a team.
- HoodZone: the source now allows practice and independent Solo players to leave from the pause menu. Live Duos and any Gulag round stay protected; fully eliminated squads can leave. The game notifies its server and disposes the session before returning.

HoodZone is live at https://vibegame-hoodzone.onrender.com and opens from portal 2. To team up with a friend, create a private HoodZone lobby in Duos mode and share its six-character match code. Its Node server is separate from the game hall; see `hoodzone/ONLINE.md` for deployment and automatic-update checks.

## Controls

| Control | Action |
| --- | --- |
| WASD or arrow keys | Move |
| Mouse or touchpad movement | Look around |
| 1–9, then 0 | Select one of 10 hotbar slots |
| Mouse wheel | Cycle hotbar slots |
| E or right-click | Place/use an item; inspect a nearby portal |
| Hold Q or left-click | Mine / swing the selected tool |
| I or Tab | Open or close inventory |
| Space | Jump |
| Shift | Sprint |
| Ctrl | Sneak and avoid walking off edges |
| J / L | Turn left / right |
| U / O | Look up / down |
| Esc | Release mouse / open menu |

The Bedwars bindings are intentional: **E places, Q mines**. The hotbar extends to ten slots. **8** is the pickaxe, **9** the firework wand, **0** the compass; blocks are in slots 1–7. If the browser cannot capture the mouse, move the pointer over the game or use the keyboard look controls.

The online world keeps running and other players remain visible when you open a menu. After a lost connection, building waits until reconnection; queued actions retry without duplicating blocks. Names and avatars become visible to the other people in your room. Anyone with your room code can join and edit its unprotected builds, so share it with the people you want to play with.

## Solo / downloaded source

**Code → Download ZIP**, extract it, and open **index.html**. Keep `world.js`, `game.js` and `style.css` beside it. Solo exploration needs no installation, account, network or build step. Downloaded files do not run a multiplayer server; open the hosted link to play together. Solo builds save in the browser separately from online room builds.

## Source and server

- `index.html`, `style.css`, `game.js`: full-screen WebGL game, HUD, hall interactions, avatars and network client.
- `world.js`: the shared island/hall geometry, protected areas, destinations and ray casting used by browser and server.
- `game-catalog.json`: editable game slots; slot 1 always uses the live Bedwars URL.
- `server/worker.js`: Cloudflare Worker API with code-based rooms, authenticated player sessions, movement bounds, line-of-sight editing, action deduplication and D1 compare-and-swap for concurrent changes.
- `drizzle/`: immutable schema migrations. The production hosting configuration is kept outside GitHub; the Worker expects a D1 binding named `DB`.
- `build.mjs`: builds a dependency-free Worker with the game assets and database migrations.
- `tests/`: server integration, original controls checks, and a two-browser online flow.

The server saves up to 4,000 changed blocks per room. A private room has at most 16 active players; the public hall is not limited to a single 16-player match; presence times out after 30 seconds without a heartbeat, but its builds remain. Room codes are invitations, not private accounts. The catalog can launch future published games; multiplayer within those games is handled by each game's own server.

## Develop and verify

Use **Node.js 24+** for the local SQLite server and tests. Runtime hosting has no npm dependencies. Playwright is only for browser tests:

```sh
npm install
npx playwright install chromium
npm run check
npm test
npm run build
npm start
```

The local online server prints `http://127.0.0.1:8791`. It saves local rooms to ignored `.local/vibegame.sqlite`; production uses its own D1 database. Browser tests create temporary profiles and an in-memory server database, and write screenshots to ignored `test-results/`.

Set `CHROME_PATH` to an installed Chrome executable to avoid downloading Chromium. `PLAYWRIGHT_MODULE` can point to an existing installation. The solo test also accepts `LOBBY_URL` for an existing static server.

Online checks cover two players sharing position and edits, join codes/invite links, replayed actions, concurrency, protected geometry, edit reach, room isolation, persistence, presence, reconnecting, actual E/Q bindings, compass travel, hall rendering, and the Bedwars launch link.

## Deployment notes

When changing the lobby client or server, run the checks above and republish the existing public VibeGame Site from its maintained hosting checkout. Keep the GitHub source and deployed source in sync. The deployment operator keeps the Site identity and local hosting configuration outside this repository; they are not required to build or test the local server. Production deployments must retain the existing D1 database and apply only new, appended migrations.

When changing Bedwars, republish the existing Bedwars game at the URL in slot 1. Keep that slot linked to the live URL. Future game-catalog entries committed to `main` refresh automatically; full game code changes require publication.

Future games receive a `return` URL parameter when entered through a portal. They should navigate to that destination after their match finishes. Bedwars implements this return flow and preserves the original room. Only ready portals activate; unfinished slots remain inactive.

## Rendering performance

Movement-only online syncs use two database network trips: a joined session/world read, then
one transactional batch that saves presence and returns current players plus the committed world.
Building actions keep their version guards, numbered acknowledgements and durable room edits.
`node tests/server.mjs` checks this path alongside shared builds, privacy and concurrent capacity.

Block meshes are stored in 12-by-12 chunks. An edit rebuilds only its chunk and any neighboring
chunk that shares an affected face. Shared snapshots update changed cells while retaining pending
local actions; unchanged cells never dirty a mesh. Chunks outside the camera frustum are skipped.
Label elements are reused, and the HUD updates at 20 Hz independently of the 120 Hz physics steps.
`node tests/performance.cjs` checks exposed faces, chunk seams, mining, authoritative rollback,
pending edits, unchanged snapshots and camera culling, and prints local rebuild timings.

## Shared player profiles

The **Profile** button opens one saved profile covering Bedwars, HoodZone and
SkyWars. Choose a username and see total games, wins, losses, online hours,
current/best winning streaks, win rate, eliminations, per-game records and recent
matches. Stats begin with this update; historical matches were not recorded.
Practice and aborted matches are excluded. Early departure counts as a loss.

Walking through a portal carries the same profile using a short-lived, one-use
link. Use the private profile key on the profile page to restore it on another
device. Keep that key private. A direct game link can connect through its Profile
button. Profiles use the existing hall D1 database and an appended migration;
existing rooms and saved builds are preserved. Online-time heartbeats deduplicate
simultaneous tabs and omit disconnected gaps.

Only authoritative game servers record results. Bedwars and HoodZone send signed,
replay-safe match receipts to the central service; SkyWars records its committed
match outcomes directly. Service reporting keys are private environment variables
(`PROFILE_REPORT_BEDWARS` and `PROFILE_REPORT_HOODZONE`), never source files.
The client retains pending receipts for retries across reloads. No reporting call
is added to ordinary active movement updates.

`tests/profiles.mjs` checks persistence, transfer links, time accounting, ordered
streaks and trusted result validation. `tests/profiles-browser.cjs` checks the real
profile page, editing, mobile layout and restore. `tests/bedwars-profiles.mjs` can
verify a separately built Bedwars checkout using `BEDWARS_SOURCE`. HoodZone's
online test suite includes its authoritative profile bridge checks.

Your saved profile username supplies the lobby and every game name when you join.
Linked HoodZone name edits update the shared profile. Rename on the Profile page
to use the same name in Bedwars, HoodZone and SkyWars; active match rosters retain
the name they started with until the next game.
