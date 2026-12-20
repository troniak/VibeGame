"""
Generate HoodZone .glb models with Blender and register them in the client manifest.

Headless (from hoodzone/):
    npm run assets:build                      # all models (finds Blender for you)
    npm run assets:build -- --only weapons    # a group, or keys: weapon:ranger,crate
    blender --background --factory-startup --python tools/assets/build_all.py -- [--only ...] [--out DIR]

Interactive (Blender MCP / the Python console), in a new, unsaved file:
    import sys; sys.path.insert(0, r"<repo>/hoodzone/tools/assets")
    import build_all; build_all.main(["--only", "weapon:ranger", "--keep"])
`--keep` leaves the last model in the scene to inspect. Each model is built in an emptied scene,
so this refuses to run in a file with unsaved changes unless you pass --force.

Groups: weapons, arms, props, loot, nature, vehicles, character (or all).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import bpy  # noqa: E402

from hz import arms, character, core, props, weapons  # noqa: E402

DEFAULT_OUT = os.path.normpath(os.path.join(HERE, '..', '..', 'client', 'public', 'assets'))

WEAPON_IDS = list(weapons.BUILDERS)

# key -> (file under models/, builder, has animations)
MODELS: dict[str, tuple[str, object, bool]] = {
    **{f'weapon:{w}': (f'weapons/{w}.glb', (lambda w=w: weapons.build(w)), False) for w in WEAPON_IDS},
    'arms': ('characters/arms.glb', arms.build, False),
    'character:operator': ('characters/operator.glb', character.build, True),
    **{k: (f'props/{k.replace(":", "-")}.glb', fn, False) for k, fn in props.BUILDERS.items()},
}
for k in ('plane', 'parachute'):
    MODELS[k] = (f'vehicles/{k}.glb', props.BUILDERS[k], False)

GROUPS = {
    'weapons': [f'weapon:{w}' for w in WEAPON_IDS],
    'arms': ['arms'],
    'character': ['character:operator'],
    'loot': [k for k in props.BUILDERS if k.startswith('ammo:')] + ['crate', 'crate-open', 'cache', 'cache-open', 'plate', 'medkit'],
    'nature': ['tree', 'rock'],
    'props': [k for k in props.BUILDERS if k not in ('plane', 'parachute')],
    'vehicles': ['plane', 'parachute'],
}
GROUPS['all'] = list(MODELS)


def resolve(only: str | None) -> list[str]:
    if not only:
        return list(MODELS)
    keys: list[str] = []
    for part in only.split(','):
        part = part.strip()
        found = GROUPS.get(part) or ([part] if part in MODELS else None)
        if not found:
            raise SystemExit(f'unknown model or group: {part!r}. Groups: {", ".join(GROUPS)}; keys: {", ".join(MODELS)}')
        keys += [k for k in found if k not in keys]
    return keys


def update_manifest(out_dir: str, built: dict[str, dict]) -> str:
    path = os.path.join(out_dir, 'manifest.json')
    manifest = {'version': 1, 'models': {}}
    if os.path.exists(path):
        with open(path, encoding='utf-8') as f:
            manifest = json.load(f)
    models = manifest.setdefault('models', {})
    for key, entry in built.items():
        prev = models.get(key, {})
        # Keep hand-tuned fields (scale, rotation, sockets...) of an existing entry.
        models[key] = {**prev, **entry}
    manifest['models'] = dict(sorted(models.items()))
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(manifest, f, indent=2)
        f.write('\n')
    return path


def main(argv: list[str] | None = None) -> dict[str, dict]:
    if argv is None:
        argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    ap = argparse.ArgumentParser(prog='build_all.py')
    ap.add_argument('--only', help='comma list of groups or keys')
    ap.add_argument('--out', default=DEFAULT_OUT, help='client assets folder (holds manifest.json)')
    ap.add_argument('--no-manifest', action='store_true', help='write .glb files only')
    ap.add_argument('--keep', action='store_true', help='leave the last model in the scene')
    ap.add_argument('--force', action='store_true', help='run even if the open file has unsaved changes')
    ap.add_argument('--list', action='store_true')
    args = ap.parse_args(argv)
    if args.list:
        for g, ks in GROUPS.items():
            print(f'{g:10s} {", ".join(ks)}')
        return {}
    if not bpy.app.background and bpy.data.is_dirty and not args.force:
        raise SystemExit('build_all empties the scene for each model: open a new file first, or pass --force')

    keys = resolve(args.only)
    built: dict[str, dict] = {}
    for i, key in enumerate(keys):
        rel, fn, animated = MODELS[key]
        t0 = time.time()
        core.reset_scene()
        fn()
        tris = core.tri_count()
        path = os.path.join(args.out, 'models', rel)
        core.export_glb(path, animations=animated)
        built[key] = {'url': f'models/{rel}'}
        print(f'[hz-assets] {key:22s} -> models/{rel}  ({tris} tris, {time.time() - t0:.1f}s)', flush=True)
        if i == len(keys) - 1 and args.keep:
            break
    if not args.keep:
        core.reset_scene()
    if not args.no_manifest:
        print(f'[hz-assets] manifest: {update_manifest(args.out, built)}')
    return built


if __name__ == '__main__':
    main()
