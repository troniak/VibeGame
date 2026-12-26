"""
The HoodZone operator: an original low-poly soldier (CC0, made by these scripts) on a skeleton
with Mixamo bone names, so client code and the Mixamo packer treat it like a Mixamo character.

Two skinned meshes share the armature: part_body and part_head (helmet, face, neck), which the
client uses for headshots. Every vertex is weighted 1.0 to one bone (rigid low-poly skinning).
Ten actions are keyframed procedurally: idle, run, sprint, crouch, jump, fall, parachute,
downed, crawl, death. A `socket_weapon` empty rides on the right hand.

Pose numbers are game-space Euler angles in degrees (X = the character's left, Y up, Z forward;
X rotation first), each relative to the parent bone. Positive X tips a hanging limb backward and
a torso forward.
"""
from __future__ import annotations

import math

import bpy
from mathutils import Euler, Matrix, Quaternion, Vector

from . import core as c
from . import rig

P = 'mixamorig:'

# name: (head, tail, parent) in game space, T-pose, facing +Z.
BONES = {
    'Hips': ((0, 0.98, 0), (0, 1.08, 0), None),
    'Spine': ((0, 1.08, 0), (0, 1.2, 0), 'Hips'),
    'Spine1': ((0, 1.2, 0), (0, 1.32, 0), 'Spine'),
    'Spine2': ((0, 1.32, 0), (0, 1.48, 0), 'Spine1'),
    'Neck': ((0, 1.48, 0), (0, 1.58, 0), 'Spine2'),
    'Head': ((0, 1.58, 0), (0, 1.82, 0), 'Neck'),
}
for side, s in (('Left', 1), ('Right', -1)):
    BONES.update({
        f'{side}Shoulder': ((s * 0.05, 1.44, 0), (s * 0.18, 1.44, 0), 'Spine2'),
        f'{side}Arm': ((s * 0.18, 1.44, 0), (s * 0.46, 1.44, 0), f'{side}Shoulder'),
        f'{side}ForeArm': ((s * 0.46, 1.44, 0), (s * 0.71, 1.44, 0), f'{side}Arm'),
        f'{side}Hand': ((s * 0.71, 1.44, 0), (s * 0.87, 1.44, 0), f'{side}ForeArm'),
        f'{side}UpLeg': ((s * 0.1, 0.94, 0), (s * 0.1, 0.52, 0), 'Hips'),
        f'{side}Leg': ((s * 0.1, 0.52, 0), (s * 0.1, 0.09, 0), f'{side}UpLeg'),
        f'{side}Foot': ((s * 0.1, 0.09, 0), (s * 0.1, 0.03, 0.12), f'{side}Leg'),
        f'{side}ToeBase': ((s * 0.1, 0.03, 0.12), (s * 0.1, 0.03, 0.2), f'{side}Foot'),
    })


# ------------------------------------------------------------------ mesh
def _materials():
    return dict(
        camo=c.mat('op_camo', 0x5a6248, 0.95),
        camo_dark=c.mat('op_camo_dark', 0x464c38, 0.95),
        vest=c.mat('op_vest', 0x3b3f33, 0.85),
        pouch=c.mat('op_pouch', 0x6b6448, 0.9),
        boot=c.mat('op_boot', 0x1f1e1b, 0.7),
        glove=c.mat('op_glove', 0x2c2b25, 0.85),
        skin=c.mat('op_skin', 0xb98a6a, 0.7),
        helmet=c.mat('op_helmet', 0x4c5440, 0.6, 0.15),
        visor=c.mat('op_visor', 0x1d2a30, 0.1, 0.5, emissive=0.15),
        strap=c.mat('op_strap', 0x151515, 0.8),
    )


def _limb(bone, r0, r1, m, seg=8):
    """A tapered cylinder along a bone, in game space."""
    h, t, _ = BONES[bone]
    h, t = Vector(h), Vector(t)
    d = t - h
    o = c.cyl(r0, d.length, m, seg=seg, radius2=r1, smooth=True)
    rot = c.g2b((0, 0, 1)).rotation_difference(c.g2b(d.normalized())).to_matrix().to_4x4()
    o.matrix_world = Matrix.Translation(c.g2b((h + t) / 2)) @ rot
    return o


