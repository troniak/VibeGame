# HoodZone

An original browser 3D first-person battle royale set on **Kestrel Isle**. It's built with Three.js, TypeScript and Vite.

**Phase 1: a single-player practice island.** It has the full terrain, 16 named locations, 7 weapons in 5 rarities, floor loot, crates and caches, training dummies, the HUD, a minimap and full map, and a live settings menu.

**Phase 2: online matches.** An authoritative Node.js WebSocket server runs matches at 30 Hz. The client predicts its own movement and reconciles with the server, smooths other players' movement, and hits are lag-compensated. There's a guest callsign, Quick Play (Solo or Duos, launching 30 s after the first player joins, with bots filling empty seats) and custom lobbies (Solo or Duos, 10/25/40 players, bots on or off, 4 storm speeds, Gulag flag, public or a 6-character invite code). Server-side bots drop at named locations, loot, move ahead of the storm and fight. The storm has 8 shrinking circles with a purple wall and HP-only damage. At 0 HP on the island you go down instead of out, in Solo and Duos: you bleed out over 30 s (faster if shot) and can crawl. With a medkit you get one try per down at using it on yourself (H, 4.5 s, 10% chance; a failed try keeps the medkit). A Duos teammate can revive you with F (30 HP) or with a medkit (H, full HP), and you follow them after elimination (see Spectating below).

**Phase 3: the drop, the Gulag, results and sound.** Every online match starts aboard a transport plane that flies a random line across Kestrel Isle. Press Space once the doors open to jump, steer and dive in freefall, and press Space again to open the parachute (it opens by itself about 90 m above the ground; landings never cause fall damage). Anyone still aboard is pushed out before the plane leaves the island. With the Gulag on (always on in Quick Play), your first elimination sends you to a walled 1v1 arena. You fight another eliminated player, or a stand-in bot after about 8 s, with an identical random loadout. The winner redeploys by parachute inside the safe circle. The Gulag closes when Circle 3 starts shrinking. The results screen shows placement (Victory for the winning team), kills, damage dealt and time survived, with Play Again and Return to Lobby. All sound is generated in the browser with Web Audio: gunshots per weapon, footsteps, hits, the storm, the plane, wind and Gulag cues.

**Phase 4: visual, environment and audio polish.** Buildings are enterable: apartments, offices, shops, a gas station, barns, bunkers, cabins, warehouses and towers have rooms, stairs, glass and rooftops, with loot on every floor and bots that can navigate them. Containers, cars, walls and barriers fill the towns. Terrain blends grass, dirt and cliff, and roads and plazas have markings, joints and curbs. Rifles have see-through sights, guns eject casings and fire tracers, and you cast your own shadow. Footsteps and casings sound different on each surface. Matches open inside the plane's cargo bay, freefall is third-person, and they end with a slow-motion final kill and a victory dance (click or Space skips it).

## Run it

Node 20.19+ is required.

```sh
cd hoodzone
npm install
npm run dev        # http://localhost:5180
npm run server     # game server on ws://localhost:5181/ws (the dev client proxies /ws to it)
npm test           # unit tests (vitest)
npm run typecheck  # tsc --noEmit
npm run build      # static build in hoodzone/dist (relative paths, host anywhere)
npm run assets:build   # regenerate the .glb models with Blender (tools/assets/README.md)
npm run assets:check   # validate the manifest and models
```

While `npm run dev` is running, `http://localhost:5180/viewer.html` shows every model, the first-person arms for each weapon and the operator's animations.

For online play, run `npm run server` next to `npm run dev`. A built client connects to `wss://<host>/ws`, or to the server given by `?server=wss://…`. See server/README.md.

URL options: `?seed=12` builds a different island, `?size=1500` builds a 1.5 km island, and `?return=https://…` adds a **Return to game hall** button. The VibeGame lobby portal passes `return` automatically.

## Controls

