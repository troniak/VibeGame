// Pose classification, rep counting and battle rules. No DOM, so Node can test it.
import { ANGLES, HALL_URL, RULES } from './config.js';

const angleAt = (a, b, c) => {
  const v = Math.atan2(a.y - b.y, a.x - b.x) - Math.atan2(c.y - b.y, c.x - b.x);
  const d = Math.abs(v * 180 / Math.PI);
  return d > 180 ? 360 - d : d;
};

/** Knee angle and forward lean from the side of the body the camera sees best. */
export function measure(keypoints, minScore = 0.35) {
  const by = Object.fromEntries((keypoints || []).map(k => [k.part, k]));
  let best = null;
  for (const side of ['left', 'right']) {
    const points = ['Shoulder', 'Hip', 'Knee', 'Ankle'].map(p => by[side + p]);
    if (points.some(p => !p || p.score < minScore)) continue;
    const score = points.reduce((n, p) => n + p.score, 0);
    if (!best || score > best.score) best = { score, points: points.map(p => p.position) };
  }
  if (!best) return null;
  const [shoulder, hip, knee, ankle] = best.points;
  return {
    knee: angleAt(hip, knee, ankle),
    lean: Math.atan2(Math.abs(shoulder.x - hip.x), hip.y - shoulder.y) * 180 / Math.PI,
  };
}

export function labelFromAngles(m) {
  if (!m) return 'neutral';
  if (m.knee >= ANGLES.standing) return m.lean > ANGLES.lean ? 'neutral' : 'stand';
  if (m.knee > ANGLES.half) return null; // between poses
  if (m.lean > ANGLES.lean) return 'lean';
  return m.knee <= ANGLES.good ? 'good' : 'half';
}

export const POSES = { stand: 'Standing', good: 'Good squat', half: 'Half squat', lean: 'Leaning', neutral: 'Neutral' };
const ALIASES = [
  ['stand', /^(stand(ing)?( up| straight)?|up)$/],
  ['good', /^((good|full|deep) )?squat(s|ting)?$|^(good|down)$/],
  ['half', /^(half|shallow|partial)( squats?)?$/],
  ['lean', /^lean(ing)?( (too far )?forward)?$|^bad( form| squat)?$/],
  ['neutral', /^(neutral|idle|none|nothing|background|walking( around)?|out of (position|frame|view))$/],
];
/** Turns a class name into a pose id. Names the squat rules do not know become moves of their own: '~Tree pose'. */
export function poseForClass(name) {
  const text = String(name).trim().replace(/\s+/g, ' ').slice(0, 40), plain = text.toLowerCase().replace(/[_-]/g, ' ');
  if (!text) return null;
  return ALIASES.find(([, re]) => re.test(plain))?.[0] || '~' + text;
}
export const isMove = pose => typeof pose === 'string' && pose[0] === '~';
export const poseName = pose => (isMove(pose) ? pose.slice(1) : POSES[pose] || '');

/** Explains why a set of poses cannot be played or trained, or returns ''. */
export function poseProblem(poses) {
  const has = p => poses.includes(p), squat = ['good', 'half', 'lean'].some(has);
  if (!squat && !poses.some(isMove)) return 'Include at least one exercise pose, such as Good squat or a move of your own.';
  if (squat && !has('stand')) return 'Include “Standing”. Squats are counted from standing to standing.';
  if (!has('stand') && !has('neutral')) return 'Include “Standing” or “Neutral”, so the model knows when no move is happening.';
  return '';
}

export function labelFromPredictions(predictions) {
  const top = predictions.reduce((a, b) => (b.probability > a.probability ? b : a));
  return top.probability >= RULES.confidence ? poseForClass(top.className) : null;
}

/** Returns a clean Teachable Machine model address, '' for blank input, or null if it is not one. */
export function modelBase(input) {
  const text = String(input || '').trim();
  if (!text) return '';
  const m = /^https:\/\/teachablemachine\.withgoogle\.com\/models\/([\w-]+)(?:\/(?:model\.json|metadata\.json)?)?$/.exec(text);
  return m ? `https://teachablemachine.withgoogle.com/models/${m[1]}/` : null;
}

/** Only return players to the real hall (or a local test copy). */
export function hallReturn(value, local = false) {
  try {
    const url = new URL(value);
    if (url.origin === new URL(HALL_URL).origin) return url.href;
    if (local && /^(localhost|127\.0\.0\.1)$/.test(url.hostname) && /^https?:$/.test(url.protocol)) return url.href;
  } catch { /* Missing or malformed: use the public hall. */ }
  return HALL_URL;
}