def _parts(m):
    """[(bone, object)] for the body, and the same for the head."""
    body, head = [], []
    B = lambda bone, o: body.append((bone, o))  # noqa: E731
    # Pelvis and torso.
    B('Hips', c.box((0.34, 0.18, 0.21), m['camo'], (0, 0.97, 0)))
    B('Hips', c.box((0.36, 0.05, 0.23), m['strap'], (0, 1.05, 0)))             # belt
    B('Hips', c.box((0.1, 0.1, 0.06), m['pouch'], (0.14, 1.0, -0.12)))        # dump pouch
    B('Spine', c.box((0.31, 0.14, 0.19), m['camo'], (0, 1.14, 0)))
    B('Spine1', c.box((0.36, 0.14, 0.22), m['camo'], (0, 1.26, 0)))
    B('Spine2', c.box((0.42, 0.2, 0.23), m['camo'], (0, 1.39, 0)))
    B('Spine1', c.box((0.38, 0.3, 0.27), m['vest'], (0, 1.3, 0)))              # plate carrier
    for x in (-0.11, 0, 0.11):
        B('Spine1', c.box((0.09, 0.11, 0.05), m['pouch'], (x, 1.22, 0.155)))  # mag pouches
    B('Spine2', c.box((0.3, 0.24, 0.12), m['pouch'], (0, 1.32, -0.18)))       # back pack
    B('Spine2', c.box((0.06, 0.05, 0.26), m['vest'], (0.17, 1.48, 0)))         # shoulder straps
    B('Spine2', c.box((0.06, 0.05, 0.26), m['vest'], (-0.17, 1.48, 0)))
    B('Neck', _limb('Neck', 0.055, 0.05, m['skin']))
    for side in ('Left', 'Right'):
        B(f'{side}Shoulder', _limb(f'{side}Shoulder', 0.06, 0.065, m['camo']))
        B(f'{side}Arm', _limb(f'{side}Arm', 0.062, 0.05, m['camo']))
        B(f'{side}ForeArm', _limb(f'{side}ForeArm', 0.048, 0.038, m['camo_dark']))
        s = 1 if side == 'Left' else -1
        B(f'{side}Hand', c.box((0.11, 0.06, 0.09), m['glove'], (s * 0.765, 1.44, 0)))
        B(f'{side}Hand', c.box((0.05, 0.03, 0.03), m['glove'], (s * 0.73, 1.43, 0.06)))  # thumb
        B(f'{side}UpLeg', _limb(f'{side}UpLeg', 0.09, 0.07, m['camo']))
        B(f'{side}UpLeg', c.box((0.05, 0.12, 0.1), m['pouch'], (s * 0.19, 0.75, 0)))     # thigh pocket
        B(f'{side}Leg', _limb(f'{side}Leg', 0.065, 0.052, m['camo']))
        B(f'{side}Leg', c.box((0.12, 0.11, 0.06), m['vest'], (s * 0.1, 0.5, 0.06)))     # knee pad
        B(f'{side}Leg', c.cyl(0.066, 0.16, m['boot'], (s * 0.1, 0.17, 0), axis='y', seg=8, smooth=True))  # boot shaft
        B(f'{side}Foot', c.box((0.11, 0.1, 0.2), m['boot'], (s * 0.1, 0.05, 0.05)))
        B(f'{side}ToeBase', c.box((0.105, 0.07, 0.09), m['boot'], (s * 0.1, 0.035, 0.17)))
    H = lambda o: head.append(('Head', o))  # noqa: E731
    H(c.sphere(0.11, m['skin'], (0, 1.67, 0.01), (0.9, 1.08, 1), subdiv=2))
    H(c.sphere(0.135, m['helmet'], (0, 1.725, -0.005), (1.0, 0.82, 1.05), subdiv=2))
    H(c.box((0.27, 0.035, 0.27), m['helmet'], (0, 1.68, -0.01)))               # helmet brim
    H(c.box((0.17, 0.05, 0.04), m['visor'], (0, 1.67, 0.105)))                  # goggles
    H(c.box((0.2, 0.012, 0.012), m['strap'], (0, 1.67, 0.1)))
    H(c.box((0.12, 0.07, 0.07), m['camo_dark'], (0, 1.585, 0.06)))              # face wrap
    return body, head


def _skinned(parts, name, arm):
    """Join parts into one mesh with one fully-weighted vertex group per bone, skinned to `arm`."""
    objs = []
    for bone, o in parts:
        o.vertex_groups.new(name=P + bone).add(range(len(o.data.vertices)), 1.0, 'REPLACE')
        objs.append(o)
    with bpy.context.temp_override(active_object=objs[0], selected_editable_objects=objs, selected_objects=objs):
        bpy.ops.object.join()
    obj = objs[0]
    obj.name = obj.data.name = name
    with bpy.context.temp_override(active_object=obj, selected_editable_objects=[obj], selected_objects=[obj]):
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    obj.parent = arm
    mod = obj.modifiers.new('armature', 'ARMATURE')
    mod.object = arm
    return obj


