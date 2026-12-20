"""
Loot props, the training target, island props and drop vehicles. Floor items have their origin
at bottom-centre (game space, metres). Matches the procedural fallbacks' sizes so pickup ranges
and crate collision feel the same.
"""
from __future__ import annotations

import math

from . import core as c
from .core import box, cone, cyl, sphere

AMMO_COLORS = dict(light=0xd9b23f, medium=0x3f9c7f, heavy=0x2f5596, shells=0xb8402c, longshot=0xc06a28)


def _darker(hex_color: int, f: float) -> int:
    return sum(int(((hex_color >> s) & 255) * f) << s for s in (16, 8, 0))


def ammo(kind: str) -> None:
    col = c.mat(f'ammo_{kind}', AMMO_COLORS[kind], 0.65, 0.1)
    dark = c.mat(f'ammo_{kind}_dark', _darker(AMMO_COLORS[kind], 0.55), 0.7, 0.1)
    brass = c.mat('brass', 0xc9a24a, 0.3, 0.9)
    shell = c.mat('shell_red', 0xa8301f, 0.6)
    label = c.mat('label', 0xe8e4d8, 0.8)
    w = 0.26 if kind == 'shells' else 0.3
    h = 0.12 if kind == 'longshot' else 0.15
    d = 0.18
    box((w, h, d), col, (0, h / 2, 0), bevel=0.008)
    box((w + 0.01, 0.03, d + 0.01), dark, (0, h - 0.01, 0), bevel=0.004)      # lid
    box((0.08, 0.015, 0.03), dark, (0, h + 0.012, 0), bevel=0.004)            # handle
    box((0.02, 0.04, 0.012), dark, (0, h - 0.01, d / 2 + 0.006))               # latch
    n = 3 if kind == 'shells' else 4
    r = 0.014 if kind == 'shells' else 0.007
    ln = 0.1 if kind == 'longshot' else 0.06 if kind == 'shells' else 0.05
    for i in range(n):
        x = w / 2 - 0.03 - i * (r * 2 + 0.006)
        cyl(r, ln, shell if kind == 'shells' else brass, (x, h + ln / 2 - 0.01, d / 2 - 0.03), axis='y', seg=8)
        if kind == 'shells':
            cyl(r * 1.05, 0.012, brass, (x, h - 0.005, d / 2 - 0.03), axis='y', seg=8)
        else:
            cone(r, 0.018, brass, (x, h + ln - 0.001, d / 2 - 0.03), seg=8)
    box((0.005, h * 0.5, d * 0.6), label, (w / 2 + 0.002, h * 0.45, 0))
    c.join(c.mesh_objects(), f'ammo_{kind}')


def crate(open_: bool) -> None:
    wood = c.mat('crate_wood', 0xa77a46, 0.85)
    dark = c.mat('crate_dark', 0x7a542c, 0.9)
    metal = c.mat('crate_metal', 0x5c5f63, 0.45, 0.7)
    inner = c.mat('crate_inner', 0x2a1d10, 1.0)
    W, H, D, t = 1.0, 0.7, 0.7, 0.05
    if open_:
        box((W, 0.04, D), dark, (0, 0.02, 0))
        for s in (1, -1):
            box((W, H - 0.06, t), wood, (0, H / 2, s * (D / 2 - t / 2)), bevel=0.006)
            box((t, H - 0.06, D - 2 * t), wood, (s * (W / 2 - t / 2), H / 2, 0), bevel=0.006)
        box((W - 2 * t, 0.02, D - 2 * t), inner, (0, 0.06, 0))
        ang = -1.9
        cy, cz = H + math.sin(-ang) * D / 2, -D / 2 + math.cos(-ang) * D / 2
        box((W + 0.04, 0.06, D + 0.02), wood, (0, cy, cz), (ang, 0, 0), bevel=0.008)
        box((W + 0.06, 0.07, 0.08), dark, (0, cy, cz), (ang, 0, 0))
        # A little loot glint inside.
        box((0.3, 0.12, 0.2), c.mat('crate_loot', 0x3e9bff, 0.4, 0.2, emissive=0.6), (0.15, 0.13, 0.05), (0, 0.4, 0))
    else:
        box((W, H, D), wood, (0, H / 2, 0), bevel=0.01)
        box((W + 0.04, 0.06, D + 0.04), wood, (0, H + 0.01, 0), bevel=0.01)
        for s in (1, -1):
            zf = s * (D / 2 + 0.005)
            box((W + 0.01, 0.08, 0.02), dark, (0, 0.08, zf))
            box((W + 0.01, 0.08, 0.02), dark, (0, H - 0.08, zf))
            box((0.08, H, 0.02), dark, (W / 2 - 0.04, H / 2, zf))
            box((0.08, H, 0.02), dark, (-W / 2 + 0.04, H / 2, zf))
            box((0.07, H * 1.12, 0.02), dark, (0, H / 2, s * (D / 2 + 0.006)), (0, 0, math.atan2(H, W)))
            box((0.02, 0.08, D + 0.01), dark, (s * (W / 2 + 0.005), H - 0.08, 0))
            box((0.02, 0.08, D + 0.01), dark, (s * (W / 2 + 0.005), 0.08, 0))
            box((0.02, 0.04, 0.2), metal, (s * (W / 2 + 0.02), H * 0.62, 0), bevel=0.005)  # rope handles
        box((0.1, 0.12, 0.03), metal, (0, H - 0.04, D / 2 + 0.02), bevel=0.004)
        stencil = c.mat('crate_stencil', 0x3b2a18, 0.9)
        box((0.36, 0.1, 0.004), stencil, (0, H * 0.45, D / 2 + 0.018))
    for sx in (1, -1):
        for sz in (1, -1):
            box((0.07, 0.07, 0.07), metal, (sx * (W / 2 - 0.02), 0.035, sz * (D / 2 - 0.02)), bevel=0.006)
    c.join(c.mesh_objects(), 'crate_open' if open_ else 'crate')