/** Turns noisy per-frame labels into confirmed poses and finished reps. Times are in ms. */
export class RepTracker {
  constructor() { this.pose = null; this.candidate = null; this.lastStand = null; this.hold = null; this.clear(); }
  clear() { this.down = false; this.minKnee = 180; this.counts = { good: 0, half: 0, lean: 0 }; this.confirmed = new Set(); }
  /** Finishes a move that is still being held, for example when a video ends. */
  flush() {
    const h = this.hold; this.hold = null;
    return h && { kind: h.kind, start: h.start, seconds: (h.end - h.start) / 1000, knee: null };
  }
  push(label, now, knee = null) {
    if (this.down && knee !== null) this.minKnee = Math.min(this.minKnee, knee);
    if (!label) return null; // uncertain frame
    if (this.candidate?.label !== label) this.candidate = { label, since: now, frames: 0 };
    this.candidate.frames++;
    if (label === 'stand' && !this.down) this.lastStand = now;
    if (label in this.counts) this.counts[label]++;
    const c = this.candidate;
    if (c.frames < RULES.holdFrames || now - c.since < RULES.holdMs) return null;
    this.pose = label;
    if (isMove(label)) {
      // A move of the player's own counts once they leave it, timed by how long they held it.
      const ended = this.hold && this.hold.kind !== label ? this.flush() : null;
      this.hold ||= { kind: label, start: c.since }; this.hold.end = now;
      this.clear(); this.lastStand = null;
      return ended;
    }
    if (this.hold) {
      const ended = this.flush();
      if (label === 'stand') this.lastStand = now;
      return ended;
    }
    if (label in this.counts) {
      if (this.lastStand === null) { this.clear(); return null; } // must start from standing
      this.down = true;
      this.confirmed.add(label);
      if (knee !== null) this.minKnee = Math.min(this.minKnee, knee);
    } else if (label === 'neutral') {
      if (now - c.since > 1000) { this.clear(); this.lastStand = null; }
    } else if (this.down) {
      const { counts, confirmed } = this;
      const kind = confirmed.has('lean') && counts.lean > counts.good ? 'lean' : confirmed.has('good') ? 'good' : confirmed.has('half') ? 'half' : 'lean';
      const rep = { kind, start: this.lastStand, seconds: (c.since - this.lastStand) / 1000, knee: this.minKnee < 180 ? Math.round(this.minKnee) : null };
      this.clear();
      this.lastStand = now;
      return rep;
    } else this.clear();
    return null;
  }
}

const isFast = rep => (isMove(rep.kind) ? rep.seconds < RULES.minHoldSeconds : rep.kind === 'good' && rep.seconds < RULES.minRepSeconds);
export const MONSTERS = ['Moss Golem', 'Ember Brute', 'Frost Hulk', 'Void Titan'];

export class Battle {
  constructor() {
    this.time = RULES.matchSeconds; this.hearts = RULES.hearts; this.score = 0; this.combo = 0; this.bestCombo = 0;
    this.defeated = 0; this.reps = []; this.elapsed = 0; this.lastRep = null; this.over = false; this.spawn();
  }
  spawn() {
    this.name = MONSTERS[this.defeated % MONSTERS.length];
    this.maxHp = 60 + this.defeated * 25; this.hp = this.maxHp; this.charge = 0;
  }
  /** Returns 'hit' when the monster attacks. It waits while a move is being held. */
  update(dt, holding = false) {
    if (this.over) return null;
    this.elapsed += dt; this.time = Math.max(0, this.time - dt); if (!holding) this.charge += dt / RULES.monsterAttackSeconds;
    let event = null;
    if (this.charge >= 1) { this.charge = 0; this.hearts--; this.combo = 0; event = 'hit'; }
    if (this.time <= 0 || this.hearts <= 0) this.over = true;
    return event;
  }
  rep(rep) {
    if (this.over) return null;
    const move = isMove(rep.kind), fast = isFast(rep);
    let damage, tip;
    if ((rep.kind === 'good' || move) && !fast) {
      const steady = this.lastRep !== null && this.elapsed - this.lastRep <= RULES.comboGapSeconds;
      const close = !rep.match || rep.match.score >= RULES.comboMatch;
      this.combo = !close ? 0 : steady ? this.combo + 1 : 1;
      this.bestCombo = Math.max(this.bestCombo, this.combo);
      damage = 20 + Math.min(Math.max(0, this.combo - 1), 5) * 4; tip = this.combo > 1 ? `${this.combo}× combo!` : move ? `${poseName(rep.kind)}!` : 'Great squat!';
      this.charge = 0;
    } else if (fast) { damage = 12; tip = move ? 'Hold it a little longer' : 'Good depth. Slow down for full power'; this.charge = Math.max(0, this.charge - .5); }
    else {
      this.combo = 0; damage = rep.kind === 'half' ? 8 : 6;
      tip = rep.kind === 'half' ? 'Go a little lower' : 'Keep your chest up';
      this.charge = Math.max(0, this.charge - .25);
    }
    if (rep.match) {
      damage = Math.round(damage * (.5 + rep.match.score / 100 * .75)); // Up to 25% extra for copying the expert.
      tip = `${rep.match.score}% match. ${(!fast && rep.match.tip) || tip}`;
    }
    this.lastRep = this.elapsed;
    this.reps.push({ ...rep, fast });
    this.hp -= damage; this.score += damage * 10;
    const defeated = this.hp <= 0;
    if (defeated) { this.defeated++; this.score += 250; this.spawn(); }
    return { damage, tip, defeated };
  }
  report() { return summarize(this.reps); }
}

