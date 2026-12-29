import { RULES } from './config.js';
import { Battle, RepTracker, hallReturn, isMove, labelFromAngles, poseName, reportRows } from './engine.js';
import { bodyAngles, framesIn, matchExpert } from './match.js';
import { SIZE, detect, fillSources, loadExperts, loadModel, store } from './pose.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
for (const a of document.querySelectorAll('.hall')) a.href = hallReturn(params.get('return'), local);
fillSources($('source'), $('model')); $('studio').href = 'studio.html' + location.search;

let phase = 'menu', mode = null, battle = null, tracker = null, countdown = 0;
let knee = 175, lean = 5, shake = 0, swing = 0, hurt = 0, messageUntil = 0;
let model = null, ready = 'stand', stream = null, video = null, run = 0;
let goals = ['Squat'], experts = [], recent = [];
const held = { squat: false, lean: false };

function say(text, seconds = 1.4) { $('message').textContent = text; messageUntil = performance.now() + seconds * 1000; }
function show() {
  $('menu').hidden = phase !== 'menu'; $('results').hidden = phase !== 'results';
  const playing = ['ready', 'countdown', 'battle'].includes(phase);
  $('hud').hidden = $('quit').hidden = !playing;
  $('camera').hidden = !playing || mode !== 'camera';
}

// ----- Pose tracking -----
async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use a camera here. Try Chrome, Edge or Safari over HTTPS.');
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } }); }
  catch (e) {
    throw new Error(e.name === 'NotAllowedError' ? 'Camera access is blocked. Allow it in your browser settings, then try again.'
      : e.name === 'NotFoundError' ? 'No camera was found. Connect one, or try without a camera.'
      : 'The camera could not start. Close other apps using it, then try again.');
  }
  video = document.createElement('video'); video.muted = true; video.playsInline = true; video.srcObject = stream;
  await video.play();
}
function closeCamera() { stream?.getTracks().forEach(t => t.stop()); stream = video = null; }

const preview = $('preview'), pctx = preview.getContext('2d');
const frame = document.createElement('canvas'); frame.width = frame.height = SIZE;
const fctx = frame.getContext('2d');
async function trackLoop(id) {
  let failures = 0;
  while (id === run && video) {
    try {
      // Mirrored centre square: the same framing Teachable Machine uses while training.
      const size = Math.min(video.videoWidth, video.videoHeight);
      if (size) {
        fctx.save(); fctx.translate(SIZE, 0); fctx.scale(-1, 1);
        fctx.drawImage(video, (video.videoWidth - size) / 2, (video.videoHeight - size) / 2, size, size, 0, 0, SIZE, SIZE);
        fctx.restore();
        const { keypoints, m, label } = await detect(model, frame);
        if (id !== run) return;
        pctx.drawImage(frame, 0, 0);
        if (keypoints.length) { tmPose.drawKeypoints(keypoints, 0.35, pctx); tmPose.drawSkeleton(keypoints, 0.35, pctx); }
        const t = performance.now(); recent.push({ t, angles: bodyAngles(keypoints) });
        while (recent[0].t < t - 60000) recent.shift();
        onPose(label, m);
      }
      failures = 0;
    } catch (e) {
      if (++failures > 20) { console.error(e); stop(); $('error').textContent = 'Pose tracking stopped working. Reload the page to try again.'; return; }
    }
    await new Promise(requestAnimationFrame);
  }
}

function onPose(label, m) {
  if (m) { knee += (m.knee - knee) * .5; lean += (m.lean - lean) * .5; }
  const rep = tracker.push(label, performance.now(), m ? m.knee : null);
  $('pose').textContent = tracker.pose === 'neutral' ? 'Get into position' : poseName(tracker.pose) || 'Looking for you';
  if (phase === 'ready' && tracker.pose === ready) { phase = 'countdown'; countdown = 3; }
  if (rep && phase === 'battle') {
    if (mode === 'camera') rep.match = matchExpert(framesIn(recent, rep.start, rep.start + rep.seconds * 1000), rep.kind, experts);
    const hit = battle.rep(rep);
    if (hit) { swing = 1; shake = hit.damage / 40; say(hit.defeated ? 'Monster defeated! +250' : `${hit.tip} −${hit.damage}`); }
  }
}

