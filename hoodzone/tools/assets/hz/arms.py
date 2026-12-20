"""
First-person gloved arms. Two root nodes, each with the hand at its origin, in weapon space:
  arm_right  sits on a weapon's `grip` socket (fist around a pistol grip raked back ~0.28 rad)
  arm_left   sits on a weapon's `support` socket (palm cupping the handguard from below)
Forearms run back toward the camera (+Z), down and outward, so they leave the bottom corners
of the screen.
"""
from __future__ import annotations

from mathutils import Matrix, Vector

from . import core as c
from .core import box, cyl, sphere


def _aim(obj, start, direction, length):
    """Re-place an object built centred on the origin along game +Z so it runs from `start` along `direction`."""
    d = Vector(direction).normalized()
    centre = Vector(start) + d * (length / 2)
    rot = c.g2b((0, 0, 1)).rotation_difference(c.g2b(d)).to_matrix().to_4x4()
    obj.matrix_world = Matrix.Translation(c.g2b(centre)) @ rot @ obj.matrix_world
    return obj


def _forearm(m, start, direction, side):
    """Cuff, forearm sleeve, elbow and the start of the upper sleeve."""
    d = Vector(direction).normalized()
    _aim(cyl(0.032, 0.05, m['cuff'], seg=10, smooth=True), start, d, 0.05)
    _aim(cyl(0.036, 0.26, m['sleeve'], seg=10, radius2=0.047, smooth=True), Vector(start) + d * 0.04, d, 0.26)
    for i in range(2):  # sleeve folds
        _aim(cyl(0.045 + i * 0.003, 0.02, m['sleeve_dark'], seg=10, smooth=True), Vector(start) + d * (0.14 + i * 0.07), d, 0.02)
    elbow = Vector(start) + d * 0.3
    sphere(0.05, m['sleeve'], tuple(elbow), subdiv=2, smooth=True)
    upper = Vector((d.x * 1.6, d.y + 0.25, d.z)).normalized()
    _aim(cyl(0.05, 0.3, m['sleeve'], seg=10, radius2=0.056, smooth=True), elbow, upper, 0.3)
    # A strap on the left wrist (a watch), a velcro patch on the right.
    if side == 'left':
        _aim(cyl(0.035, 0.018, m['strap'], seg=10), Vector(start) + d * 0.055, d, 0.018)
    else:
        box((0.03, 0.002, 0.05), m['patch'], tuple(Vector(start) + d * 0.12 + Vector((0, 0.04, 0))))


def _right_hand(m):
    rake = (-0.28, 0, 0)
    box((0.054, 0.085, 0.056), m['glove'], (0, -0.012, 0.03), rake, bevel=0.012)        # palm behind the grip
    for i in range(3):  # middle, ring, little fingers wrapped round the front
        box((0.05, 0.022, 0.028), m['glove'], (0.0, 0.005 - i * 0.024, -0.024 + i * 0.006), rake, bevel=0.008)
    box((0.016, 0.018, 0.07), m['glove'], (0.022, 0.03, -0.04), (0, 0, 0), bevel=0.006)  # index finger along the frame
    box((0.016, 0.018, 0.06), m['glove'], (-0.026, 0.045, -0.008), (0.1, -0.2, 0), bevel=0.006)  # thumb over the left side
    box((0.056, 0.012, 0.04), m['glove_dark'], (0, 0.032, 0.035), rake)                  # knuckle pad
    _forearm(m, (0.012, -0.03, 0.07), (0.33, -0.42, 1.0), 'right')


def _left_hand(m):
    box((0.07, 0.03, 0.09), m['glove'], (0, -0.022, 0), bevel=0.01)                      # palm under the handguard
    for i in range(4):  # fingers curled up the right side
        box((0.014, 0.045, 0.019), m['glove'], (0.036, 0.0, -0.032 + i * 0.021), bevel=0.005)
    box((0.016, 0.04, 0.06), m['glove'], (-0.037, -0.005, 0.012), bevel=0.006)          # thumb up the left side
    box((0.072, 0.008, 0.05), m['glove_dark'], (0, -0.039, 0.01))
    _forearm(m, (-0.01, -0.04, 0.045), (-0.42, -0.5, 1.0), 'left')


def build() -> None:
    m = dict(
        glove=c.mat('glove', 0x3b3a32, 0.85),
        glove_dark=c.mat('glove_dark', 0x26251f, 0.9),
        cuff=c.mat('cuff', 0x1d1e1c, 0.9),
        sleeve=c.mat('sleeve', 0x5a6248, 0.95),
        sleeve_dark=c.mat('sleeve_dark', 0x464c38, 0.95),
        strap=c.mat('strap', 0x151515, 0.6, 0.3),
        patch=c.mat('patch', 0x8f7d58, 0.9),
    )
    _right_hand(m)
    c.join(c.mesh_objects(), 'arm_right')
    before = set(c.mesh_objects())
    _left_hand(m)
    c.join([o for o in c.mesh_objects() if o not in before], 'arm_left')
