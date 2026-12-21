import { setTimeout as delay } from 'node:timers/promises';

const revision = process.env.EXPECTED_REVISION;
const hook = process.env.HOODZONE_RENDER_DEPLOY_HOOK;
const serviceId = 'srv-dcko0pt6e07s73cr9if0';
const healthUrl = 'https://vibegame-hoodzone.onrender.com/health';

async function deploy() {
  if (!/^[a-f0-9]{40}$/.test(revision || '')) throw new Error('Expected GitHub revision is missing or invalid.');
  if (!hook) throw new Error('Add the HOODZONE_RENDER_DEPLOY_HOOK repository secret before deploying.');
  let url;
  try { url = new URL(hook); } catch { throw new Error('The HoodZone deploy hook is invalid.'); }
  if (url.origin !== 'https://api.render.com' || url.pathname !== `/deploy/${serviceId}` ||
      url.username || url.password || url.hash || !url.searchParams.get('key') ||
      [...url.searchParams.keys()].some(key => key !== 'key')) {
    throw new Error('The deploy hook must belong to the existing HoodZone Render service.');
  }
  // Deploy exactly the commit that passed this workflow's multiplayer checks.
  url.searchParams.set('ref', revision);
  let response;
  try {
    response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000) });
  } catch {
    // Never log request errors containing the private hook URL.
    throw new Error('Could not contact the HoodZone deploy hook. Check Render before retrying.');
  }
  if (!response.ok) throw new Error(`Render rejected the deployment (HTTP ${response.status}).`);
  await response.body?.cancel();
  console.log(`Requested HoodZone release ${revision}. Waiting for its public health check.`);
  const deadline = Date.now() + 12 * 60_000;
  let lastRevision;
  while (Date.now() < deadline) {
    try {
      const healthResponse = await fetch(healthUrl, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
      if (healthResponse.ok) {
        const health = await healthResponse.json();
        if (health.ok && health.revision === revision) {
          console.log(`Verified: HoodZone is healthy and running ${revision}.`);
          return;
        }
        if (health.revision && health.revision !== lastRevision) {
          lastRevision = health.revision;
          console.log(`Render is still serving the previous release; waiting for ${revision.slice(0, 7)}.`);
        }
      }
    } catch {
      // A cold start or the release transition can temporarily interrupt the health check.
    }
    await delay(10_000);
  }
  throw new Error('The tested HoodZone revision did not become healthy within 12 minutes. Check Render deploy logs.');
}

deploy().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
