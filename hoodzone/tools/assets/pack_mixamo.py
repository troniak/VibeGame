"""
Pack a Mixamo character and its animation clips into one multi-clip glb:
    client/public/assets/models/characters/operator.glb   (manifest key character:operator)

Put these in tools/assets/mixamo/ (they are not committed: check each asset's licence):
    character.fbx      the skinned character in T-pose ("FBX Binary", "With Skin")
    idle.fbx run.fbx sprint.fbx crouch.fbx jump.fbx fall.fbx parachute.fbx downed.fbx crawl.fbx death.fbx
                       one clip each, "Without Skin", ideally with "In Place" ticked
A missing clip is skipped (the game falls back to idle for it). Extra *.fbx files become extra
clips named after the file.

    npm run assets:mixamo                       # uses tools/assets/mixamo/
    npm run assets:mixamo -- --src ~/Downloads/op --height 1.8 --keep-root-motion

The result keeps Mixamo bone names, gets the same `socket_weapon` on the right hand as the
generated operator, is scaled to --height metres and is registered in the manifest (replacing
the generated operator; run `npm run assets:build -- --only character` to go back).
"""
from __future__ import annotations

import argparse
import glob
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import bpy  # noqa: E402
from mathutils import Matrix  # noqa: E402

from build_all import DEFAULT_OUT, update_manifest  # noqa: E402
from hz import core, rig  # noqa: E402


def import_fbx(path: str) -> list[bpy.types.Object]:
    before = set(bpy.data.objects)
    bpy.ops.import_scene.fbx(filepath=path, automatic_bone_orientation=False, ignore_leaf_bones=False)
    return [o for o in bpy.data.objects if o not in before]


def armature_of(objs):
    return next((o for o in objs if o.type == 'ARMATURE'), None)


def height_of(meshes) -> float:
    zs = [(o.matrix_world @ v.co).z for o in meshes for v in o.data.vertices]
    return max(zs) - min(zs) if zs else 0.0


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    ap = argparse.ArgumentParser(prog='pack_mixamo.py')
    ap.add_argument('--src', default=os.path.join(HERE, 'mixamo'))
    ap.add_argument('--out', default=DEFAULT_OUT)
    ap.add_argument('--height', type=float, default=1.8, help='character height in metres')
    ap.add_argument('--keep-root-motion', action='store_true', help='keep horizontal hips travel')
    ap.add_argument('--no-manifest', action='store_true')
    args = ap.parse_args(argv)

    char_path = os.path.join(args.src, 'character.fbx')
    if not os.path.exists(char_path):
        raise SystemExit(f'missing {char_path}: download your rigged character from Mixamo as FBX "With Skin"')

    core.reset_scene()
    objs = import_fbx(char_path)
    arm = armature_of(objs)
    meshes = [o for o in objs if o.type == 'MESH']
    if not arm or not meshes:
        raise SystemExit('character.fbx must contain an armature and at least one skinned mesh')
    arm.name = 'operator'
    # Drop any animation the character file came with (the 'ACTIONS' export would include it).
    if arm.animation_data:
        arm.animation_data.action = None
    for a in list(bpy.data.actions):
        bpy.data.actions.remove(a)
    hips = rig.find_bone(arm, 'Hips')
    hand = rig.find_bone(arm, 'RightHand')
    if not hips or not hand:
        raise SystemExit('could not find the Hips / RightHand bones (is this a Mixamo rig?)')

    # Scale the whole rig on its object transform, so animation curves (in rig units) stay valid.
    bpy.context.view_layer.update()
    h = height_of(meshes)
    if h > 0:
        arm.scale *= args.height / h
    bpy.context.view_layer.update()
    print(f'[hz-mixamo] character {h:.3f} -> {height_of(meshes):.3f} m, {len(arm.data.bones)} bones')

    # Name the meshes so the client can tell head hits when the head is a separate mesh.
    for o in meshes:
        n = o.name.lower()
        o.name = 'part_head' if any(k in n for k in ('head', 'helmet', 'hair', 'eye')) else 'part_body'

    clips: dict[str, bpy.types.Action] = {}
    files = {os.path.splitext(os.path.basename(p))[0].lower(): p for p in glob.glob(os.path.join(args.src, '*.fbx'))}
    files.pop('character', None)
    for name in rig.CLIPS + sorted(set(files) - set(rig.CLIPS)):
        path = files.get(name)
        if not path:
            if name in rig.CLIPS:
                print(f'[hz-mixamo] no {name}.fbx: skipped (the game uses idle instead)')
            continue
        imported = import_fbx(path)
        src = armature_of(imported)
        original = src.animation_data.action if src and src.animation_data else None
        if not original:
            print(f'[hz-mixamo] {os.path.basename(path)} has no animation: skipped')
        else:
            act = original.copy()
            src.animation_data.action = None
            bpy.data.actions.remove(original)
            if not args.keep_root_motion:
                rig.make_in_place(act, hips)
            clips[name] = act
            print(f'[hz-mixamo] clip {name}: frames {act.frame_range[0]:.0f}-{act.frame_range[1]:.0f}')
        for o in imported:
            bpy.data.objects.remove(o, do_unlink=True)

    if not clips:
        print('[hz-mixamo] warning: no clips found; the character will stand in its bind pose')
    rig.add_weapon_socket(arm, hand, clips.get('idle'))
    for name, act in clips.items():
        rig.stash(arm, act, name)
    if arm.animation_data:
        arm.animation_data.action = None
    for pb in arm.pose.bones:
        pb.matrix_basis = Matrix.Identity(4)

    rel = 'characters/operator.glb'
    core.export_glb(os.path.join(args.out, 'models', rel), animations=True)
    print(f'[hz-mixamo] wrote models/{rel} with clips: {", ".join(clips) or "none"}')
    if not args.no_manifest:
        update_manifest(args.out, {'character:operator': {'url': f'models/{rel}'}})


main()