def _armature():
    data = bpy.data.armatures.new('operator_rig')
    arm = c.link(bpy.data.objects.new('operator', data))
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    for name, (h, t, parent) in BONES.items():
        b = data.edit_bones.new(P + name)
        b.head, b.tail = c.g2b(h), c.g2b(t)
        b.roll = 0
        if parent:
            b.parent = data.edit_bones[P + parent]
            b.use_connect = Vector(BONES[parent][1]) == Vector(h)
    bpy.ops.object.mode_set(mode='OBJECT')
    return arm


# ------------------------------------------------------------------ animation
READY = {  # rifle carried at the low ready
    'RightArm': (0, 25, 70), 'RightForeArm': (0, 95, 0), 'RightHand': (-10, 0, 0),
    'LeftArm': (0, -55, -55), 'LeftForeArm': (0, -75, 0), 'LeftHand': (0, 0, 0),
    'LeftUpLeg': (-4, 0, 0), 'RightUpLeg': (-4, 0, 0), 'LeftLeg': (8, 0, 0), 'RightLeg': (8, 0, 0),
    'LeftFoot': (-4, 0, 0), 'RightFoot': (-4, 0, 0),
}


def _legs(p, swing, knee_base, knee_amp, foot):
    out = {}
    for side, off in (('Left', 0.0), ('Right', math.pi)):
        s = math.sin(p + off)
        out[f'{side}UpLeg'] = (-swing * s, 0, 0)
        out[f'{side}Leg'] = (knee_base + knee_amp * max(0.0, math.cos(p + off)), 0, 0)
        out[f'{side}Foot'] = (-foot * s, 0, 0)
    return out


def _ease(t):
    return t * t * (3 - 2 * t)


# Crawl: a wounded forearm crawl, prone. Planted hands and the pushing foot slide back under the body at
# exactly CRAWL_SPEED, so they grip the ground when the game moves a downed player (CROUCH_SPEED *
# DOWNED_SPEED_SCALE in shared/src). The client scales the playback rate with the real speed.
CRAWL_SPEED = 0.6      # m/s
CRAWL_SECONDS = 1.2    # one cycle (CLIP_FRAMES['crawl'] at 30 fps): a pull with each arm
CRAWL_STANCE = 0.55    # share of the cycle a hand is planted (a little overlap between the arms)


def _stride(phase, front, lift):
    """(z, height) of a hand or foot: planted and sliding back at CRAWL_SPEED, then lifted forward again."""
    phase %= 1.0
    travel = CRAWL_SPEED * CRAWL_SECONDS * CRAWL_STANCE
    if phase < CRAWL_STANCE:
        return front - travel * phase / CRAWL_STANCE, 0.0
    u = (phase - CRAWL_STANCE) / (1 - CRAWL_STANCE)
    return front - travel * (1 - _ease(u)), lift * math.sin(math.pi * u)


