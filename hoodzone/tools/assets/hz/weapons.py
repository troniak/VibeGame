"""
The 7 HoodZone weapons as hard-surface .glb models.

Conventions (shared with client/src/assets/procedural.ts):
  game space, metres, barrel along -Z, +Y up, pistol grip at the origin.
  Sockets: muzzle (barrel tip), grip (right hand), support (left hand), optic (sight centre),
  ads (camera position when aiming: on the sight line behind the optic).
"""
from __future__ import annotations

from . import core as c
from .core import box, cyl, sphere

B = 0.004  # default bevel width (m) for receivers and stocks


def _m():
    return dict(
        metal=c.mat('gunmetal', 0x2a2d32, 0.5, 0.5),
        steel=c.mat('steel', 0x4a4f57, 0.4, 0.6),
        poly=c.mat('polymer', 0x34372f, 0.85),
        black=c.mat('black', 0x18191b, 0.7, 0.2),
        wood=c.mat('wood', 0x7a4b2a, 0.7),
        wood_dark=c.mat('wood_dark', 0x5a361d, 0.75),
        tan=c.mat('tan', 0x8f7d58, 0.8),
        glass=c.mat('glass', 0x3a6e8f, 0.05, 0.3, emissive=0.4),
        brass=c.mat('brass', 0xc9a24a, 0.35, 0.8),
    )


def _red_dot(m, y, z):
    box((0.035, 0.012, 0.07), m['black'], (0, y, z), bevel=0.002)
    box((0.036, 0.032, 0.055), m['black'], (0, y + 0.023, z), bevel=0.004)
    box((0.028, 0.022, 0.004), m['glass'], (0, y + 0.025, z - 0.029))
    box((0.028, 0.022, 0.004), m['glass'], (0, y + 0.025, z + 0.029))
    cyl(0.006, 0.01, m['black'], (0.021, y + 0.025, z), axis='x', seg=8)  # brightness knob
    return y + 0.025, z


def _irons(m, y, front_z, rear_z):
    box((0.006, 0.02, 0.008), m['black'], (0, y + 0.01, front_z))
    for s in (-1, 1):
        box((0.008, 0.016, 0.01), m['black'], (s * 0.008, y + 0.008, rear_z))
    return y + 0.017, rear_z


def _scope(m, y, z0, z1, r, bell_front, bell_back):
    """Tube from z0 (front) to z1 (back) with objective and ocular bells and two ring mounts."""
    mid, length = (z0 + z1) / 2, z1 - z0
    cyl(r, length, m['black'], (0, y, mid), seg=14, smooth=True)
    cyl(bell_front, 0.06, m['black'], (0, y, z0 - 0.02), seg=14, radius2=r, smooth=True)
    cyl(r, 0.05, m['black'], (0, y, z1 + 0.02), seg=14, radius2=bell_back, smooth=True)
    cyl(bell_front * 0.92, 0.003, m['glass'], (0, y, z0 - 0.052), seg=14)
    cyl(bell_back * 0.85, 0.003, m['glass'], (0, y, z1 + 0.046), seg=14)
    cyl(0.014, 0.03, m['black'], (0, y + r + 0.01, mid), axis='y', seg=10)   # elevation turret
    cyl(0.012, 0.025, m['black'], (r + 0.01, y, mid), axis='x', seg=10)      # windage turret
    for rz in (z0 + length * 0.2, z1 - length * 0.2):
        box((0.02, y - 0.12 + 0.01, 0.02), m['black'], (0, (y + 0.12) / 2 - 0.005, rz))
        cyl(r + 0.004, 0.018, m['black'], (0, y, rz), seg=14)


def _grip(m, mat, rake=0.28, h=0.11, w=0.032):
    box((w, h, 0.042), mat, (0, -0.01, 0.01), (-rake, 0, 0), bevel=0.006)
    for i in range(3):  # finger grooves
        box((w + 0.002, 0.006, 0.01), m['black'], (0, -0.035 + i * 0.02, -0.012 + i * 0.006), (-rake, 0, 0))


