"""
Shared bpy helpers for the HoodZone asset generators.

Coordinates: every helper takes positions and rotations in *game space* (three.js: +X right,
+Y up, -Z forward, metres) and converts them to Blender space (+Z up, -Y forward) for you, so
numbers match client/src/assets/procedural.ts and the sockets line up with the procedural
fallbacks. The glTF exporter converts back to Y-up on export.

Game (x, y, z)  ->  Blender (x, -z, y)
"""
from __future__ import annotations

import math
import os
from typing import Iterable, Sequence

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

V3 = Sequence[float]

# Game space -> Blender space (a rotation of +90 deg about X).
G2B = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))


def g2b(p: V3) -> Vector:
    return G2B @ Vector(p)


def rot_g2b(rot: V3) -> Matrix:
    """An XYZ Euler in game space (radians, three.js order) as a Blender-space 3x3 matrix."""
    return G2B @ Euler(rot, 'XYZ').to_matrix() @ G2B.transposed()


# ---------------------------------------------------------------- scene
def reset_scene() -> None:
    """Empty the current file: objects, meshes, materials, armatures, actions."""
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.armatures, bpy.data.actions,
                 bpy.data.curves, bpy.data.images, bpy.data.cameras, bpy.data.lights):
        for block in list(coll):
            coll.remove(block)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 1.0
    scene.render.fps = 30


def link(obj: bpy.types.Object) -> bpy.types.Object:
    bpy.context.scene.collection.objects.link(obj)
    return obj


# ---------------------------------------------------------------- materials
def mat(name: str, color: int | Sequence[float], rough: float = 0.75, metal: float = 0.0,
        emissive: float = 0.0) -> bpy.types.Material:
    """A Principled BSDF material (reused by name). `color` is 0xRRGGBB (sRGB) or linear RGB."""
    m = bpy.data.materials.get(name)
    if m:
        return m
    if isinstance(color, int):
        rgb = [((color >> s) & 255) / 255 for s in (16, 8, 0)]
        rgb = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    else:
        rgb = list(color)
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = (*rgb, 1.0)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    if emissive:
        bsdf.inputs['Emission Color'].default_value = (*rgb, 1.0)
        bsdf.inputs['Emission Strength'].default_value = emissive
    m.diffuse_color = (*rgb, 1.0)
    return m


# ---------------------------------------------------------------- primitives
def _mesh_obj(name: str, bm: bmesh.types.BMesh, material: bpy.types.Material | None,
              pos: V3, rot: V3, bevel: float, smooth: bool) -> bpy.types.Object:
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = link(bpy.data.objects.new(name, me))
    if material:
        me.materials.append(material)
    obj.matrix_world = Matrix.Translation(g2b(pos)) @ rot_g2b(rot).to_4x4()
    if smooth:
        for poly in me.polygons:
            poly.use_smooth = True
    if bevel > 0:
        mod = obj.modifiers.new('bevel', 'BEVEL')
        mod.width = bevel
        mod.segments = 1
        mod.limit_method = 'ANGLE'
        mod.angle_limit = math.radians(40)
        mod.harden_normals = False
    return obj


