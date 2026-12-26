"""
Character helpers shared by the generated operator (character.py) and the Mixamo packer
(pack_mixamo.py): clip names, NLA stashing, in-place root motion and the weapon socket.
"""
from __future__ import annotations

import bpy
from mathutils import Matrix, Vector

from . import core as c

CLIPS = ['idle', 'run', 'sprint', 'crouch', 'jump', 'fall', 'parachute', 'downed', 'crawl', 'death']
ONE_SHOT = {'jump', 'death'}


def find_bone(arm: bpy.types.Object, suffix: str) -> str | None:
    """Find a bone whose name ends with `suffix` (mixamorig:RightHand, mixamorig1:RightHand, RightHand...)."""
    for b in arm.data.bones:
        if b.name == suffix or b.name.endswith(':' + suffix) or b.name.endswith('_' + suffix) or b.name.endswith(suffix):
            return b.name
    return None


def stash(arm: bpy.types.Object, action: bpy.types.Action, name: str) -> None:
    """Keep an action on its own muted NLA track so the glTF exporter writes it as a named clip."""
    action.name = name
    action.use_fake_user = True
    ad = arm.animation_data or arm.animation_data_create()
    track = ad.nla_tracks.new()
    track.name = name
    start = int(action.frame_range[0])
    track.strips.new(name, start, action)
    track.mute = True


def make_in_place(action: bpy.types.Action, hips_bone: str) -> None:
    """Remove horizontal root travel from the hips location curves (keeps the vertical bob).

    Mixamo hips bones are Y-up in bone space, so local X and Z are horizontal.
    """
    for fc in _fcurves(action):
        if fc.data_path == f'pose.bones["{hips_bone}"].location' and fc.array_index in (0, 2):
            if not fc.keyframe_points:
                continue
            first = fc.keyframe_points[0].co[1]
            for k in fc.keyframe_points:
                k.co[1] = first
                k.handle_left[1] = first
                k.handle_right[1] = first


def _fcurves(action: bpy.types.Action):
    """Every F-curve of an action (Blender 4.4+ slotted actions keep them in layers/strips/channelbags)."""
    if hasattr(action, 'layers') and len(action.layers):
        for layer in action.layers:
            for strip in layer.strips:
                for bag in getattr(strip, 'channelbags', []):
                    yield from bag.fcurves
        return
    yield from getattr(action, 'fcurves', [])


def add_weapon_socket(arm: bpy.types.Object, hand_bone: str, pose_action: bpy.types.Action | None,
                      along: float = 0.45) -> bpy.types.Object:
    """Add `socket_weapon` parented to the hand bone, oriented so a weapon (barrel -Z, up +Y in
    game space) points along the character's forward (+Z game) in the first frame of `pose_action`.
    """
    ad = arm.animation_data or arm.animation_data_create()
    prev = ad.action
    if pose_action:
        ad.action = pose_action
        if hasattr(ad, 'action_slot') and ad.action_slot is None and len(pose_action.slots):
            ad.action_slot = pose_action.slots[0]
        bpy.context.scene.frame_set(int(pose_action.frame_range[0]))
    bpy.context.view_layer.update()

    pb = arm.pose.bones[hand_bone]
    head = arm.matrix_world @ pb.head
    tail = arm.matrix_world @ pb.tail
    grip = head.lerp(tail, along)
    # Character forward is game +Z; a weapon's barrel is its local -Z, so turn it 180 deg about Y.
    weapon_rot = c.rot_g2b((0, 3.141592653589793, 0)).to_4x4()
    desired = Matrix.Translation(grip) @ weapon_rot

    sock = c.link(bpy.data.objects.new('socket_weapon', None))
    sock.empty_display_size = 0.1
    sock.parent = arm
    sock.parent_type = 'BONE'
    sock.parent_bone = hand_bone
    # Express the socket in the posed bone's frame (bone-parented children hang off the tail).
    bone_world = arm.matrix_world @ pb.matrix @ Matrix.Translation(Vector((0, pb.bone.length, 0)))
    sock.matrix_parent_inverse = Matrix.Identity(4)
    sock.matrix_basis = bone_world.inverted() @ desired

    ad.action = prev
    return sock
