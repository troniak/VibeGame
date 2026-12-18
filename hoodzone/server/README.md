# HoodZone server (Phase 2)

Phase 2 adds an authoritative Node.js + TypeScript WebSocket (`ws`) server here: a fixed 20–30 Hz tick, Quick Play and custom lobbies, bot AI, storm circles and Duos.

It will import the same deterministic island, loot, weapon and storm tables from `../shared/src`, so the server and the client always agree on the world.