def _trigger(m, z=-0.02, y=0.03):
    box((0.01, 0.006, 0.05), m['metal'], (0, y - 0.02, z - 0.005))            # guard bottom
    box((0.01, 0.03, 0.006), m['metal'], (0, y - 0.005, z - 0.03))           # guard front
    box((0.006, 0.022, 0.006), m['black'], (0, y - 0.005, z), (0.3, 0, 0))   # trigger blade


def _finish(muzzle, sight, eye_back, support):
    sy, sz = sight
    c.socket('muzzle', muzzle)
    c.socket('grip', (0, 0, 0))
    c.socket('support', support)
    c.socket('optic', (0, sy, sz))
    c.socket('ads', (0, sy, sz + eye_back))


# ------------------------------------------------------------------- the seven
def ranger(m):
    accent = c.mat('ranger_accent', 0x6b7a4a, 0.8)
    _grip(m, m['poly'])
    box((0.055, 0.075, 0.36), m['metal'], (0, 0.075, -0.06), bevel=B)          # receiver
    box((0.008, 0.02, 0.06), m['black'], (0.028, 0.085, -0.04))                 # ejection port
    box((0.05, 0.03, 0.34), m['metal'], (0, 0.125, -0.06), bevel=0.002)         # top rail
    for i in range(10):
        box((0.054, 0.006, 0.012), m['steel'], (0, 0.142, -0.21 + i * 0.034))
    box((0.062, 0.07, 0.26), accent, (0, 0.08, -0.37), bevel=0.008)            # handguard
    for i in range(4):  # vent slots
        box((0.064, 0.012, 0.03), m['black'], (0, 0.08, -0.29 - i * 0.055))
    cyl(0.011, 0.2, m['steel'], (0, 0.085, -0.6), seg=10, smooth=True)          # barrel
    cyl(0.018, 0.05, m['metal'], (0, 0.085, -0.71), seg=6)                       # muzzle device
    box((0.036, 0.16, 0.065), m['poly'], (0, -0.03, -0.12), (0.22, 0, 0), bevel=0.004)  # magazine
    box((0.04, 0.05, 0.12), m['poly'], (0, 0.07, 0.17), bevel=0.004)            # buffer tube
    box((0.045, 0.12, 0.16), accent, (0, 0.05, 0.3), bevel=0.01)               # stock
    box((0.05, 0.13, 0.02), m['black'], (0, 0.05, 0.385), bevel=0.004)         # butt pad
    box((0.02, 0.012, 0.03), m['steel'], (0.03, 0.105, 0.05))                   # charging handle
    _trigger(m)
    sight = _red_dot(m, 0.145, -0.04)
    _finish((0, 0.085, -0.74), sight, 0.2, (0, 0.06, -0.36))


def ferret(m):
    accent = c.mat('ferret_accent', 0x8a5a2e, 0.8)
    _grip(m, m['black'], 0.18)
    box((0.05, 0.085, 0.3), m['metal'], (0, 0.07, -0.08), bevel=B)
    box((0.052, 0.022, 0.12), accent, (0, 0.07, -0.18), bevel=0.002)
    box((0.006, 0.02, 0.05), m['black'], (0.026, 0.09, -0.03))
    cyl(0.013, 0.07, m['steel'], (0, 0.075, -0.265), seg=10, smooth=True)
    cyl(0.02, 0.06, m['metal'], (0, 0.075, -0.32), seg=6)
    box((0.03, 0.17, 0.035), m['black'], (0, -0.04, -0.03), bevel=0.003)       # magazine
    box((0.03, 0.065, 0.032), m['black'], (0, 0.0, -0.22), bevel=0.004)        # vertical grip
    for s in (-1, 1):
        box((0.012, 0.012, 0.2), m['steel'], (s * 0.02, 0.06, 0.14))           # folding stock
    box((0.05, 0.07, 0.012), m['steel'], (0, 0.04, 0.245), bevel=0.003)
    _trigger(m, -0.0, 0.035)
    sight = _red_dot(m, 0.113, -0.08)
    _finish((0, 0.075, -0.35), sight, 0.2, (0, -0.005, -0.22))