// ----- Match flow -----
async function start(nextMode) {
  $('error').textContent = ''; const id = ++run;
  if (nextMode === 'camera') {
    for (const b of ['play', 'demo', 'again']) $(b).disabled = true;
    $('play').textContent = $('again').textContent = 'Starting camera…';
    try { await openCamera(); model = await loadModel($('source').value, $('model').value); experts = await loadExperts(); recent = []; }
    catch (e) { closeCamera(); phase = 'menu'; show(); $('error').textContent = e.message; return; }
    finally { for (const b of ['play', 'demo', 'again']) $(b).disabled = false; $('play').textContent = 'Play with camera'; $('again').textContent = 'Play again'; }
  }
  const poses = nextMode === 'camera' ? model.poses : ['stand', 'good'];
  // A model without Standing starts from any resting position in view.
  ready = poses.includes('stand') ? 'stand' : 'neutral'; goals = [...(poses.includes('good') ? ['Squat'] : []), ...poses.filter(isMove).map(poseName)];
  mode = nextMode; battle = new Battle(); tracker = new RepTracker(); phase = 'ready'; knee = 175; lean = 5; held.squat = held.lean = false;
  document.activeElement?.blur(); show();
  say(mode === 'camera' ? (ready === 'stand' ? 'Stand with your whole body in view' + (goals[0] === 'Squat' ? ', side-on' : '') : 'Get your whole body in view') : 'Hold Space, ↓ or the screen to squat. Release to stand.', 600);
  if (mode === 'camera') trackLoop(id);
}
function stop() { run++; closeCamera(); phase = 'menu'; messageUntil = 0; show(); }
function finish() {
  run++; closeCamera(); phase = 'results'; messageUntil = 0;
  const r = battle.report(), best = Number(store.get('best')) || 0, record = mode === 'camera' && battle.score > best;
  if (record) store.set('best', battle.score);
  $('result-title').textContent = battle.hearts > 0 ? 'Time! You survived' : 'The monsters won';
  $('result-score').textContent = `Score ${battle.score}` + (mode !== 'camera' ? ' (practice)' : record ? ', a new best!' : `. Best ${best}`);
  const rows = [['Monsters defeated', battle.defeated], ['Best combo', battle.bestCombo], ...reportRows(r)];
  $('stats').replaceChildren(...rows.flatMap(([k, v]) => { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = k; dd.textContent = v; return [dt, dd]; }));
  $('tip').textContent = r.tip; show(); $('again').focus();
}
$('play').onclick = () => start('camera'); $('demo').onclick = () => start('demo');
$('again').onclick = () => start(mode); $('back').onclick = stop;
$('quit').onclick = () => (phase === 'battle' ? finish() : stop());
const key = down => e => {
  if (mode !== 'demo' || !['ready', 'countdown', 'battle'].includes(phase)) return;
  if (e.target instanceof HTMLButtonElement && e.code === 'Space') return;
  if (['Space', 'ArrowDown', 'KeyS'].includes(e.code)) held.squat = down; else if (e.code === 'KeyL') held.lean = down; else return;
  e.preventDefault();
};
addEventListener('keydown', key(true)); addEventListener('keyup', key(false));
$('arena').addEventListener('pointerdown', () => { held.squat = true; });
for (const n of ['pointerup', 'pointercancel', 'blur']) addEventListener(n, () => { held.squat = held.lean = false; });
addEventListener('pagehide', closeCamera);

