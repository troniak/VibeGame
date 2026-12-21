/** Serve the built game beside its authoritative WebSocket server. No second origin or port needed. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, realpath, readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
};

/** Reject an incomplete Vite build before the host can mark this release healthy. */
export async function verifyGameBuild(root: string): Promise<void> {
  const base = await realpath(root);
  const html = await readFile(resolve(base, 'index.html'), 'utf8');
  const origin = 'http://hoodzone-build.local';
  let scripts = 0;
  for (const tag of html.matchAll(/<(script|link)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    const url = new URL(tag[2], origin);
    if (url.origin !== origin) continue;
    const file = await realpath(resolve(base, '.' + decodeURIComponent(url.pathname)));
    if (!file.startsWith(base + sep)) throw Error('A game asset is outside the build directory.');
    const info = await stat(file);
    if (!info.isFile()) throw Error('A game asset is not a file.');
    if (tag[1].toLowerCase() === 'script') {
      if (info.size === 0) throw Error('The game entry script is empty.');
      scripts++;
    }
  }
  if (!scripts) throw Error('The game build has no local entry script. Run npm run build first.');
}

export function staticGame(root: string) {
  const directory = resolve(root);
  return (req: IncomingMessage, res: ServerResponse): void => {
    const rawPath = (req.url ?? '/').split('?')[0];
    // GameServer owns these routes on the shared HTTP server.
    if (rawPath === '/health' && req.method === 'GET') return;
    if (rawPath === '/ws') { res.writeHead(426, { upgrade: 'websocket' }); res.end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }); res.end(); return;
    }
    void (async () => {
      let path: string;
      try { path = decodeURIComponent(rawPath); } catch { res.writeHead(400); res.end(); return; }
      if (!path.startsWith('/') || path.includes('\\') || path.includes('\0') || path.split('/').some(p => p.startsWith('.'))) {
        res.writeHead(404); res.end(); return;
      }
      const base = await realpath(directory);
      const file = await realpath(resolve(base, '.' + (path === '/' ? '/index.html' : path)));
      if (!file.startsWith(base + sep)) { res.writeHead(404); res.end(); return; }
      const info = await stat(file);
      if (!info.isFile()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {
        'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'content-length': info.size,
        // Vite names built assets by content; revalidate entry points and unversioned public assets.
        'cache-control': /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache',
        'x-content-type-options': 'nosniff',
      });
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = createReadStream(file);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    })().catch(() => { if (!res.headersSent) res.writeHead(404); res.end(); });
  };
}
