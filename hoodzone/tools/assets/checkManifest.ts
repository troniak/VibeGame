/**
 * Integrity check for client/public/assets/manifest.json and the .glb files it lists.
 * Run with `npm run assets:check` (tests/assets.test.ts). Errors fail the check; warnings don't.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { ARM_NODES, CHARACTER_CLIPS, isAssetKey } from '../../client/src/assets/keys';

export interface GltfJson {
  asset?: { version?: string };
  nodes?: { name?: string; skin?: number; mesh?: number; children?: number[] }[];
  skins?: unknown[];
  animations?: { name?: string }[];
  buffers?: { byteLength: number; uri?: string }[];
  meshes?: unknown[];
}

export interface CheckResult { errors: string[]; warnings: string[] }

/** Parse a binary glTF: validates the header and chunk layout, returns the JSON chunk. */
export function readGlb(file: string): GltfJson {
  const buf = readFileSync(file);
  if (buf.length < 20 || buf.toString('latin1', 0, 4) !== 'glTF') throw new Error('not a binary glTF (bad magic)');
  const version = buf.readUInt32LE(4);
  if (version !== 2) throw new Error(`glTF version ${version}, expected 2`);
  if (buf.readUInt32LE(8) !== buf.length) throw new Error(`header length ${buf.readUInt32LE(8)} != file size ${buf.length}`);
  const jsonLen = buf.readUInt32LE(12);
  if (buf.toString('latin1', 16, 20) !== 'JSON') throw new Error('first chunk is not JSON');
  const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen).trimEnd()) as GltfJson;
  const binStart = 20 + jsonLen;
  const binLen = binStart + 8 <= buf.length && buf.toString('latin1', binStart + 4, binStart + 8) === 'BIN\0' ? buf.readUInt32LE(binStart) : 0;
  const embedded = json.buffers?.find(b => !b.uri);
  if (embedded && embedded.byteLength > binLen) throw new Error(`buffer needs ${embedded.byteLength} bytes, BIN chunk has ${binLen}`);
  return json;
}

const SOCKET_NODE = /^socket[_:\-.]?(muzzle|grip|support|optic|ads|weapon)(?:[_\-.]?anchor)?$/i;

function socketsIn(json: GltfJson): Set<string> {
  const out = new Set<string>();
  for (const n of json.nodes ?? []) {
    const m = SOCKET_NODE.exec(n.name ?? '');
    if (m) out.add(m[1].toLowerCase());
  }
  return out;
}

function listGlbs(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(f => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return listGlbs(p, base);
    return /\.(glb|gltf)$/i.test(f) ? [path.relative(base, p).split(path.sep).join('/')] : [];
  });
}

export function checkManifest(assetsDir: string): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const manifestPath = path.join(assetsDir, 'manifest.json');
  let manifest: { version?: number; models?: Record<string, { url?: unknown; sockets?: Record<string, unknown> }> };
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return { errors: [`manifest.json: ${(err as Error).message}`], warnings };
  }
  if (manifest.version !== 1) errors.push(`manifest.json: version ${manifest.version}, expected 1`);
  const models = manifest.models ?? {};
  const used = new Set<string>();

  for (const [key, def] of Object.entries(models)) {
    const where = `${key}`;
    if (!isAssetKey(key)) { errors.push(`${where}: unknown asset key`); continue; }
    if (typeof def?.url !== 'string' || !def.url) { errors.push(`${where}: missing url`); continue; }
    const file = path.join(assetsDir, def.url);
    used.add(path.relative(path.join(assetsDir, 'models'), file).split(path.sep).join('/'));
    if (!existsSync(file)) { errors.push(`${where}: ${def.url} does not exist`); continue; }
    if (!def.url.endsWith('.glb')) { warnings.push(`${where}: ${def.url} is not a .glb, only checked that it exists`); continue; }
    let json: GltfJson;
    try {
      json = readGlb(file);
    } catch (err) {
      errors.push(`${where}: ${def.url}: ${(err as Error).message}`);
      continue;
    }
    if (!json.meshes?.length) errors.push(`${where}: ${def.url} has no meshes`);
    const names = new Set((json.nodes ?? []).map(n => n.name ?? ''));
    const sockets = socketsIn(json);
    for (const s of Object.keys(def.sockets ?? {})) sockets.add(s);

    if (key.startsWith('weapon:')) {
      for (const s of ['muzzle', 'grip', 'optic', 'ads']) if (!sockets.has(s)) errors.push(`${where}: no ${s} socket (node socket_${s} or manifest "sockets")`);
      if (!sockets.has('support')) warnings.push(`${where}: no support socket; the left hand position will be guessed`);
    } else if (key === 'arms') {
      for (const n of ARM_NODES) if (!names.has(n)) errors.push(`${where}: missing node ${n}`);
    } else if (key === 'target') {
      for (const n of ['part_head', 'part_body']) if (!names.has(n)) warnings.push(`${where}: no ${n} node; headshots use a height band`);
    } else if (key === 'character:operator') {
      if (!json.skins?.length) errors.push(`${where}: not skinned (no glTF skins)`);
      const clips = new Set((json.animations ?? []).map(a => (a.name ?? '').toLowerCase()));
      if (!clips.has('idle')) errors.push(`${where}: no "idle" animation`);
      const missing = CHARACTER_CLIPS.filter(c => !clips.has(c));
      if (missing.length && clips.has('idle')) warnings.push(`${where}: missing clips ${missing.join(', ')} (idle is used instead)`);
      if (!sockets.has('weapon') && ![...names].some(n => /RightHand$/.test(n))) errors.push(`${where}: no socket_weapon and no RightHand bone to hold a weapon`);
    }
  }

  for (const f of listGlbs(path.join(assetsDir, 'models'))) {
    if (!used.has(f)) warnings.push(`models/${f} is not listed in manifest.json`);
  }
  return { errors, warnings };
}
