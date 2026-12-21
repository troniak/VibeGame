# Online hosting

Public game: https://vibegame-hoodzone.onrender.com

Hall portal 2 uses this live URL; the match lobby code is shared inside HoodZone.
The `/health` endpoint reports `revision`, the deployed Git commit, for checking automatic updates.

The repository-root `render.yaml` deploys HoodZone's built client and its existing authoritative
WebSocket server as one Node 24 service. `npm start` serves the built game, `/ws` and `/health`
on `PORT`; `npm run server` retains the development-only server. Run `npm run build` first.
No client server override is needed on HTTPS: it connects to `wss://<same-host>/ws`.

## Publish and activate the portal

[Open the prefilled deployment](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2Ftroniak%2FVibeGame).

1. Connect Render to `troniak/VibeGame`, branch `main`, and deploy the Blueprint.
   It selects the free plan and a single instance. Free instances sleep while idle, so the first
   visit may take longer. An always-on paid instance is optional and needs the owner's approval.
2. Confirm the public HTTPS page loads and `/health` reports `ok: true`.
3. Open two browsers with separate guest identities. Create a private HoodZone lobby in one,
   join its six-character code in the other, start, and confirm both receive the same match.
4. Only after those checks, set slot 2 in the repository-root `game-catalog.json` to the
   verified public HTTPS origin, keep its ID `hoodzone`, and set its status to `ready`.
   The game hall refreshes that catalog automatically. Never replace it with a localhost URL.
5. Enter through the portal and verify the existing `return` link returns to the originating hall.

To play with a friend: choose Create Lobby, select Solo (opponents) or Duos (teammates),
set visibility to Private, share the HoodZone lobby code, then start after your friend joins.
This six-character match code is separate from a game-hall room code.

The `HoodZone online checks` GitHub workflow builds the game and tests real multiplayer on pushes
and pull requests. Render follows `main` and deploys HoodZone source changes only after those
checks pass (`autoDeployTrigger: checksPass`). Hall-only changes do not restart HoodZone. One server process owns the
active matches; deployments/restarts end them. Do not scale to several instances without
adding match routing. Shared game-hall builds remain in the hall's existing database.

## Verify locally

```sh
npm ci --include=dev
npm run build
npm run test:online
PORT=5181 npm start
```

The hosting test serves assets, blocks file traversal, checks caching and health, and connects
two real WebSocket clients through a private lobby into the actual match simulation.