def cache(open_: bool) -> None:
    olive = c.mat('cache_olive', 0x4f5a36, 0.65, 0.2)
    dark = c.mat('cache_dark', 0x3a4227, 0.7, 0.2)
    metal = c.mat('cache_metal', 0x9a9c94, 0.35, 0.8)
    stencil = c.mat('cache_stencil', 0xd8d2b0, 0.8)
    W, H, D = 0.95, 0.3, 0.48
    box((W, H, D), olive, (0, H / 2, 0), bevel=0.012)
    box((W + 0.02, 0.04, D + 0.02), dark, (0, 0.03, 0), bevel=0.006)
    box((W + 0.02, 0.04, D + 0.02), dark, (0, H - 0.02, 0), bevel=0.006)
    for i in range(3):  # ribbing
        box((0.04, H - 0.08, D + 0.012), dark, (-0.3 + i * 0.3, H / 2, 0))
    box((0.3, 0.05, 0.006), stencil, (0.15, H * 0.5, D / 2 + 0.008))
    for s in (1, -1):
        box((0.03, 0.06, 0.02), metal, (s * 0.3, H - 0.02, D / 2 + 0.012), bevel=0.003)
        box((0.03, 0.03, 0.14), metal, (s * (W / 2 + 0.02), H * 0.6, 0), bevel=0.004)
    if open_:
        box((W - 0.06, 0.02, D - 0.06), c.mat('cache_foam', 0x1e2214, 1.0), (0, H - 0.01, 0))
        box((0.5, 0.04, 0.12), c.mat('cache_loot', 0xb45cff, 0.4, 0.2, emissive=0.6), (0, H + 0.005, 0.02))
        ang, lid_h = -1.75, 0.14
        cy, cz = H + math.sin(-ang) * D / 2, -D / 2 + math.cos(-ang) * D / 2
        box((W, lid_h, D), olive, (0, cy, cz - lid_h / 2), (ang, 0, 0), bevel=0.012)
    else:
        box((W, 0.14, D), olive, (0, H + 0.07, 0), bevel=0.012)
        box((W - 0.2, 0.02, D - 0.2), dark, (0, H + 0.15, 0), bevel=0.004)
        box((0.2, 0.025, 0.035), metal, (0, H + 0.16, 0), bevel=0.006)
    c.join(c.mesh_objects(), 'cache_open' if open_ else 'cache')


def plate() -> None:
    shell = c.mat('plate_shell', 0x3b4048, 0.55, 0.35)
    band = c.mat('plate_band', 0x4aa3d8, 0.4, 0.2, emissive=0.5)
    box((0.25, 0.03, 0.24), shell, (0, 0.015, 0.03), bevel=0.008)
    box((0.17, 0.03, 0.1), shell, (0, 0.015, -0.13), bevel=0.008)
    for s in (1, -1):
        box((0.07, 0.03, 0.07), shell, (s * 0.08, 0.015, -0.1), (0, math.pi / 4, 0), bevel=0.006)
    box((0.2, 0.008, 0.035), band, (0, 0.033, 0.02))
    c.join(c.mesh_objects(), 'plate')


