#!/usr/bin/env node
/**
 * Run a tools/assets/*.py script in headless Blender:
 *   node tools/assets/blender.mjs <script.py> [script args...]
 * Blender is found from $BLENDER, then `blender` on PATH, then the usual install folders
 * (macOS app, Windows, and a Windows install seen from WSL, with paths translated by wslpath).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [script, ...rest] = process.argv.slice(2);
if (!script) {
  console.error('usage: node tools/assets/blender.mjs <script.py> [args...]');
  process.exit(2);
}

function onPath(cmd) {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null;
}

function newestIn(dir, exe) {
  if (!existsSync(dir)) return null;
  const versions = readdirSync(dir).filter(d => /^Blender/i.test(d)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const v of versions) {
    const p = path.join(dir, v, exe);
    if (existsSync(p)) return p;
  }
  return null;
}

function findBlender() {
  if (process.env.BLENDER) return process.env.BLENDER;
  return onPath('blender')
    ?? (existsSync('/Applications/Blender.app/Contents/MacOS/Blender') ? '/Applications/Blender.app/Contents/MacOS/Blender' : null)
    ?? newestIn('C:\\Program Files\\Blender Foundation', 'blender.exe')
    ?? newestIn('/mnt/c/Program Files/Blender Foundation', 'blender.exe');
}

const blender = findBlender();
if (!blender) {
  console.error('Blender not found. Install Blender 4.2+ or set BLENDER=/path/to/blender.');
  process.exit(1);
}

// A Windows blender.exe launched from WSL needs Windows paths.
const wslToWin = process.platform === 'linux' && blender.toLowerCase().endsWith('.exe');
const toBlenderPath = p => (wslToWin ? execFileSync('wslpath', ['-w', p], { encoding: 'utf8' }).trim() : p);

const scriptPath = path.resolve(here, script);
// Translate the values of path-like flags.
const PATH_FLAGS = new Set(['--out', '--src', '--glb', '--dir']);
const args = rest.filter(a => a !== '--').map((a, i, all) => (i > 0 && PATH_FLAGS.has(all[i - 1]) ? toBlenderPath(path.resolve(a)) : a));

console.log(`[hz-assets] ${blender}`);
const r = spawnSync(blender, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', toBlenderPath(scriptPath), '--', ...args], { stdio: 'inherit' });
process.exit(r.status ?? 1);