def mule(m):
    _grip(m, m['tan'], 0.3)
    box((0.055, 0.07, 0.34), m['metal'], (0, 0.07, -0.05), bevel=B)
    box((0.06, 0.075, 0.3), m['tan'], (0, 0.07, -0.36), bevel=0.01)           # handguard
    cyl(0.012, 0.3, m['steel'], (0, 0.08, -0.66), seg=10, smooth=True)
    box((0.035, 0.035, 0.07), m['metal'], (0, 0.08, -0.84), bevel=0.003)       # brake
    for i in range(3):
        box((0.037, 0.012, 0.01), m['black'], (0, 0.08, -0.82 - i * 0.02))
    box((0.034, 0.1, 0.07), m['metal'], (0, 0.0, -0.11), (0.08, 0, 0), bevel=0.003)
    box((0.05, 0.11, 0.3), m['tan'], (0, 0.045, 0.27), bevel=0.012)            # stock
    box((0.035, 0.035, 0.18), m['tan'], (0, 0.12, 0.25), bevel=0.008)          # cheek rest
    _trigger(m)
    _scope(m, 0.15, -0.17, 0.05, 0.019, 0.025, 0.023)
    _finish((0, 0.08, -0.88), (0.15, 0.04), 0.12, (0, 0.04, -0.36))


def thumper(m):
    _grip(m, m['wood'], 0.45, 0.1)
    box((0.055, 0.08, 0.26), m['metal'], (0, 0.07, -0.08), bevel=B)
    box((0.006, 0.03, 0.07), m['black'], (0.028, 0.08, -0.06))                  # loading port
    cyl(0.017, 0.5, m['steel'], (0, 0.095, -0.45), seg=12, smooth=True)         # barrel
    cyl(0.015, 0.42, m['metal'], (0, 0.06, -0.42), seg=12, smooth=True)         # mag tube
    box((0.062, 0.058, 0.17), m['wood'], (0, 0.055, -0.38), bevel=0.012)       # pump
    for i in range(5):
        box((0.064, 0.006, 0.01), m['wood_dark'], (0, 0.055, -0.44 + i * 0.03))
    box((0.05, 0.1, 0.32), m['wood'], (0, 0.03, 0.24), (0.12, 0, 0), bevel=0.012)
    box((0.052, 0.11, 0.02), m['black'], (0, 0.01, 0.4), (0.12, 0, 0), bevel=0.004)
    sphere(0.005, m['brass'], (0, 0.115, -0.69))                                 # bead
    _trigger(m)
    _finish((0, 0.095, -0.71), (0.122, 0.04), 0.18, (0, 0.03, -0.38))


def heron(m):
    stock = c.mat('heron_stock', 0x50603e, 0.85)
    _grip(m, stock, 0.35)
    box((0.05, 0.065, 0.32), m['metal'], (0, 0.07, -0.05), bevel=B)            # action
    box((0.06, 0.07, 0.4), stock, (0, 0.055, -0.33), bevel=0.012)              # fore-end
    cyl(0.013, 0.55, m['steel'], (0, 0.08, -0.78), seg=12, radius2=0.011, smooth=True)
    box((0.04, 0.04, 0.09), m['metal'], (0, 0.08, -1.08), bevel=0.004)         # brake
    for i in range(3):
        box((0.042, 0.014, 0.012), m['black'], (0, 0.08, -1.05 - i * 0.025))
    box((0.055, 0.12, 0.32), stock, (0, 0.04, 0.27), bevel=0.014)              # stock
    box((0.057, 0.05, 0.08), m['black'], (0, 0.02, 0.2))                        # thumbhole
    box((0.04, 0.04, 0.2), stock, (0, 0.13, 0.24), bevel=0.008)                # cheek riser
    cyl(0.008, 0.06, m['steel'], (0.035, 0.09, 0.03), axis='x', seg=8)         # bolt handle
    sphere(0.012, m['steel'], (0.065, 0.09, 0.03), subdiv=2, smooth=True)
    box((0.034, 0.08, 0.06), m['metal'], (0, -0.01, -0.12), bevel=0.003)
    for s in (-1, 1):
        box((0.01, 0.01, 0.22), m['steel'], (s * 0.02, 0.01, -0.58))           # folded bipod
    _trigger(m)
    _scope(m, 0.16, -0.21, 0.09, 0.022, 0.034, 0.028)
    _finish((0, 0.08, -1.13), (0.16, 0.12), 0.1, (0, 0.03, -0.36))


