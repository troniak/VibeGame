# Arena PvP

Portal 4 opens `/pvp/` in the existing VibeGame hall. Choose **Singles** (20 independent fighters) or **Duos** (10 teams of two). Each fighter has one life. The last player or duo standing wins. Friendly fire is disabled for duo partners.

Everyone receives the same iron sword, bow, arrows, iron armor, two golden apples and an ender pearl. The arena is protected. Movement, ten hotbar slots, combat, inherited bot personalities and lag protections come from the maintained Bedwars/SkyWars foundation. This variant does not modify those games or HoodZone.

Queues are separate by mode and originating public/private hall. Full FIFO groups of 20 start immediately; partial groups start after 30 seconds with bots. Overflow gets separate matches. Duos can choose a shared team in the waiting room. Singles may leave early; active Duos may return after elimination or match end. Match completion returns to the originating hall. Authoritative results update the shared profile.

`compile.mjs` replaces the SkyWars variant at its explicit runtime boundary while keeping the pinned foundation and current transport. It writes ignored `generated/` output. Persistent queues and sessions use the append-only `0003_pvp.sql` migration. The server retains conditional committed checkpoints and existing conflict retries.

Run `node build.mjs`, `node tests/pvp-server.mjs` and `node tests/pvp-browser.cjs` from the project root. Existing hall/profile/SkyWars checks also cover the shared hosting changes.