/** Form report for a match or an uploaded video. */
export function summarize(reps) {
  const moves = [...new Set(reps.map(r => r.kind).filter(isMove))].map(kind => {
    const same = reps.filter(r => r.kind === kind);
    return { name: poseName(kind), count: same.length, seconds: same.reduce((n, r) => n + r.seconds, 0) };
  });
  const scored = reps.filter(r => r.match), match = scored.length ? Math.round(scored.reduce((n, r) => n + r.match.score, 0) / scored.length) : null;
  const coach = scored.filter(r => r.match.tip).sort((a, b) => a.match.score - b.match.score)[0]?.match.tip;
  const all = reps; reps = reps.filter(r => !isMove(r.kind));
  const count = k => reps.filter(r => r.kind === k).length;
  const good = count('good'), half = count('half'), lean = count('lean'), total = reps.length;
  const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const times = reps.map(r => r.seconds), tempo = mean(times);
  const spread = times.length > 1 ? Math.sqrt(mean(times.map(t => (t - tempo) ** 2))) : null;
  const fast = reps.filter(r => r.fast).length;
  const tip = coach ? `To match the expert: ${coach[0].toLowerCase()}${coach.slice(1)}.` : !all.length ? 'No moves were counted. Get your whole body in view, then try again.'
    : !total ? (all.some(r => r.fast) ? 'Hold each move a little longer for full power.' : 'Clean run. Keep that steady rhythm.')
    : half >= lean && half > 0 && half >= fast ? 'Most missed power came from shallow squats. Try bending a little deeper.'
    : lean > 0 && lean >= fast ? 'You leaned forward on some squats. Try keeping your chest higher.'
    : fast ? 'Your depth was good. Slow down to build bigger combos.'
    : 'Clean run. Keep that steady rhythm to beat your score.';
  return { total, good, half, lean, accuracy: total ? Math.round(good / total * 100) : 0, tempo, spread,
    knee: mean(reps.filter(r => r.knee !== null).map(r => r.knee)), moves, match, tip };
}

/** Counts reps in analyzed video frames: [{t: seconds, label, knee}]. */
export function labelReps(frames) {
  const tracker = new RepTracker(), reps = [];
  for (const f of frames) {
    const rep = tracker.push(f.label, f.t * 1000, f.knee);
    if (rep) reps.push({ ...rep, fast: isFast(rep), start: rep.start / 1000 });
  }
  const held = tracker.flush();
  if (held) reps.push({ ...held, fast: isFast(held), start: held.start / 1000 });
  return reps;
}

/** Groups neighbouring frames that share a label. */
export function segmentsOf(frames) {
  const out = [];
  frames.forEach((f, i) => {
    const last = out.at(-1);
    if (last && last.label === f.label) last.last = i; else out.push({ label: f.label, first: i, last: i });
  });
  return out;
}

/** Holds back the end of each pose in each clip: neighbouring frames look alike, so a random split would flatter. */
export function splitSamples(clips) {
  const train = [], test = [];
  for (const samples of clips) for (const pose of new Set(samples.map(s => s.pose))) {
    const same = samples.filter(s => s.pose === pose), cut = same.length < 10 ? same.length : Math.floor(same.length * .8);
    train.push(...same.slice(0, cut)); test.push(...same.slice(cut));
  }
  return { train, test };
}

/** Report lines for the results screens. Squat details appear only when they mean something. */
export function reportRows(r) {
  const secs = (n, sign = '') => (n === null ? '–' : `${sign}${n.toFixed(1)} s`);
  const rows = r.moves.map(m => [m.name, `${m.count} × (${secs(m.seconds)} held)`]);
  if (r.match !== null) rows.unshift(['Expert match', r.match + '%']);
  if (r.total || !r.moves.length) rows.push(['Good squats', `${r.good} of ${r.total}`], ['Good form', r.accuracy + '%'], ['Half squats', r.half], ['Leaning forward', r.lean],
    ['Average squat', secs(r.tempo)], ['Tempo variation', secs(r.spread, '±')], ['Average knee angle at lowest', r.knee === null ? '–' : Math.round(r.knee) + '°']);
  return rows;
}