def pocket(m):
    box((0.03, 0.11, 0.045), m['black'], (0, -0.01, 0.005), (-0.2, 0, 0), bevel=0.006)  # grip
    box((0.03, 0.03, 0.17), m['black'], (0, 0.055, -0.06), bevel=0.004)        # frame
    box((0.031, 0.031, 0.19), m['steel'], (0, 0.083, -0.065), bevel=0.004)     # slide
    for i in range(5):
        box((0.032, 0.022, 0.004), m['black'], (0, 0.085, 0.0 + i * 0.006))   # serrations
    box((0.006, 0.014, 0.035), m['black'], (0.016, 0.088, -0.05))               # ejection port
    cyl(0.008, 0.01, m['black'], (0, 0.083, -0.162), seg=10)
    box((0.01, 0.028, 0.04), m['black'], (0, 0.03, -0.03), bevel=0.002)
    box((0.006, 0.02, 0.006), m['steel'], (0, 0.03, -0.015), (0.3, 0, 0))
    sight = _irons(m, 0.098, -0.15, 0.02)
    _finish((0, 0.083, -0.168), sight, 0.28, (0, -0.02, 0.0))


def bulldog(m):
    steel = c.mat('bulldog_steel', 0x6a6e75, 0.35, 0.7)
    box((0.034, 0.12, 0.05), m['wood'], (0, -0.015, 0.015), (-0.35, 0, 0), bevel=0.008)
    box((0.03, 0.05, 0.1), steel, (0, 0.06, -0.02), bevel=0.004)               # frame
    cyl(0.028, 0.06, steel, (0, 0.07, -0.08), seg=6, bevel=0.003)              # cylinder
    for i in range(6):  # chambers on the rear face
        import math
        a = i * math.pi / 3
        cyl(0.006, 0.062, m['black'], (0.017 * math.cos(a), 0.07 + 0.017 * math.sin(a), -0.08), seg=6)
    cyl(0.011, 0.17, steel, (0, 0.083, -0.19), seg=10, smooth=True)            # barrel
    box((0.014, 0.014, 0.16), steel, (0, 0.096, -0.19), bevel=0.002)          # top rib
    box((0.012, 0.03, 0.16), steel, (0, 0.066, -0.19), bevel=0.002)           # ejector shroud
    box((0.01, 0.02, 0.02), steel, (0, 0.095, 0.03), (0.6, 0, 0))              # hammer
    box((0.01, 0.03, 0.04), steel, (0, 0.025, -0.03))
    sight = _irons(m, 0.102, -0.26, 0.02)
    _finish((0, 0.083, -0.28), sight, 0.28, (0, -0.02, 0.0))


BUILDERS = dict(ranger=ranger, ferret=ferret, mule=mule, thumper=thumper, heron=heron, pocket=pocket, bulldog=bulldog)


def build(weapon_id: str) -> None:
    """Build one weapon into the (empty) scene: one joined mesh plus socket empties."""
    BUILDERS[weapon_id](_m())
    c.join(c.mesh_objects(), f'weapon_{weapon_id}')
