"""
Render preview images of exported .glb files (imports the glb back, so it checks the export too).

    npm run assets:preview -- --out /tmp/previews                  # every model in the manifest
    npm run assets:preview -- --out /tmp/p --only weapons/ranger,characters/operator
    npm run assets:preview -- --out /tmp/p --only characters/operator --clips idle,run,death

Characters render one image per clip (frame 1, or `clip@frame`). Workbench is used, so it is fast
and needs no GPU.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.normpath(os.path.join(HERE, '..', '..', 'client', 'public', 'assets'))


def clear():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.actions, bpy.data.armatures, bpy.data.cameras):
        for b in list(coll):
            coll.remove(b)


def setup(res):
    s = bpy.context.scene
    try:
        s.render.engine = 'BLENDER_WORKBENCH'
    except TypeError as err:  # the enum under-reports; its error lists the real identifiers
        import re
        s.render.engine = next(e for e in re.findall(r"'([A-Z_]+)'", str(err)) if 'WORKBENCH' in e)
    sh = s.display.shading
    sh.light = 'STUDIO'
    sh.color_type = 'MATERIAL'
    sh.show_shadows = True
    sh.show_cavity = True
    sh.cavity_type = 'BOTH'
    sh.show_object_outline = True
    s.render.resolution_x = s.render.resolution_y = res
    s.render.film_transparent = False
    s.world = s.world or bpy.data.worlds.new('w')
    s.display_settings.display_device = s.display_settings.display_device
    s.render.image_settings.file_format = 'PNG'


def frame_camera(direction=(1.0, -1.3, 0.65), pad=1.15):
    pts = []
    for o in bpy.context.scene.objects:
        if o.type == 'MESH' and o.visible_get():
            dg = bpy.context.evaluated_depsgraph_get()
            me = o.evaluated_get(dg).to_mesh()
            mw = o.matrix_world
            pts += [mw @ v.co for v in me.vertices]
            o.evaluated_get(dg).to_mesh_clear()
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    centre, radius = (lo + hi) / 2, max((hi - lo).length / 2, 0.05)
    cam_data = bpy.data.cameras.new('cam')
    cam_data.lens = 50
    cam = bpy.data.objects.new('cam', cam_data)
    bpy.context.scene.collection.objects.link(cam)
    d = Vector(direction).normalized()
    dist = radius * pad / math.tan(cam_data.angle / 2)
    cam.location = centre + d * dist
    cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    cam_data.clip_start, cam_data.clip_end = dist / 100, dist * 10
    bpy.context.scene.camera = cam
    return hi - lo


def render(path):
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print(f'[hz-preview] {path}', flush=True)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True)
    ap.add_argument('--dir', default=ASSETS)
    ap.add_argument('--only', help='comma list of model paths under models/ without .glb')
    ap.add_argument('--clips', default='idle,run,crouch,parachute,downed,crawl,death@30')
    ap.add_argument('--res', type=int, default=420)
    ap.add_argument('--pad', type=float, default=1.15, help='camera framing (smaller = closer)')
    args = ap.parse_args(argv)
    os.makedirs(args.out, exist_ok=True)
    if args.only:
        rels = [f'models/{r}.glb' for r in args.only.split(',')]
    else:
        with open(os.path.join(args.dir, 'manifest.json'), encoding='utf-8') as f:
            rels = [m['url'] for m in json.load(f).get('models', {}).values()]
    for rel in rels:
        clear()
        setup(args.res)
        bpy.ops.import_scene.gltf(filepath=os.path.join(args.dir, rel))
        name = rel.replace('models/', '').replace('/', '_').replace('.glb', '')
        arm = next((o for o in bpy.context.scene.objects if o.type == 'ARMATURE'), None)
        if arm and bpy.data.actions:
            arm.animation_data_create()
            for spec in args.clips.split(','):
                clip, _, frame = spec.partition('@')
                act = bpy.data.actions.get(clip) or next((a for a in bpy.data.actions if a.name.startswith(clip)), None)
                if not act:
                    print(f'[hz-preview] {name}: no clip {clip}')
                    continue
                for o in [o for o in bpy.context.scene.objects if o.type == 'CAMERA']:
                    bpy.data.objects.remove(o)
                arm.animation_data.action = act
                if hasattr(arm.animation_data, 'action_slot') and len(act.slots):
                    arm.animation_data.action_slot = act.slots[0]
                bpy.context.scene.frame_set(int(frame or act.frame_range[0]))
                frame_camera((0.9, -1.4, 0.5), args.pad)
                render(os.path.join(args.out, f'{name}_{clip}.png'))
        else:
            frame_camera((1.0, 0.3, 0.35) if 'weapons' in rel else (1.0, -1.3, 0.75), args.pad)
            render(os.path.join(args.out, f'{name}.png'))


main()
