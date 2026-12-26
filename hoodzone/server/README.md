# HoodZone server

The authoritative server for Kestrel Isle matches (Phase 2 multiplayer, Phase 3 plane drop and Gulag): JSON over WebSocket, one Node process, no database.
The server runs the simulation. Clients send inputs and render the snapshots they get back.

## Run it

```sh
cd hoodzone
npm run server        # ws://localhost:5181/ws, health on http://localhost:5181/health
npm run server:dev    # same, restarts on file changes (tsx watch)
PORT=8080 npm run server
npm run dev           # client on :5180; Vite proxies /ws to :5181
```

Ctrl-C (SIGINT) or SIGTERM stops the server cleanly. A second signal forces it to quit.

## Layout

```
server/src/index.ts           entry: reads PORT, starts GameServer, handles signals
server/src/net/GameServer.ts  HTTP + ws server, routing, the fixed-rate match loop, heartbeat
server/src/net/Connection.ts  one socket: identity, token-bucket rate limit, send helpers
server/src/net/validate.ts    parseClientMessage(): strict checks of every ClientMessage
server/src/lobby/             identity (hello checks, unique names), LobbyManager (Quick Play, custom lobbies, codes)
server/src/match/             Match: fixed tick, inputs to state to snapshots
server/src/bots/              bot brains
server/src/contracts.ts       interfaces between these modules
shared/src/protocol.ts        wire types shared with the client
```

## Message flow

1. The client connects to `/ws` and must send `hello {v, id, name}` first.
   - Any other message before that gets `error bad-hello`. A different `v` gets `error version`.
   - The server replies `welcome {id, name, time}`. The name can get a `#2` suffix so that it is unique among connected players.
   - If the same `id` connects again, the older socket is closed (code 4000) and the newer one keeps the lobby seat.
2. Lobby messages: `quickPlay`, `createLobby`, `joinLobby` (case-insensitive code), `listLobbies`, `updateLobby`,
   `startLobby` and `leaveLobby`. After every change, each member receives the current `lobby` view. A player who leaves
   gets `lobbyLeft`. Lobby errors arrive as `error {code}`, with the codes `not-found`, `full`, `not-host`, `in-match` and `not-in-lobby`.
   Quick Play launches after `QUICK_PLAY_COUNTDOWN` seconds and fills the empty seats with bots. A custom lobby launches when the host sends `startLobby`.
3. On launch the server creates a `Match` with the humans, the bots and a random seed. It then sends each human `matchStart`,
   which includes the plane route (`plane`).
4. In a match the client sends `input {inputs: PlayerInput[]}` batches of 30 or fewer. One loop at `TICK_RATE` (30 Hz)
   steps every match and sends each human a `snapshot`. When the match ends, every human gets `matchEnd`, and the
   match is dropped 5 s later. `leaveMatch` or closing the socket marks the player as disconnected in the match.
   After `matchEnd` the client may send `quickPlay` or `joinLobby` straight away (Play Again): a finished match no longer
   counts as `in-match`.
5. `ping {at}` can be sent at any time. The reply is `pong {at, time}`, where `time` is the server clock, for RTT and clock offset.

## Match flow (Phase 3)

1. Everyone starts aboard the plane (`MoveState.air = 'plane'`, `Snapshot.planeT` = route seconds). Riders can't be seen,
   hit or hurt by the storm. Space after `plane.doorsOpen` ejects; everyone left aboard is ejected at `plane.ejectAt`.
2. Freefall and parachute run in the shared `stepAir` (client prediction replays the same inputs). Space opens the chute
   after at least 0.4 s of freefall; it opens by itself 90 m above the ground. Nobody airborne can fire, reload, heal or loot.
   If a connected player's inputs stop arriving mid-air for more than 0.25 s, the server keeps them falling on idle inputs.
3. With `config.gulag`, a human's first full elimination while the Gulag is open queues them (`SelfSnap.zone = 'gulag'`).
   Two queued humans fight each other; a lone one gets a stand-in bot (`gulag-bot-<n>`) after 8 s. Each round is its
   own space: 3 s countdown, 60 s fight (timeout: more hp + armor wins), 3 s result. The winner redeploys by parachute
   inside the safe circle. The Gulag closes (`Snapshot.gulagOpen = false`) when Circle 3 starts shrinking; anyone still
   queued is out.
   On the island everyone is downed at 0 HP (Solo too) and bleeds out for `BLEED_OUT_SECONDS`; only the Gulag eliminates
   at 0 HP. `BTN.medkit` while downed is the one self-revive attempt per down (`SELF_REVIVE_CHANCE`, rolled by the
   server; a failure keeps the medkit). Next to a downed teammate it revives them at full HP (`medkit-revive`).
4. The match ends when at most one team is still up on the island (alive or downed). `MatchResult` has placement, kills, winners,
   `damageDealt` and `survivalSeconds`.

## Safety

- All input passes `parseClientMessage`, which checks types, finite numbers, the size of the input batch, the button
  bits, string lengths and the LobbyConfig shape. Messages larger than 16 KB are rejected, and the ws `maxPayload` is 16 KB too.
  Malformed messages get `error bad-message`.
- Each connection has a token bucket of 120 messages/s. Extra messages are dropped and the client gets
  `error rate-limit`. If 120 or more messages are dropped within one second, the socket is closed (1008).
- Every handler runs inside try/catch, so a bad message or a module bug answers with an error and does not crash the process.
  If a match throws during `step()`, that match is ended and the others keep running.
- Heartbeat: the server sends a ws-level ping every 10 s. Sockets that miss 2 pings in a row are terminated.

## The match loop

The loop uses one `setTimeout` timer that tracks when the next tick is due. That keeps the average rate at exactly 30 Hz
even when timers fire late. If the process falls behind, it catches up by at most 5 ticks per wake-up and then resets
its schedule, so it never spirals. `LobbyManager.tick()` runs once per second from the same loop.

## Deployment notes

- Run it as a single long-lived Node 20+ process, for example `node --import tsx server/src/index.ts`, `npm run server`
  under systemd or pm2, or a small container. Matches live in memory, so a restart ends them. Stop with SIGTERM, which shuts down gracefully.
- Put it behind a TLS-terminating reverse proxy (nginx, Caddy, a cloud load balancer) so that browsers on an HTTPS page can connect over
  `wss://`. Forward `/ws` with the WebSocket upgrade headers, and set an idle timeout above the 10 s heartbeat.
  Example for nginx: `proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`.
- Point health checks at `GET /health`. It returns `{ok, players, lobbies, matches}` (`lobbies` counts the public custom lobbies).
- One process handles all lobbies and matches, and there is no shared state between processes. To scale, run several instances
  and route each player to one of them. Do not load-balance the sockets of a single lobby across instances.
- `GameServer` can also attach to an existing `http.Server` (`new GameServer({ server })`), for example to serve the built
  client from the same origin. It then answers only `/health` and `/ws` and leaves the other routes to the host app.
