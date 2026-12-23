# Online hosting

Public game: https://vibegame-hoodzone.onrender.com

Hall portal 2 uses this live URL and supplies the original public/private hall's return link.
Entering from that portal automatically joins a Quick Play queue for the originating hall room.
Friends from the same hall who enter before the shared 30-second countdown ends join the same
match, without copying a separate HoodZone code. Private halls have isolated queues; the public
hall has its own queue. The portal uses the game's existing default Solo mode; choosing Duos
keeps the hall grouping, and friends must choose the same mode. A full or already-started match
has a separate overflow/next queue, preserving the existing cap and match rules.

Opening the game directly keeps its normal menu. For a manual team game, choose **Create Lobby**,
select **Duos** and **Private**, share the six-character HoodZone code, and start after your friend
joins. That match code is separate from the hall room code. Play Again and Quick Play fallbacks
from a hall entry continue using the originating hall queue.

The **Player name** field is visible above both the main menu and waiting room. Save a custom
name (3–16 letters, digits, spaces, `_` or `-`) with **Save name** or Enter. It is remembered on
this device, and friends see changes without a disconnect, a new queue seat or a restarted countdown.
Duplicate names receive a short server-assigned suffix. Names cannot change during an active match.

Open **Settings** from the waiting room or Esc during play. Volume, sensitivity, field of view,
Invert Y, FPS display and quality selections apply immediately and save automatically on this device.
The menu confirms saved changes and reports when browser storage is unavailable. Antialiasing still
needs a reload when switching to or from Low quality, as the menu explains. A new match closes
the waiting-room settings and shows the normal click-to-play screen.

Quick Play preserves the existing 25-player cap. Full batches launch immediately in separate
matches; overflow players queue for another match, and bots fill its empty seats after the existing
30-second countdown. Solo, Duos and private invite lobbies remain separate. Multiplayer regression
tests verify capacity, overflow, bot fill, hall grouping, private-room isolation and independent match inputs.

## Keep the game updated

The `HoodZone online checks` GitHub Actions workflow builds and tests multiplayer on pushes
and pull requests. Once its checks pass on `main`, its deployment job calls the existing HoodZone
service's private Render deploy hook with that exact tested commit. Pull requests never run the
deployment job or receive its secret. The job waits until `/health` reports the tested revision;
a timeout fails the workflow instead of reporting an unverified release.

Store the existing service's hook in the **troniak/VibeGame repository Actions secret** named
`HOODZONE_RENDER_DEPLOY_HOOK`. Keep the hook out of public files, logs and chat. This credential
can trigger deployments of HoodZone only; it does not grant access to the whole Render account.
GitHub collaborators who can modify this repository's workflows can use the secret to deploy it.
The hook targets Render service `srv-dcko0pt6e07s73cr9if0`; preserve that service and its public URL.

The repository-root `render.yaml` specifies Node 24, branch `main`, and one free web-service
instance. Its native Render `autoDeployTrigger` is intentionally `off`: GitHub Actions provides
automatic deployment after checks, including when Render has no connected Git provider. Do not
switch native auto-deploy on as a substitute for the workflow or add the hook to `render.yaml`.
HoodZone source, workflow and `render.yaml` changes run this pipeline; hall-only changes do not
restart this server. Render repeats the build and multiplayer tests before releasing the game:
`npm ci --include=dev && npm run build && npm run test:online`. A failure keeps the previous release.

`GET /health` reports `ok`, live counts and `revision` (Render's running Git commit).
Compare `revision` with the last successful HoodZone deploy's commit. A later hall-only commit
can legitimately leave HoodZone on its previous revision. Verify a source update reaches this
endpoint before claiming automatic updates are active.

## Runtime

`npm start` serves the Vite build, `/ws` and `/health` on `PORT`. The HTTPS client connects to
`wss://<same-host>/ws`; no separate server override is needed. `npm run server` retains the
existing development-only server. Run `npm run build` first.

The production entry checks that the built HTML and its local scripts/styles exist before it
opens the server. An incomplete build fails startup instead of reporting a healthy but broken
game page, so Render can keep the previous working release available.

One process owns active matches; deployments/restarts end them. Keep one instance until match
routing exists. Free instances sleep when idle, so a first visit can take longer. Shared hall
builds remain in the hall's existing database. Preserve this game URL and its portal slot.

## Verify locally

```sh
npm ci --include=dev
npm run build
npm run test:online
PORT=5181 npm start
```

The hosting test checks static assets, traversal protection, caching, health/revision, and two real
WebSocket clients joining a private lobby and the actual simulation. End-to-end tests also cover
the plane drop, Gulag and match results. For a release, repeat the two-player check on the public
server and verify returning to the originating game hall.

`npm run test:online` also checks custom-name validation, queue-safe renaming, saved settings and
audio behavior. With the repository root's Playwright development dependency and Chromium installed,
`npm run test:browser` verifies the actual settings controls, live volume/FOV, reload persistence,
and two browsers seeing a name change without losing their shared queue. `PLAYWRIGHT_MODULE`
and `CHROME_PATH` can point at an existing Playwright and Chrome installation. This test uses
temporary local servers and never changes the public game or your regular browser tabs.