| Key | Action |
| --- | --- |
| WASD, mouse | Move, look |
| LMB / RMB | Fire / aim down sights |
| Space | Jump, or vault onto a ledge in front of you. In the plane: jump out. In freefall: open the parachute |
| Shift / C | Sprint / crouch. Firing interrupts a sprint: the weapon takes a moment to come up, and you sprint on once you stop shooting |
| V | Take cover against the wall, vehicle, rock or tree next to you. Sidle with WASD; low cover ducks you automatically. Aim or fire to lean around the end or rise over the top, and let go to tuck back in. V again, jumping or walking away leaves |
| R | Reload |
| F or E | Pick up / open crate |
| Q, 1, 2, wheel | Swap weapons |
| X or 4 | Apply armor plate |
| H or 5 | Use medkit. Next to a downed teammate: revive them with it. While downed: try it on yourself |
| MMB | Ping where you're looking |
| M | Full map (click to ping) |
| Esc | Pause and settings |

### Spectating

Once you are eliminated for good (after the Gulag, when it is open) you switch to spectator view. In Duos you follow your teammate while they are up; otherwise you start on a free camera where you fell. You can follow any player still on the island, bots included; if they are eliminated, the view moves on to someone else.

| Key | Action |
| --- | --- |
| LMB / RMB (or E / Q) | Watch the next / previous player |
| F | Leave their view and fly freely |
| WASD, mouse, Space / C, Shift | Free camera: fly, look, up / down, faster |
| R | Once your whole squad is out: results so far, with Play again, leave or Keep spectating |

## Layout

```
shared/src/   Deterministic rules used by the client and the server:
              weapons.ts (7 guns, 5 rarities, damage falloff), rules.ts (health, armor, 8 storm circles),
              map.ts (Kestrel Isle POIs, roads, river, A–H × 1–8 grid), island.ts (heightmap, bridges,
              buildings, trees), loot.ts (loot, crates, caches, dummies), rng.ts
client/src/   types.ts (module contracts), main.ts (wiring),
              assets/ (AssetManager + procedural low-poly fallbacks), world/ (island rendering),
              game/ (input, player, weapons, loot, targets, GameSession), ui/ (HUD, map, menus)
client/public/assets/manifest.json   Registered .glb models (written by tools/assets); missing ones fall back to procedural models
tools/assets/ Blender generators for every model, the Mixamo character packer and the manifest check (see tools/assets/README.md)
              protocol.ts (wire messages + module contracts), movement.ts, cover.ts (wall hugging, peeking), combat.ts, arsenal.ts, storm.ts, survival.ts
              drop.ts (plane route, freefall, parachute), gulag.ts (arena, queue, loadout, when it closes)
server/src/   lobby/ (Quick Play, custom lobbies, invite codes), match/ (authoritative Match), bots/ (bot AI), net/ (ws server)
client/src/net/  NetClient, guest identity, prediction/reconciliation, interpolation
client/src/audio/ procedural Web Audio (synth, cues, ambient beds, mix)
tests/        Vitest unit tests
```

## Play online from the game hall

Public game: https://vibegame-hoodzone.onrender.com

Enter portal 2 in the VibeGame hall. To play with a friend, choose **Create Lobby**, select
**Duos** and **Private**, share the six-character HoodZone code, and start after your friend joins.
That match code is separate from the hall's public/private room code. Quick Play remains available.

The hall's `../game-catalog.json` points to this live game instead of a local test server.
See [ONLINE.md](ONLINE.md) for hosting, updates, revision verification and multiplayer tests.

## Safe early return to the game hall

When launched with a `return` URL, the pause menu offers **Leave game · Return to game hall**. Practice and independent Solo play can leave early. Live Duos and Gulag rounds keep the button (and Restart) disabled so a teammate or paired round is not abandoned. Fully eliminated squads and finished matches can return. The start-screen return uses the same guard. The client sends `leaveMatch`, disposes the active session, closes the connection, and navigates to the original hall destination. Results use **Return to game hall** when a hall destination was supplied.