def _crawl(t):
    """Bone rotations and hips offset for the crawl. The limbs are solved with two-bone IK in game space."""
    p = t * 2 * math.pi
    rx = lambda deg: Matrix.Rotation(math.radians(deg), 3, 'X')  # noqa: E731
    # The torso rocks toward the planted arm; the hips swing the other way. Left hand is planted from t = 0.
    rock = math.sin(p)
    spine = {
        'Hips': (84, 0, 0), 'Spine': (-6, 0, -4 * rock), 'Spine1': (-8, 0, -4 * rock), 'Spine2': (-6, 0, -3 * rock),
        'Neck': (-18, 0, 3 * rock), 'Head': (-20 + 4 * math.cos(2 * p), 0, 5 * rock),
    }
    hips = Vector((0.015 * rock, 0.165 + 0.012 * math.cos(2 * p), -0.12))
    rot, at = {}, {'Hips': hips}   # posed orientation and head position of each bone, game space

    def place(bone):
        parent = BONES[bone][2]
        if parent:
            at[bone] = at[parent] + rot[parent] @ (Vector(BONES[bone][0]) - Vector(BONES[parent][0]))
        return rot[parent] if parent else Matrix.Identity(3)

    for bone, deg in spine.items():
        rot[bone] = place(bone) @ Euler([math.radians(a) for a in deg], 'XYZ').to_matrix()

    def limb(upper, lower, target, pole):
        """Point two bones so the lower one's tip reaches target, bending toward pole."""
        place(upper)
        a, b = (Vector(BONES[n][1]) - Vector(BONES[n][0]) for n in (upper, lower))
        to = target - at[upper]
        d = min(to.length, (a.length + b.length) * 0.995)
        axis = to.normalized()
        side = (pole - axis * pole.dot(axis)).normalized()
        along = (a.length ** 2 - b.length ** 2 + d * d) / (2 * d)
        joint = at[upper] + axis * along + side * math.sqrt(max(0.0, a.length ** 2 - along ** 2))
        tip = at[upper] + axis * d
        at[lower] = joint
        rot[upper] = a.rotation_difference(joint - at[upper]).to_matrix()
        rot[lower] = b.rotation_difference(tip - joint).to_matrix()

    for side, s, off in (('Left', 1, 0.0), ('Right', -1, 0.5)):
        # Arms: reach ahead, plant the hand, pull the body past it. Elbows out.
        rot[f'{side}Shoulder'] = place(f'{side}Shoulder')
        z, y = _stride(t + off, 0.76, 0.09)
        limb(f'{side}Arm', f'{side}ForeArm', Vector((s * 0.2, 0.05 + y, z)), Vector((s, 0.15, -0.35)))
        place(f'{side}Hand')
        # Palm down, fingers ahead and a little inward; they droop while the hand is in the air.
        rot[f'{side}Hand'] = rx(250 * y) @ Matrix.Rotation(math.radians(-s * 100), 3, 'Y')
    # The right leg pushes along with the left arm, knee out to the side; the hurt left leg just drags.
    z, y = _stride(t, -0.52, 0.03)
    limb('RightUpLeg', 'RightLeg', Vector((-0.2, 0.13 + y, z)), Vector((-1, -0.12, 0.3)))
    rot['RightFoot'] = rx(135)
    limb('LeftUpLeg', 'LeftLeg', Vector((0.15 + 0.015 * rock, 0.06, -0.93 + 0.03 * math.cos(p))), Vector((0.9, 0.1, 0)))
    rot['LeftFoot'] = Matrix.Rotation(math.radians(20), 3, 'Y') @ rx(165)

    out = {}
    for bone, m in rot.items():
        parent = BONES[bone][2]
        rel = rot[parent].inverted() @ m if parent else m
        out[bone] = tuple(math.degrees(a) for a in rel.to_euler('XYZ'))
    return out, tuple(hips - Vector(BONES['Hips'][0]))


def pose(clip: str, t: float) -> tuple[dict, tuple]:
    """Bone rotations (degrees) and a hips offset (metres, game space) for a clip at phase t in [0, 1]."""
    if clip == 'crawl':
        return _crawl(t)
    p = t * 2 * math.pi
    r = dict(READY)
    hips = (0.0, 0.0, 0.0)
    if clip == 'idle':
        r['Spine1'] = (1.5 * math.sin(p), 0, 0)
        r['Head'] = (0, 4 * math.sin(p), 0)
        hips = (0, -0.01 - 0.006 * math.sin(p), 0)
    elif clip in ('run', 'sprint'):
        k = 1.35 if clip == 'sprint' else 1.0
        r.update(_legs(p, 34 * k, 18, 55 * k, 12))
        r['Spine'] = ((10 if clip == 'run' else 22), 6 * math.sin(p), 0)
        r['Spine2'] = (0, -8 * math.sin(p), 0)
        hips = (0, -0.04 + 0.035 * abs(math.cos(p)), 0)
        if clip == 'sprint':  # weapon swung across the chest
            r['RightArm'] = (0, 10, 75)
            r['RightForeArm'] = (0, 110, 0)
    elif clip == 'crouch':
        r.update({'LeftUpLeg': (-75, -8, 0), 'RightUpLeg': (-75, 8, 0), 'LeftLeg': (115, 0, 0), 'RightLeg': (115, 0, 0),
                  'LeftFoot': (-40, 0, 0), 'RightFoot': (-40, 0, 0), 'Spine': (22 + 1.5 * math.sin(p), 0, 0)})
        hips = (0, -0.36 - 0.005 * math.sin(p), -0.05)
    elif clip == 'jump':
        tuck = math.sin(math.pi * t)
        r.update({f'{s}UpLeg': (-45 * tuck - 5, 0, 0) for s in ('Left', 'Right')})
        r.update({f'{s}Leg': (70 * tuck + 8, 0, 0) for s in ('Left', 'Right')})
        r['Spine'] = (10 * tuck, 0, 0)
    elif clip == 'fall':
        r.update(_legs(p, 12, 25, 20, 10))
        r['Spine'] = (-6, 0, 0)
        r['LeftArm'] = (0, -45, -35 + 6 * math.sin(p))
    elif clip == 'parachute':
        sway = math.sin(p)
        r.update({'RightArm': (0, 15, -55 + 4 * sway), 'RightForeArm': (0, 20, -35),
                  'LeftArm': (0, -15, 55 - 4 * sway), 'LeftForeArm': (0, -20, 35)})
        r.update(_legs(p, 10, 22, 10, 15))
        r['Spine'] = (0, 0, 3 * sway)
    elif clip == 'downed':
        breath = math.sin(p)
        r.update({'LeftUpLeg': (-88, -10, 0), 'LeftLeg': (92, 0, 0), 'LeftFoot': (-8, 0, 0),
                  'RightUpLeg': (-8, 8, 0), 'RightLeg': (98, 0, 0), 'RightFoot': (40, 0, 0),
                  'Spine': (28 + 3 * breath, 0, 0), 'Spine2': (6, 0, 0), 'Head': (12, 0, 0),
                  'RightArm': (0, 45, 72), 'RightForeArm': (0, 120, 0),
                  'LeftArm': (0, -35, -70), 'LeftForeArm': (0, -35, 0)})
        hips = (0, -0.48 + 0.01 * breath, 0)
    elif clip == 'death':
        e = _ease(min(1.0, t * 1.15))
        bend = math.sin(math.pi * min(1.0, t * 1.6))
        r['Hips'] = (-88 * e, 12 * e, 0)
        r.update({f'{s}UpLeg': (-25 * bend - 6 * e, 0, (8 if s == 'Left' else -8) * e) for s in ('Left', 'Right')})
        r.update({f'{s}Leg': (60 * bend + 10 * e, 0, 0) for s in ('Left', 'Right')})
        r['RightArm'] = (0, 25 * (1 - e), 70 - 60 * e)
        r['RightForeArm'] = (0, 95 * (1 - e) + 20 * e, 0)
        r['LeftArm'] = (0, -55 * (1 - e), -55 + 45 * e)
        r['LeftForeArm'] = (0, -75 * (1 - e) - 15 * e, 0)
        r['Head'] = (-20 * e, 15 * e, 0)
        hips = (0, -0.82 * e, -0.35 * e)
    return r, hips