def box(size: V3, material=None, pos: V3 = (0, 0, 0), rot: V3 = (0, 0, 0), bevel: float = 0.0,
        name: str = 'box') -> bpy.types.Object:
    """Axis-aligned box, size (w, h, d) in game space, centred on pos."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    w, h, d = size
    bmesh.ops.scale(bm, vec=(w, d, h), verts=bm.verts)
    return _mesh_obj(name, bm, material, pos, rot, bevel, False)


def cyl(radius: float, length: float, material=None, pos: V3 = (0, 0, 0), rot: V3 = (0, 0, 0),
        seg: int = 10, radius2: float | None = None, axis: str = 'z', bevel: float = 0.0,
        smooth: bool = False, name: str = 'cyl') -> bpy.types.Object:
    """Cylinder/cone along the game-space `axis` ('x', 'y' or 'z'). radius2 is the +axis end."""
    bm = bmesh.new()
    r2 = radius if radius2 is None else radius2
    # create_cone builds along Blender +Z with radius1 at -Z.
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=radius, radius2=r2, depth=length)
    # Orient: Blender Z -> game axis.
    orient = {'y': Matrix.Identity(3),                                  # Blender Z == game Y
              'z': Matrix.Rotation(math.radians(90), 3, 'X'),           # Blender Z -> -Y == game +Z
              'x': Matrix.Rotation(math.radians(90), 3, 'Y')}[axis]     # Blender Z -> X
    bmesh.ops.transform(bm, matrix=orient.to_4x4(), verts=bm.verts)
    return _mesh_obj(name, bm, material, pos, rot, bevel, smooth)


def sphere(radius: float, material=None, pos: V3 = (0, 0, 0), scale: V3 = (1, 1, 1), subdiv: int = 1,
           smooth: bool = False, name: str = 'sphere') -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=radius)
    sx, sy, sz = scale
    bmesh.ops.scale(bm, vec=(sx, sz, sy), verts=bm.verts)
    return _mesh_obj(name, bm, material, pos, (0, 0, 0), 0.0, smooth)


def cone(radius: float, height: float, material=None, pos: V3 = (0, 0, 0), seg: int = 8,
         rot_y: float = 0.0, name: str = 'cone') -> bpy.types.Object:
    """Upright cone (game +Y) centred on pos."""
    return cyl(radius, height, material, pos, (0, rot_y, 0), seg=seg, radius2=0.0, axis='y', name=name)


def jitter(obj: bpy.types.Object, amount: float, seed: int) -> bpy.types.Object:
    """Deterministically displace vertices (shared corners move together)."""
    import random
    rng = random.Random(seed)
    for v in obj.data.vertices:
        s = 1 + (rng.random() - 0.5) * 2 * amount
        v.co = Vector((v.co.x * s, v.co.y * s, v.co.z * s * 0.8))
    return obj


# ---------------------------------------------------------------- assembly
def empty(name: str, pos: V3 = (0, 0, 0), parent: bpy.types.Object | None = None,
          size: float = 0.02) -> bpy.types.Object:
    e = link(bpy.data.objects.new(name, None))
    e.empty_display_type = 'PLAIN_AXES'
    e.empty_display_size = size
    e.location = g2b(pos)
    if parent:
        e.parent = parent
    return e


def socket(name: str, pos: V3, parent: bpy.types.Object | None = None) -> bpy.types.Object:
    """A named socket empty: exported as `socket_<name>`, renamed to socket:<name> on load."""
    return empty(f'socket_{name}', pos, parent)


def join(objs: Iterable[bpy.types.Object], name: str) -> bpy.types.Object:
    """Apply modifiers and join meshes into one object (one glTF node, one primitive per material)."""
    objs = [o for o in objs if o and o.type == 'MESH']
    if not objs:
        raise ValueError(f'join({name}): nothing to join')
    deps = bpy.context.evaluated_depsgraph_get()
    bm = bmesh.new()
    materials: list[bpy.types.Material] = []
    for o in objs:
        ev = o.evaluated_get(deps)
        me = bpy.data.meshes.new_from_object(ev)
        me.transform(o.matrix_world)
        remap = []
        for m in me.materials:
            if m not in materials:
                materials.append(m)
            remap.append(materials.index(m))
        for poly in me.polygons:
            poly.material_index = remap[poly.material_index] if remap else 0
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    for o in objs:
        bpy.data.objects.remove(o, do_unlink=True)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in materials:
        me.materials.append(m)
    obj = link(bpy.data.objects.new(name, me))
    return obj


def mesh_objects() -> list[bpy.types.Object]:
    return [o for o in bpy.context.scene.objects if o.type == 'MESH']


# ---------------------------------------------------------------- export
def export_glb(path: str, animations: bool = False) -> str:
    """Export the whole scene as a binary glTF (+Y up, modifiers applied)."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    kwargs = dict(filepath=path, export_format='GLB', export_yup=True, export_apply=True,
                  export_materials='EXPORT', export_extras=False, export_cameras=False,
                  export_lights=False, use_selection=False)
    if animations:
        kwargs.update(export_animations=True, export_animation_mode='ACTIONS', export_skins=True,
                      export_force_sampling=True, export_frame_range=False)
    else:
        kwargs.update(export_animations=False)
    bpy.ops.export_scene.gltf(**kwargs)
    return path


def tri_count() -> int:
    deps = bpy.context.evaluated_depsgraph_get()
    n = 0
    for o in mesh_objects():
        me = o.evaluated_get(deps).to_mesh()
        me.calc_loop_triangles()
        n += len(me.loop_triangles)
        o.evaluated_get(deps).to_mesh_clear()
    return n
