# VibeGame · Sky Lobby

The first game lobby for Maggie and troniak. A Minecraft-style voxel sky island using the renderer, pixel textures, hotbar design and core controls from Maggie's **Bedwars Recreation**.

## Play

Download this repository (**Code → Download ZIP**), extract it, and open **index.html** in Safari, Chrome, Edge or Firefox. Keep `index.html`, `game.js`, and `style.css` together. No install, account, internet connection or build step is needed to play.

Alternatively, serve this directory with `python3 -m http.server 8000` and open `http://localhost:8000`.

Click **Enter the lobby** to capture the mouse. Press **Esc** to release it and pause. If mouse capture is unavailable, move the pointer over the game to look; J/L and U/O also work.

## Controls

| Control | Action |
| --- | --- |
| WASD or arrow keys | Move |
| Mouse or touchpad movement | Look around |
| 1–9, then 0 | Select one of 10 hotbar slots |
| Mouse wheel | Cycle hotbar slots |
| E or right-click | Place the selected block / use the selected item |
| Hold Q or left-click | Mine / swing the selected tool |
| I or Tab | Open or close inventory |
| Space | Jump |
| Shift | Sprint |
| Ctrl | Sneak; avoid walking off edges |
| J / L | Turn left / right |
| U / O | Look up / down |
| Esc | Pause / leave a menu |

The original Bedwars E/Q bindings are intentional: **E places, Q mines**. The lobby extends the hotbar to 10 slots, with 0 for the tenth.

## What's in the lobby

- Arrival island with an arch, fountain, trees, benches and wool decorations.
- Oak bridge to a builder's terrace with editable starter blocks.
- Upper cloud lookout, reachable by jumping up the stone steps or using the compass.
- Seven infinite building materials, an iron pickaxe, a firework wand and a lobby compass.
- Solid collisions, gravity, jumping, protected foundations and safe return after falling.
- Browser-local autosave for placed and mined blocks, with a confirmed reset option in the pause menu.

Use **0, then E** for the travel compass, **8** for the pickaxe, or **9, then E** for fireworks. Select blocks with 1–7 and press E to build against the face under the crosshair. Hold Q to mine blocks above the foundation. The pickaxe mines faster.

This first version is a **solo lobby**. GitHub collaboration shares the source; it does not yet put players in a shared multiplayer world. Builds save only in the current browser and origin, with a limit of 4,000 changed blocks. Glass uses the same opaque pixel texture as the Bedwars game.

## Source

- `index.html`: full-screen game, menus, inventory and HUD.
- `style.css`: Bedwars-style square panels and ten-slot hotbar.
- `game.js`: standalone WebGL renderer, generated textures, world, physics, ray casting, item actions and persistence. No third-party runtime dependencies.
- `tests/lobby.cjs`: browser integration checks; injects test hooks into the script without exposing them in the shipped game.

## Developer checks

Node.js 20+ is needed only for the optional checks:

```sh
npm install
npx playwright install chromium
npm run check
npm test
```

The integration test starts its own local HTTP server and checks WebGL startup, movement, all ten number bindings, scrolling, collisions, jump, placement and mining through both keyboard and mouse, protected blocks, inventory, compass travel, fireworks, camera controls, saved edits, respawn, pause and a smaller viewport. Screenshots go to the ignored `test-results/` folder.

To use an installed Chrome instead of downloading Chromium, set `CHROME_PATH` to its executable. `LOBBY_URL` can target an already-running local server. The tests use a fresh, temporary browser profile and never touch your normal saved game.