CLIP_FRAMES = dict(idle=60, run=20, sprint=16, crouch=60, jump=20, fall=30, parachute=60, downed=60, crawl=36, death=30)


def _key_clip(arm, clip):
    act = bpy.data.actions.new(clip)
    ad = arm.animation_data or arm.animation_data_create()
    ad.action = act
    frames = CLIP_FRAMES[clip]
    step = 2 if frames <= 36 else 4
    # The exporter counts time from frame 0, so a clip keyed from frame 1 holds its first pose for a frame each
    # loop. That would show as a hitch in the steady crawl.
    first = 0 if clip == 'crawl' else 1
    rest = {pb.name: pb.bone.matrix_local.to_3x3() for pb in arm.pose.bones}
    last = {}
    for f in list(range(0, frames, step)) + [frames]:
        t = f / frames
        rots, hips = pose(clip, t)
        for pb in arm.pose.bones:
            short = pb.name[len(P):]
            pb.rotation_mode = 'QUATERNION'
            deg = rots.get(short, (0, 0, 0))
            rel = c.rot_g2b(tuple(math.radians(a) for a in deg))
            q = (rest[pb.name].inverted() @ rel @ rest[pb.name]).to_quaternion()
            if pb.name in last and last[pb.name].dot(q) < 0:
                q = -q
            last[pb.name] = q
            pb.rotation_quaternion = q
            pb.keyframe_insert('rotation_quaternion', frame=f + first, group=pb.name)
            if short == 'Hips':
                pb.location = rest[pb.name].inverted() @ c.g2b(hips)
                pb.keyframe_insert('location', frame=f + first, group=pb.name)
    ad.action = None
    return act


def _rest_pose(arm):
    if arm.animation_data:
        arm.animation_data.action = None
    for pb in arm.pose.bones:
        pb.rotation_mode = 'QUATERNION'
        pb.rotation_quaternion = Quaternion()
        pb.location = Vector()
        pb.scale = Vector((1, 1, 1))
    bpy.context.view_layer.update()


def build() -> None:
    m = _materials()
    arm = _armature()
    body, head = _parts(m)
    _skinned(body, 'part_body', arm)
    _skinned(head, 'part_head', arm)
    actions = {clip: _key_clip(arm, clip) for clip in rig.CLIPS}
    rig.add_weapon_socket(arm, P + 'RightHand', actions['idle'])
    for clip, act in actions.items():
        rig.stash(arm, act, clip)
    _rest_pose(arm)
