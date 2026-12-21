# Online hosting

Public game: https://vibegame-hoodzone.onrender.com

Hall portal 2 uses this live URL and supplies the original public/private hall's return link.
To play together, choose **Create Lobby**, select **Duos** and **Private**, share the six-character
HoodZone code, and start after your friend joins. The match code is separate from the hall room code.

## Keep the game updated

The repository-root `render.yaml` specifies Node 24, branch `main`, one free web-service instance,
and `autoDeployTrigger: commit`. HoodZone source changes trigger a deploy; hall-only changes do
not restart this server. Changes to `render.yaml` or the HoodZone workflow also trigger a deploy.
Render runs `npm ci --include=dev && npm run build && npm run test:online` before releasing the
game. A failed build or multiplayer check keeps the previous working release available. The
`HoodZone online checks` GitHub workflow independently runs the same checks on pushes and pull
requests. Release safety therefore does not depend on Render receiving GitHub check notifications.

In the live Render service, **Settings → Build & Deploy → Auto-Deploy** must also be set to
**On Commit**. A manually created service can otherwise remain on Off even when
the repository's Blueprint requests automatic updates. Automatic deploys require a connected
Git provider. If Render only has a public repository URL, connect the GitHub repository before
enabling auto-deploys. Do not put deploy keys, hooks or credentials in this public repository.

After enabling auto-deploys, use **Manual Deploy → Deploy latest commit** once if the service is
behind. Future HoodZone commits should deploy automatically and pass Render's build and multiplayer
checks before becoming live.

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
