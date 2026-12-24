# SkyWars

Play portal 3 in the existing public game hall, or open
https://vibegame-skygarden-lobby.hzhou8.chatgpt.site/skywars/.

Sixteen independent players start on separate floating islands. Loot the 60 shared
chests with E or right-click, bridge toward stronger center loot, and eliminate
every other player. SkyWars is solo free-for-all; there are no teams.
There are no beds or respawns. Chests refill at 90 and 180 seconds; a shrinking ring
starts after three minutes. Better chest weapons and armor equip automatically.

Controls match Bedwars: WASD/arrows move, mouse/touchpad looks, Space jumps,
Shift sprints, Ctrl sneaks, Q/left-click attacks or mines, E/right-click places or
uses, I opens inventory, and 1–9 then 0 select ten hotbar slots. B keeps the existing
bridge assist. The original Bedwars combat, athletic bots, personalities, chat and
rendering are reused; the adapter changes their objectives to shared loot and enemies.

## Online matches

This uses the Bedwars authoritative match worker and committed checkpoint/cache
logic, with separate `sky_rooms` and `sky_sessions` tables in the hall's existing D1
database. Full FIFO batches of 16 start immediately. Partial groups launch after
30 seconds with bots filling the remaining spots. Overflow gets a separate match.
Public and private hall queues stay separate. Friends entering from one hall before
its batch launches share the match as opponents. Finished matches automatically
return to the original hall. Solo players can return early at any time; a bot takes
over their spot and the departing player receives a loss.

## Source and updates

`upstream.json` pins the published Bedwars foundation by SHA-256. The compiler loads
the ignored local gzip cache, or downloads the public source on a clean checkout.
`variant-runtime.js` supplies the map, loot, ring and bot objective adapter.
`engine-hooks.js`, `worker.js`, `graph.js` and `prelude.js` compile that same game
into the authoritative server and browser. No existing Bedwars files are rewritten.

When adopting a newly published Bedwars bot revision, run:

```sh
node skywars/sync-bedwars.mjs
npm run check
npm test
```

Review and commit the updated foundation hash with any needed adapter changes, then
republish the existing hall Site. A changed upstream hash deliberately stops a clean
build until it has been reviewed and tested. Do not commit the local gzip cache,
generated engine/HTML, screenshots or databases. The public source download requires
network access; Node 24+ is required for SQLite integration tests.

`tests/skywars-server.mjs` covers actual chest use, shared stock, action replay,
checkpoint restore, natural bot rounds, no respawn, refill/ring, private grouping,
16-player batches, overflow, solo return and authoritative shared profile results. `tests/skywars-browser.cjs` walks
through portal 3 with two independent browsers and checks bot fill, shared loot,
movement, ten hotbar slots and the original-hall return.

SkyWars preserves Bedwars’ balanced, bold, sneaky and careful bot personalities,
including its physical block and ender-pearl clutch behavior. Only their
objectives change to looting and solo opponents. `tests/skywars-bots.mjs` checks
unchanged inherited clutch code, all four personalities, paid rescue attempts
and checkpoint continuity using the real SkyWars simulation.

Online walking/jumping uses Bedwars’ shared client motion code with bounded jump
phase smoothing and swept correction collisions. Incoming builds that intersect
a predicted pose recover the client to a clear position without deleting blocks.
Damage, teleports and match results remain authoritative. The solo HUD is cached,
nameplates update at 20 Hz, and chest/ring details are camera-culled.
`tests/motion-collision.cjs`, `tests/skywars-client.cjs` and
`tests/skywars-latency.cjs` cover bridge edits, collision sweeps, solo spectator
messages, HUD updates, and real walking/jumping under injected network latency.

The unmodified, hash-verified `foundation.html` is vendored source so classmates can build a clean checkout after the live Bedwars game has advanced. Its hash remains pinned in `upstream.json`; the gzip cache and generated output stay ignored. `sync-bedwars.mjs` refreshes the pinned source and cache together only when deliberately updating that foundation.
