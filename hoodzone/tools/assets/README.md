# HoodZone asset pipeline

Blender scripts that generate the game's `.glb` models, plus a packer for Mixamo characters.
Output goes to `client/public/assets/models/` and is registered in
`client/public/assets/manifest.json`. Every key also has a procedural fallback in
`client/src/assets/procedural.ts`, so the game runs even if a model is missing or fails to load.

Requires Blender 4.2 or newer (tested with 5.3). `blender.mjs` finds it from `$BLENDER`, then
`PATH`, then the usual install folders. From WSL it uses a Windows install and translates paths.

```sh
npm run assets:build                          # generate every model and update the manifest
npm run assets:build -- --only weapons,arms   # groups: weapons arms props loot nature vehicles character
npm run assets:build -- --only weapon:heron   # or single keys
npm run assets:build -- --list
npm run assets:check                          # manifest + glb integrity, sockets, clips (vitest)
npm run assets:preview -- --out /tmp/hz       # Blender renders of every model (characters: one per clip)
npm run assets:mixamo                         # pack tools/assets/mixamo/*.fbx into operator.glb
```

To inspect the models in three.js, run `npm run dev` and open `http://localhost:5180/viewer.html`.
It has a lineup of every model, the first-person view of each weapon (hip and aimed) and one
operator per animation clip. Add `&procedural=1` to compare against the fallbacks.

## What gets generated

| Keys | File | Notes |
| --- | --- | --- |
| `weapon:*` (7) | `models/weapons/<id>.glb` | barrel along −Z, grip at the origin; empties `socket_muzzle`, `socket_grip`, `socket_support`, `socket_optic`, `socket_ads` |
| `arms` | `models/characters/arms.glb` | nodes `arm_right` / `arm_left`, hands at their origins; the viewmodel pins them to the grip and support sockets |
| `character:operator` | `models/characters/operator.glb` | skinned, Mixamo bone names, meshes `part_body` + `part_head`, clips `idle run sprint crouch jump fall parachute downed crawl death`, `socket_weapon` on the right hand |
| `ammo:*`, `crate(-open)`, `cache(-open)`, `plate`, `medkit` | `models/props/` | origin at bottom-centre |
| `target`, `tree`, `rock` | `models/props/` | target meshes `part_head` / `part_body` / `part_base` |
| `plane`, `parachute` | `models/vehicles/` | for the Phase 3 drop (not used in game yet) |

Sizes and socket positions match the procedural fallbacks, so ADS alignment, pickup ranges and
hitboxes stay the same whichever model is used. `tests/assets.test.ts` checks that.

## Layout

```
blender.mjs      runs a script in headless Blender
build_all.py     generator entry point (CLI + manifest merge)
pack_mixamo.py   Mixamo FBX -> multi-clip operator.glb
preview.py       renders previews of exported glbs
checkManifest.ts integrity check used by tests/assets.test.ts
hz/core.py       scene reset, materials, primitives in game coordinates, join, glb export
hz/weapons.py    the 7 weapons
hz/arms.py       first-person gloved arms
hz/props.py      loot, target, nature, plane, parachute
hz/character.py  the generated operator: mesh, Mixamo-named skeleton, keyframed clips
hz/rig.py        clip names, NLA stashing, in-place root motion, weapon socket (shared with the packer)
```

All `hz/` helpers take positions in game space (three.js: +Y up, −Z forward, metres), so numbers
can be copied to and from `procedural.ts`.

## Editing interactively (Blender MCP or the Python console)

Open a new, unsaved file. Each model is built in an emptied scene.

```python
import sys; sys.path.insert(0, r"<repo>/hoodzone/tools/assets")
import build_all; build_all.main(["--only", "weapon:ranger", "--keep"])   # leaves it in the scene
```

To pick up changes to a module after editing it, use `importlib.reload(hz.weapons)`. Then run
`build_all.main([...])` again; it exports and updates the manifest.

## Mixamo characters

The generated operator is original, CC0 content made by these scripts. To use a Mixamo
character instead:

1. In Mixamo, upload or pick a character and download it as **FBX Binary, With Skin, T-pose**.
   Save it as `tools/assets/mixamo/character.fbx`.
2. For each clip (`idle run sprint crouch jump fall parachute downed crawl death`), download
   **FBX Binary, Without Skin**, with **In Place** ticked where offered. Save each as
   `tools/assets/mixamo/<clip>.fbx`. Missing clips are skipped (the game plays idle instead).
   Other `*.fbx` files become extra clips.
3. Run `npm run assets:mixamo`. Options: `--src DIR`, `--height 1.8`, `--keep-root-motion`.

The packer scales the rig to the given height on its object transform, so animation curves stay
valid. It strips horizontal hips travel unless you pass `--keep-root-motion`, adds the same
`socket_weapon` as the generated operator (oriented from the idle clip's first frame) and
replaces the `character:operator` manifest entry. FBX files in `mixamo/` are git-ignored: check
each asset's licence before committing a packed glb. To go back to the generated operator, run
`npm run assets:build -- --only character`.