// ----- Blocky arena -----
const arena = $('arena'), g = arena.getContext('2d');
const SKINS = [['#5f8f43', '#3f6a2f', '#ffe066'], ['#b5482d', '#7d2c1e', '#ffd36b'], ['#7fb9d6', '#4c86a8', '#ffffff'], ['#5a3f86', '#38245c', '#ff7be0']];
const box = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), Math.ceil(w), Math.ceil(h)); };
function limb(x1, y1, x2, y2, w, c) { g.strokeStyle = c; g.lineWidth = w; g.lineCap = 'butt'; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); }
function drawHero(x, ground, u) {
  // The hero copies the player's knee bend and lean.
  const bend = Math.max(0, Math.min(1, (175 - knee) / 95)), half = bend * 48 * Math.PI / 180, L = u * 3.2;
  const kx = x + Math.sin(half) * L, ky = ground - u * .6 - Math.cos(half) * L, hx = kx - Math.sin(half * 1.25) * L, hy = ky - Math.cos(half * 1.25) * L;
  const t = Math.min(70, lean) * Math.PI / 180, sx = hx + Math.sin(t) * u * 4, sy = hy - Math.cos(t) * u * 4;
  limb(x, ground - u * .6, kx, ky, u * 1.5, '#2f3f7a'); limb(kx, ky, hx, hy, u * 1.7, '#3a4e96');
  box(x - u * .8, ground - u * .8, u * 2.4, u * .8, '#3b2a20');
  limb(hx, hy, sx, sy, u * 2.3, '#2aa198');
  const reach = u * (2.4 + swing * 2.2); limb(sx, sy + u * .7, sx + reach, sy + u * (.7 - swing), u * 1.1, '#d9a27a');
  g.save(); g.translate(sx + reach, sy + u * (.7 - swing)); g.rotate(.5 + swing * .9); box(-u * .2, -u * 4, u * .7, u * 4, '#d8f6ff'); box(-u * .8, -u * .5, u * 1.9, u * .5, '#7a5a2c'); g.restore();
  box(sx - u * 1.3, sy - u * 2.9, u * 2.7, u * 2.7, '#d9a27a'); box(sx - u * 1.3, sy - u * 2.9, u * 2.7, u * .8, '#4a2f1b'); box(sx + u * .6, sy - u * 1.7, u * .45, u * .45, '#1c2b4a');
}
function drawMonster(x, ground, u, now) {
  const [skin, dark, eye] = SKINS[battle ? battle.defeated % 4 : 0], lunge = battle ? Math.max(0, battle.charge - .8) * 5 : 0;
  const px = x + Math.sin(now / 25) * shake * u * 2 - lunge * u * 1.5, bob = Math.sin(now / 450) * u * .2, y = ground - u * 11 + bob;
  box(px - u * 2.4, ground - u * 3.2, u * 1.9, u * 3.2, dark); box(px + u * .5, ground - u * 3.2, u * 1.9, u * 3.2, dark);
  box(px - u * 3, y + u * 3.4, u * 6, u * 4.8, skin); box(px - u * 1.6, y + u * 4.6, u * 3.2, u * 2.4, dark);
  box(px - u * 4.6, y + u * (3.6 - lunge * 2), u * 1.6, u * 4.8, dark); box(px + u * 3, y + u * 3.6, u * 1.6, u * 4.8, dark);
  box(px - u * 2.2, y - u * .4, u * 4.4, u * 3.8, skin); box(px - u * 1.6, y + u * .8, u, u * .8, eye); box(px + u * .5, y + u * .8, u, u * .8, eye); box(px - u * 1.3, y + u * 2.3, u * 2.6, u * .5, '#1b1b1b');
}
function draw(now) {
  const dpr = Math.min(2, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  if (arena.width !== Math.round(W * dpr) || arena.height !== Math.round(H * dpr)) { arena.width = Math.round(W * dpr); arena.height = Math.round(H * dpr); }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const u = Math.min(W / 34, H / 27), ground = H * .74, b = u * 2.4;
  box(0, 0, W, H, '#8fcbe3');
  for (let i = 0; i < 5; i++) { const x = ((i * 310 + now / 90) % (W + 300)) - 200, y = H * (.12 + (i % 3) * .09); box(x, y, u * 7, u * 1.4, '#f4fbff'); box(x + u * 1.4, y - u, u * 3.6, u, '#f4fbff'); }
  for (let x = 0, i = 0; x < W; x += b, i++) {
    box(x, ground, b, b * .45, i % 2 ? '#68ad45' : '#61a340');
    for (let y = ground + b * .45, j = 0; y < H; y += b, j++) box(x, y, b, b, (i * 7 + j * 3) % 5 < 2 ? '#7d5736' : '#85603c');
  }
  const inFight = battle && phase !== 'menu', mx = W * (W < 600 ? .72 : .64);
  drawHero(W * .26, ground, u); drawMonster(mx, ground, u, now);
  if (inFight && phase !== 'results') {
    const w = u * 11, x = mx - w / 2, y = ground - u * 14.4;
    g.fillStyle = '#17231a'; g.font = `700 ${Math.max(13, u * 1.1)}px "Courier New",monospace`; g.textAlign = 'center'; g.fillText(battle.name, mx, y - 6);
    box(x - 3, y - 3, w + 6, u + 6, '#0d1417'); box(x, y, w * Math.max(0, battle.hp / battle.maxHp), u, '#e0483c');
    box(x - 3, y + u + 3, w + 6, u * .5 + 3, '#0d1417'); box(x, y + u + 3, w * Math.min(1, battle.charge), u * .5, '#ffb52e');
  }
  if (hurt > 0) { g.globalAlpha = hurt * .4; box(0, 0, W, H, '#c81e1e'); g.globalAlpha = 1; }
}
let last = performance.now();
function tick(now) {
  const dt = Math.min(.1, Math.max(0, (now - last) / 1000)); last = now;
  if (mode === 'demo' && ['ready', 'countdown', 'battle'].includes(phase)) {
    // Practice mode feeds simulated angles through the same tracker as the camera.
    const down = held.squat || held.lean, k = Math.max(88, Math.min(175, knee + (down ? -150 : 190) * dt)), l = held.lean ? 65 : 5 + (175 - k) * .35;
    knee = k; lean = l; onPose(labelFromAngles({ knee, lean }), { knee, lean });
  }
  if (phase === 'countdown') {
    countdown -= dt;
    if (countdown <= 0) { phase = 'battle'; say(goals.length > 3 ? 'Go!' : goals.join(' or ') + '!'); } else say(String(Math.ceil(countdown)));
  } else if (phase === 'battle') {
    if (battle.update(dt, isMove(tracker.pose)) === 'hit') { hurt = 1; say('The monster hit you!'); }
    if (battle.over) finish();
  }
  if (battle) {
    $('score').textContent = battle.score; $('time').textContent = Math.ceil(battle.time); $('combo').textContent = battle.combo;
    $('hearts').textContent = '♥'.repeat(battle.hearts) + '♡'.repeat(RULES.hearts - battle.hearts);
  }
  if (now > messageUntil) $('message').textContent = '';
  swing = Math.max(0, swing - dt * 3); shake = Math.max(0, shake - dt * 1.5); hurt = Math.max(0, hurt - dt * 2);
  draw(now); requestAnimationFrame(tick);
}
show(); requestAnimationFrame(tick);
