// Scores how closely a movement follows an expert example, using joint angles instead of positions,
// so height, distance from the camera, speed and facing direction do not matter. No DOM.
import { isMove } from './engine.js';

// [name, joint corner points, weight, advice when the expert's angle is smaller, and when it is larger]
const HALVES = [
  ['knee', ['Hip', 'Knee', 'Ankle'], 2, 'Bend your knees', 'Straighten your legs'],
  ['hip', ['Shoulder', 'Hip', 'Knee'], 2, 'Bend more at the hips', 'Open your hips'],
  ['shoulder', ['Elbow', 'Shoulder', 'Hip'], 1, 'Lower your arms', 'Raise your arms'],
  ['elbow', ['Shoulder', 'Elbow', 'Wrist'], 1, 'Bend your elbows', 'Straighten your elbows'],
];
export const JOINTS = [...HALVES.flatMap(h => [0, 1].map(side => ({ name: h[0], side: ['left', 'right'][side], points: h[1], weight: h[2], less: h[3], more: h[4] }))),
  { name: 'torso', weight: 2 }];
const TORSO = JOINTS.length - 1, STEPS = 24, PERFECT = 6, ZERO = 45;

/** One number per joint, in degrees, or null where the camera cannot see it. */
export function bodyAngles(keypoints, minScore = 0.3) {
  const by = Object.fromEntries((keypoints || []).filter(k => k.score >= minScore).map(k => [k.part, k.position]));
  const out = JOINTS.slice(0, TORSO).map(j => {
    const [a, b, c] = j.points.map(p => by[j.side + p]);
    if (!a || !b || !c) return null;
    const d = Math.abs(Math.atan2(a.y - b.y, a.x - b.x) - Math.atan2(c.y - b.y, c.x - b.x)) * 180 / Math.PI;
    return Math.round(d > 180 ? 360 - d : d);
  });
  const leans = ['left', 'right'].filter(s => by[s + 'Shoulder'] && by[s + 'Hip']).map(s => { const a = by[s + 'Shoulder'], h = by[s + 'Hip']; return Math.atan2(a.x - h.x, h.y - a.y) * 180 / Math.PI; });
  return [...out, leans.length ? Math.round(leans.reduce((a, b) => a + b, 0) / leans.length) : null];
}

/** Averages a movement into a fixed number of steps, which also smooths camera jitter. */
export function resample(frames, steps = STEPS) {
  return Array.from({ length: steps }, (_, i) => {
    const a = Math.floor(i * frames.length / steps), group = frames.slice(a, Math.max(a + 1, Math.floor((i + 1) * frames.length / steps)));
    return JOINTS.map((_, j) => { const v = group.map(f => f[j]).filter(x => x !== null); return v.length ? Math.round(v.reduce((x, y) => x + y, 0) / v.length) : null; });
  });
}
const mirror = f => f.map((v, i) => (i === TORSO ? (v === null ? null : -v) : f[i ^ 1]));

function distance(a, b) {
  let sum = 0, weight = 0, seen = 0;
  for (let j = 0; j < JOINTS.length; j++) if (a[j] !== null && b[j] !== null) { sum += Math.min(90, Math.abs(a[j] - b[j])) * JOINTS[j].weight; weight += JOINTS[j].weight; seen++; }
  return seen >= 3 ? sum / weight : null;
}
/** Lines two movements up in time (dynamic time warping) and returns the matched pairs. */
function align(user, expert) {
  const n = user.length, m = expert.length, cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity)); cost[0][0] = 0;
  const d = user.map(u => expert.map(e => distance(u, e)));
  for (let i = 1; i <= n; i++) for (let k = 1; k <= m; k++) cost[i][k] = (d[i - 1][k - 1] ?? 20) + Math.min(cost[i - 1][k - 1], cost[i - 1][k], cost[i][k - 1]);
  const path = [];
  for (let i = n, k = m; i > 0 && k > 0;) {
    path.push({ u: user[i - 1], e: expert[k - 1], d: d[i - 1][k - 1] });
    const diagonal = cost[i - 1][k - 1], up = cost[i - 1][k], left = cost[i][k - 1];
    if (diagonal <= up && diagonal <= left) { i--; k--; } else if (up <= left) i--; else k--;
  }
  return path;
}
function advice(worst) {
  let best = null;
  JOINTS.forEach((joint, j) => {
    const diffs = worst.filter(p => p.u[j] !== null && p.e[j] !== null).map(p => (j === TORSO ? Math.abs(p.u[j]) - Math.abs(p.e[j]) : p.u[j] - p.e[j]));
    if (diffs.length < worst.length / 2) return;
    const diff = diffs.reduce((a, b) => a + b, 0) / diffs.length, size = Math.abs(diff);
    if (size >= 12 && (!best || size * joint.weight > best.rank)) best = { rank: size * joint.weight, text: `${j === TORSO ? (diff > 0 ? 'Keep your body more upright' : 'Lean forward') : diff > 0 ? joint.less : joint.more}, about ${Math.round(size / 5) * 5}°` };
  });
  return best ? best.text : '';
}

/** Compares frames of bodyAngles with every example of the same move. Returns {score, tip}, or null if there is nothing to compare. */
export function matchExpert(frames, kind, experts) {
  const move = isMove(kind) ? kind.toLowerCase() : 'good', user = frames.filter(f => f.filter(v => v !== null).length >= 3);
  // Shallow or leaning squats are compared with the expert's good ones.
  const examples = experts.filter(e => e.kind.toLowerCase() === move);
  if (!examples.length || user.length < 3) return null;
  const steps = resample(user); let best = null;
  for (const example of examples) for (const side of [steps, steps.map(mirror)]) {
    const path = align(side, example.frames), known = path.filter(p => p.d !== null).sort((a, b) => b.d - a.d);
    if (known.length < path.length / 2) continue;
    const mean = list => list.reduce((n, p) => n + p.d, 0) / list.length, worst = known.slice(0, Math.ceil(known.length / 4));
    // Half the score is the whole movement, half its weakest quarter, so one missed depth still shows.
    const error = (mean(known) + mean(worst)) / 2;
    if (!best || error < best.error) best = { error, worst };
  }
  return best && { score: Math.round(100 * Math.max(0, Math.min(1, 1 - (best.error - PERFECT) / (ZERO - PERFECT)))), tip: advice(best.worst) };
}

/** Frames ({t, angles}) between the start and end of a rep. Times share the unit of `t`. */
export const framesIn = (frames, start, end) => frames.filter(f => f.t >= start && f.t <= end).map(f => f.angles);

/** Checks examples loaded from storage or a file. */
export function cleanExperts(value) {
  return (Array.isArray(value) ? value : []).filter(e => e && (e.kind === 'good' || isMove(e.kind)) && Array.isArray(e.frames) && e.frames.length === STEPS &&
    e.frames.every(f => Array.isArray(f) && f.length === JOINTS.length && f.every(v => v === null || Number.isFinite(v)))).slice(0, 200);
}
