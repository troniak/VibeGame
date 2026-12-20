# HoodZone

An original browser 3D first-person battle royale set on **Kestrel Isle**. It's built with Three.js, TypeScript and Vite.

**Phase 1 (this folder): a single-player practice island.** It has the full terrain, 16 named locations, 7 weapons in 5 rarities, floor loot, crates and caches, training dummies, the HUD, a minimap and full map, and a live settings menu. Multiplayer, bots, the storm and Duos come in Phase 2. The plane drop, the 1v1 respawn arena, results and audio come in Phase 3.

## Run it

Node 20.19+ is required.

```sh
cd hoodzone
npm install
npm run dev        # http://localhost:5180
npm test           # unit tests (vitest)
npm run typecheck  # tsc --noEmit
npm run build      # static build in hoodzone/dist (relative paths, host anywhere)
npm run assets:build   # regenerate the .glb models with Blender (tools/assets/README.md)
npm run assets:check   # validate the manifest and models
```

While `npm run dev` is running, `http://localhost:5180/viewer.html` shows every model, the first-person arms for each weapon and the operator's animations.

URL options: `?seed=12` builds a different island, `?size=1500` builds a 1.5 km island, and `?return=https://…` adds a **Return to game hall** button. The VibeGame lobby portal passes `return` automatically.

## Controls

| Key | Action |
| --- | --- |
| WASD, mouse | Move, look |
| LMB / RMB | Fire / aim down sights |
| Space | Jump, or vault onto a ledge in front of you |
| Shift / C | Sprint / crouch |
| R | Reload |
| F or E | Pick up / open crate |
| Q, 1, 2, wheel | Swap weapons |
| X or 4 | Apply armor plate |
| H or 5 | Use medkit |
| MMB | Ping where you're looking |
| M | Full map (click to ping) |
| Esc | Pause and settings |

## Layout

```
shared/src/   Deterministic rules used by the client and the future server:
              weapons.ts (7 guns, 5 rarities, damage falloff), rules.ts (health, armor, 8 storm circles),
              map.ts (Kestrel Isle POIs, roads, river, A–H × 1–8 grid), island.ts (heightmap, bridges,
              buildings, trees), loot.ts (loot, crates, caches, dummies), rng.ts
client/src/   types.ts (module contracts), main.ts (wiring),
              assets/ (AssetManager + procedural low-poly fallbacks), world/ (island rendering),
              game/ (input, player, weapons, loot, targets, GameSession), ui/ (HUD, map, menus)
client/public/assets/manifest.json   Registered .glb models (written by tools/assets); missing ones fall back to procedural models
tools/assets/ Blender generators for every model, the Mixamo character packer and the manifest check (see tools/assets/README.md)
server/       Phase 2 (authoritative WebSocket server)
tests/        Vitest unit tests
```

## Adding to the VibeGame game hall

Once HoodZone is published at an HTTPS address, add a slot to `../game-catalog.json`:

```json
{"number":2,"id":"hoodzone","name":"HoodZone","status":"ready","url":"https://<published-hoodzone-url>","description":"Drop onto Kestrel Isle, loot up and battle it out."}
```