def medkit() -> None:
    body = c.mat('medkit_body', 0xe6e2d8, 0.6)
    red = c.mat('medkit_red', 0xc8302c, 0.55)
    dark = c.mat('medkit_dark', 0x6a6a66, 0.6)
    box((0.32, 0.12, 0.22), body, (0, 0.06, 0), bevel=0.02)
    box((0.33, 0.02, 0.23), dark, (0, 0.07, 0), bevel=0.006)
    box((0.12, 0.008, 0.04), red, (0, 0.123, 0))
    box((0.04, 0.008, 0.12), red, (0, 0.123, 0))
    box((0.12, 0.02, 0.02), dark, (0, 0.135, -0.08), bevel=0.006)
    c.join(c.mesh_objects(), 'medkit')


def target() -> None:
    """Training dummy: meshes part_body, part_head, part_base (renamed part:* on load)."""
    body = c.mat('dummy_body', 0xc98a4b, 0.85)
    ring = c.mat('dummy_ring', 0xe8e0cc, 0.8)
    red = c.mat('dummy_red', 0xb33a2a, 0.8)
    stand = c.mat('dummy_stand', 0x3a3c40, 0.55, 0.5)
    parts = [
        box((0.13, 0.82, 0.15), body, (-0.1, 0.43, 0), bevel=0.02),
        box((0.13, 0.82, 0.15), body, (0.1, 0.43, 0), bevel=0.02),
        box((0.44, 0.62, 0.24), body, (0, 1.15, 0), bevel=0.04),
        box((0.34, 0.1, 0.22), body, (0, 0.87, 0), bevel=0.02),
        box((0.11, 0.6, 0.12), body, (-0.29, 1.12, 0), (0, 0, 0.12), bevel=0.02),
        box((0.11, 0.6, 0.12), body, (0.29, 1.12, 0), (0, 0, -0.12), bevel=0.02),
        cyl(0.06, 0.12, body, (0, 1.5, 0), axis='y', seg=8),
    ]
    for zs in (-1, 1):
        parts += [cyl(0.15, 0.01, ring, (0, 1.2, zs * 0.122), seg=16),
                  cyl(0.1, 0.012, red, (0, 1.2, zs * 0.124), seg=16),
                  cyl(0.04, 0.014, ring, (0, 1.2, zs * 0.126), seg=12)]
    c.join(parts, 'part_body')
    c.join([sphere(0.13, body, (0, 1.66, 0), (0.95, 1.08, 1), subdiv=2)], 'part_head')
    c.join([cyl(0.3, 0.05, stand, (0, 0.025, 0), axis='y', seg=12, bevel=0.01),
            cyl(0.04, 0.06, stand, (0, 0.06, 0), axis='y', seg=8)], 'part_base')


def tree() -> None:
    trunk = c.mat('tree_trunk', 0x5a3c26, 0.95)
    leaves = c.mat('tree_leaves', 0x2f5a32, 0.9)
    leaves2 = c.mat('tree_leaves_light', 0x3b6b3a, 0.9)
    cyl(0.26, 2.2, trunk, (0, 1.1, 0), axis='y', seg=7, radius2=0.17)
    for i, (r, h, y) in enumerate([(2.1, 3.0, 2.9), (1.7, 2.6, 4.35), (1.15, 2.3, 5.75), (0.6, 1.5, 6.95)]):
        o = cone(r, h, leaves if i % 2 == 0 else leaves2, (0, y, 0), seg=8, rot_y=i * 0.4)
        c.jitter(o, 0.08, 11 + i)
    c.join(c.mesh_objects(), 'tree')


def rock() -> None:
    stone = c.mat('rock_stone', 0x8b8a84, 0.95)
    moss = c.mat('rock_moss', 0x5c6b3d, 1.0)
    a = sphere(0.9, stone, (0, 0.45, 0), (1.25, 0.85, 1), subdiv=1)
    c.jitter(a, 0.22, 17)
    b = sphere(0.5, stone, (0.75, 0.2, 0.3), subdiv=1)
    c.jitter(b, 0.25, 31)
    c.jitter(sphere(0.55, moss, (-0.1, 0.78, 0.0), (1.4, 0.25, 1.1), subdiv=1), 0.15, 5)
    c.join(c.mesh_objects(), 'rock')


def plane() -> None:
    """Drop transport, ~24 m long, flying toward game -Z, origin at the fuselage centre."""
    hull = c.mat('plane_hull', 0x6f7a68, 0.55, 0.4)
    dark = c.mat('plane_dark', 0x3a4036, 0.6, 0.3)
    glass = c.mat('plane_glass', 0x2a4a5a, 0.1, 0.4, emissive=0.2)
    stripe = c.mat('plane_stripe', 0xe0b040, 0.5)
    cyl(1.6, 16, hull, (0, 0, 0), seg=16, smooth=True)                       # fuselage
    cyl(0.5, 4, hull, (0, 0, -10), seg=16, radius2=1.6, smooth=True)         # nose
    cyl(1.6, 6, hull, (0, 0.4, 11), seg=16, radius2=0.45, smooth=True)       # tail cone
    box((2.0, 0.6, 1.0), glass, (0, 0.9, -10.6), (0.35, 0, 0), bevel=0.1)   # cockpit glass
    box((28, 0.35, 3.4), hull, (0, 1.2, -1.5), bevel=0.08)                   # high wing
    for s in (-1, 1):
        box((0.8, 0.36, 3.42), stripe, (s * 12.5, 1.2, -1.5))
        for x in (4.5, 9):  # engines + props
            cyl(0.55, 3.2, dark, (s * x, 0.7, -3.2), seg=12, smooth=True)
            cyl(0.18, 0.4, dark, (s * x, 0.7, -5.0), seg=8, radius2=0.35)
            box((3.2, 0.08, 0.25), dark, (s * x, 0.7, -5.05), (0, 0, 0.6 * s))
        box((0.9, 2.4, 1.0), dark, (s * 1.7, -1.4, -1), bevel=0.05)          # gear fairings
    box((0.3, 4.0, 3.0), hull, (0, 2.8, 12.6), (0.25, 0, 0), bevel=0.05)    # fin
    box((9.0, 0.25, 2.2), hull, (0, 1.0, 12.8), bevel=0.05)                  # tailplane
    box((2.6, 0.2, 4.0), dark, (0, -0.6, 12.2), (0.5, 0, 0))                 # open ramp
    for i in range(6):
        cyl(0.22, 0.05, glass, (1.6, 0.4, -6 + i * 2.2), axis='x', seg=10)
        cyl(0.22, 0.05, glass, (-1.6, 0.4, -6 + i * 2.2), axis='x', seg=10)
    c.join(c.mesh_objects(), 'plane')


def parachute() -> None:
    """Ram-air canopy above the origin (the player's shoulders), ~7 m span."""
    cells = [c.mat('chute_a', 0xd9572b, 0.8), c.mat('chute_b', 0xe8dcc0, 0.8)]
    line = c.mat('chute_line', 0x222222, 0.9)
    strap = c.mat('chute_strap', 0x2c2f33, 0.8)
    n, span, radius = 9, 7.0, 5.0
    for i in range(n):
        t = (i + 0.5) / n - 0.5
        ang = t * span / radius
        x, y = math.sin(ang) * radius, 4.2 + math.cos(ang) * radius - radius
        box((span / n * 1.02, 0.32, 2.4), cells[i % 2], (x, y, 0), (0, 0, -ang), bevel=0.06)
        if i % 2 == 0:
            for z in (-0.9, 0.9):  # suspension lines down to the risers
                tx, ty, tz = x, y - 0.16, z
                bx, by, bz = (0.25 if x > 0 else -0.25), 0.5, 0.0
                length = math.dist((tx, ty, tz), (bx, by, bz))
                mx, my, mz = (tx + bx) / 2, (ty + by) / 2, (tz + bz) / 2
                roll = math.atan2(tx - bx, ty - by)
                pitch = math.atan2(tz - bz, ty - by)
                cyl(0.008, length, line, (mx, my, mz), (pitch, 0, -roll), axis='y', seg=4)
    for s in (-1, 1):
        box((0.05, 0.55, 0.05), strap, (s * 0.25, 0.25, 0))
    c.join(c.mesh_objects(), 'parachute')


BUILDERS = {
    **{f'ammo:{k}': (lambda k=k: ammo(k)) for k in AMMO_COLORS},
    'crate': lambda: crate(False), 'crate-open': lambda: crate(True),
    'cache': lambda: cache(False), 'cache-open': lambda: cache(True),
    'plate': plate, 'medkit': medkit, 'target': target, 'tree': tree, 'rock': rock,
    'plane': plane, 'parachute': parachute,
}
