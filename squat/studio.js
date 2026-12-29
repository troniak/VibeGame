import { POSES, isMove, labelReps, poseForClass, poseName, poseProblem, reportRows, segmentsOf, splitSamples, summarize } from './engine.js';
import { bodyAngles, framesIn, matchExpert, resample } from './match.js';
import { SIZE, addClip, allClips, clearClips, detect, downloadExperts, downloadTrained, fillSources, forgetModel, loadExperts, loadModel, saveExperts, saveTrained, savedExperts, store, trainedInfo } from './pose.js';

const $ = id => document.getElementById(id);
const MOVE_COLORS = ['#b77bf0', '#2ec4b6', '#ff8fc7', '#c9d64a', '#f08a4b', '#7f9cff'];
const BLANK = [['blank', 'Nothing, I will label it myself']];
const COLORS = { stand: '#4f9bd9', good: '#58b14c', half: '#ffb52e', lean: '#e0483c', neutral: '#8b979d' };
const ANALYZE_FPS = 10, TRAIN_FPS = 5, MAX_SECONDS = 300;
const video = $('video'), overlay = $('overlay'), octx = overlay.getContext('2d');
let frames = [], from = null, to = null, busy = false, cancelled = false, url = null, fileName = '', source = '', experts = [];

$('game').href = './' + location.search;
fillSources($('source'), $('model'), BLANK);
// Moves the player has named, plus any already in the trained model.
let moves = [];
try { moves = JSON.parse(store.get('moves')) || []; } catch { /* Start with none. */ }
function addMoves(poses) {
  for (const p of poses) if (isMove(p) && !moves.some(m => m.toLowerCase() === p.toLowerCase())) moves.push(p);
  store.set('moves', JSON.stringify(moves));
}
addMoves((trainedInfo()?.labels || []).map(poseForClass));
const allPoses = () => [...Object.keys(POSES), ...moves];
const color = p => COLORS[p] || MOVE_COLORS[Math.max(0, moves.indexOf(p)) % MOVE_COLORS.length];
function fillPoses(select, value) { select.replaceChildren(...allPoses().map(p => new Option(poseName(p), p)), new Option('Skip', '')); select.value = value; }
fillPoses($('range-pose'), 'stand');
$('new-move').onsubmit = e => {
  e.preventDefault(); if (busy) return;
  let pose = poseForClass($('move-name').value); if (!pose) return;
  addMoves([pose]); if (isMove(pose)) pose = moves.find(m => m.toLowerCase() === pose.toLowerCase());
  $('move-name').value = ''; render(); $('range-pose').value = pose;
};
const clock = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const tick = () => new Promise(r => setTimeout(r));

function setBusy(on) {
  busy = on; cancelled = false;
  for (const id of ['file', 'analyze', 'add', 'train', 'clear', 'source', 'model', 'flip', 'base', 'apply']) $(id).disabled = on;
  $('analyze').disabled = on || !url; $('cancel').hidden = $('progress').hidden = !on; $('progress').value = 0;
  video.controls = !on;
}
/** Runs one long task at a time and shows its errors next to the controls. */
async function task(output, work) {
  if (busy) return;
  setBusy(true); output.classList.remove('bad');
  try { await work(); }
  catch (e) { if (cancelled) output.textContent = 'Cancelled.'; else { console.error(e); output.classList.add('bad'); output.textContent = e.message; } }
  finally { setBusy(false); }
}
const checkCancel = () => { if (cancelled) throw new Error('Cancelled'); };
$('cancel').onclick = () => { cancelled = true; };

// ----- Reading video -----
const once = (event, ms) => new Promise((resolve, reject) => {
  const end = (f, v) => () => { clearTimeout(timer); video.removeEventListener(event, ok); video.removeEventListener('error', bad); f(v); };
  const ok = end(resolve), bad = end(reject, new Error('This video format is not supported here. Save it as an MP4 (H.264) and try again.'));
  const timer = setTimeout(end(reject, new Error('This video took too long to read. Try a shorter clip or an MP4 file.')), ms);
  video.addEventListener(event, ok); video.addEventListener('error', bad);
});
async function seek(t) {
  if (Math.abs(video.currentTime - t) < .001 && video.readyState >= 2) return;
  const done = once('seeked', 15000); video.currentTime = t; await done;
}
$('file').onchange = () => task($('status'), async () => {
  const file = $('file').files[0]; if (!file) return;
  if (url) URL.revokeObjectURL(url);
  url = null; frames = []; from = to = null; fileName = file.name; source = `${file.name}:${file.size}`;
  for (const id of ['player', 'report', 'labels']) $(id).hidden = true;
  const next = URL.createObjectURL(file), ready = once('loadeddata', 30000);
  video.src = next; await ready;
  if (!video.videoWidth) throw new Error('This file has no video picture.');
  if (!Number.isFinite(video.duration)) { await seek(1e7); await seek(0); } // Browser recordings omit their length.
  if (video.duration > MAX_SECONDS + 1) throw new Error('This video is longer than 5 minutes. Trim it, then choose it again.');
  url = next; $('stage').style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
  $('stage').style.maxWidth = `calc(70vh * ${video.videoWidth / video.videoHeight})`;
  overlay.width = video.videoWidth; overlay.height = video.videoHeight;
  $('player').hidden = false; $('status').textContent = 'Ready to analyze.';
});

const square = document.createElement('canvas'); square.width = square.height = SIZE;
const sctx = square.getContext('2d');
/** The whole picture, fitted into a square so heads and feet are never cropped. */
function capture(flip) {
  const s = SIZE / Math.max(video.videoWidth, video.videoHeight), w = video.videoWidth * s, h = video.videoHeight * s;
  sctx.setTransform(1, 0, 0, 1, 0, 0); sctx.fillStyle = '#000'; sctx.fillRect(0, 0, SIZE, SIZE);
  if (flip) sctx.setTransform(-1, 0, 0, 1, SIZE, 0);
  sctx.drawImage(video, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
  return square;
}
function drawBody(frame) {
  octx.clearRect(0, 0, overlay.width, overlay.height);
  if (!frame) return;
  const s = Math.max(video.videoWidth, video.videoHeight) / SIZE, dx = (SIZE - video.videoWidth / s) / 2, dy = (SIZE - video.videoHeight / s) / 2;
  const at = Object.fromEntries(frame.keypoints.filter(k => k.score > .35).map(k => [k.part, [(k.position.x - dx) * s, (k.position.y - dy) * s]]));
  octx.strokeStyle = octx.fillStyle = frame.label ? color(frame.label) : '#fff'; octx.lineWidth = Math.max(3, overlay.width / 160);
  for (const side of ['left', 'right']) for (const [a, b] of [['Shoulder', 'Hip'], ['Hip', 'Knee'], ['Knee', 'Ankle'], ['Shoulder', 'Elbow'], ['Elbow', 'Wrist']]) {
    const p = at[side + a], q = at[side + b]; if (!p || !q) continue;
    octx.beginPath(); octx.moveTo(...p); octx.lineTo(...q); octx.stroke();
  }
  for (const [x, y] of Object.values(at)) { octx.beginPath(); octx.arc(x, y, octx.lineWidth * 1.3, 0, 7); octx.fill(); }
}

// ----- Analysis -----
$('analyze').onclick = () => task($('status'), async () => {
  video.pause(); $('status').textContent = 'Loading pose tracking…';
  const model = await loadModel($('source').value, $('model').value), flip = $('flip').checked, found = [];
  const total = Math.max(1, Math.floor(video.duration * ANALYZE_FPS));
  for (let i = 0; i < total; i++) {
    checkCancel(); await seek(i / ANALYZE_FPS);
    const { keypoints, m, label } = await detect(model, capture(flip));
    if (flip) for (const k of keypoints) k.position.x = SIZE - k.position.x;
    found.push({ t: i / ANALYZE_FPS, label, knee: m ? m.knee : null, keypoints, angles: bodyAngles(keypoints) }); drawBody(found[i]);
    $('progress').value = (i + 1) / total; $('status').textContent = `Analyzing ${clock(i / ANALYZE_FPS)} of ${clock(video.duration)}`;
    await tick();
  }
  addMoves(model.classify ? model.poses : []); frames = found; from = to = null; await seek(0); render();
  $('status').textContent = 'Analysis complete.';
});
function render() {
  // A video is never scored against itself.
  const others = experts.filter(e => e.source !== source), reps = labelReps(frames);
  for (const rep of reps) rep.match = matchExpert(framesIn(frames, rep.start - .01, rep.start + rep.seconds + .01), rep.kind, others);
  const r = summarize(reps), body = frames.some(f => f.keypoints.length);
  $('stats').replaceChildren(...reportRows(r).flatMap(([k, v]) => { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = k; dd.textContent = v; return [dt, dd]; }));
  $('tip').textContent = !body ? 'Nobody was found. Film one person with the head and feet in view.' : frames.some(f => f.label) ? r.tip : 'Label the moves below to teach them to the model.';
  $('reps').replaceChildren(...reps.map((rep, i) => jump(rep.start, `${i + 1}: ${poseName(rep.kind)}, ${rep.seconds.toFixed(1)} s${rep.knee === null ? '' : `, ${rep.knee}°`}${rep.match ? `. ${rep.match.score}% match${rep.match.tip ? '. ' + rep.match.tip : ''}` : ''}`)));
  $('segments').replaceChildren(...segmentsOf(frames).map(s => {
    const row = document.createElement('div'), select = document.createElement('select'); row.className = 'row';
    fillPoses(select, s.label || '');
    const end = frames[s.last].t + 1 / ANALYZE_FPS;
    select.setAttribute('aria-label', `Label from ${clock(frames[s.first].t)} to ${clock(end)}`);
    select.onchange = () => { relabel(s.first, s.last, select.value); };
    row.append(jump(frames[s.first].t, `${clock(frames[s.first].t)}–${clock(end)}`), select); return row;
  }));
  fillPoses($('range-pose'), $('range-pose').value);
  $('range-text').textContent = from === null && to === null ? 'Label the whole video' : `Label ${clock(from ?? 0)} to ${clock(to ?? video.duration)}`;
  $('report').hidden = $('labels').hidden = false; drawTimeline();
}
function jump(t, text) { const b = document.createElement('button'); b.className = 'secondary jump'; b.textContent = text; b.onclick = () => { if (!busy) { video.pause(); video.currentTime = t; } }; return b; }
function relabel(first, last, label) { if (busy) return; for (let i = first; i <= last; i++) frames[i].label = label || null; render(); }
$('from').onclick = () => { from = video.currentTime; if (to !== null && to <= from) to = null; render(); };
$('to').onclick = () => { to = video.currentTime; if (from !== null && from >= to) from = null; render(); };
$('apply').onclick = () => {
  const inside = frames.map((f, i) => i).filter(i => frames[i].t >= (from ?? 0) - .05 && frames[i].t <= (to ?? Infinity) + .05);
  from = to = null; if (inside.length) relabel(inside[0], inside.at(-1), $('range-pose').value);
};
function drawTimeline() {
  const c = $('timeline'), g = c.getContext('2d'); c.width = c.clientWidth || 600; g.fillStyle = '#0d1417'; g.fillRect(0, 0, c.width, 28);
  if (!frames.length) return;
  const w = c.width / frames.length;
  frames.forEach((f, i) => { if (f.label) { g.fillStyle = color(f.label); g.fillRect(i * w, 0, Math.ceil(w), 28); } });
  g.fillStyle = '#fff'; g.fillRect(Math.min(c.width - 3, video.currentTime / video.duration * c.width), 0, 3, 28);
}
$('timeline').onclick = e => { if (!busy && frames.length) video.currentTime = e.offsetX / $('timeline').clientWidth * video.duration; };
function follow() {
  if (busy || !frames.length) return;
  const f = frames[Math.min(frames.length - 1, Math.round(video.currentTime * ANALYZE_FPS))];
  drawBody(f); drawTimeline(); $('now').textContent = `${clock(video.currentTime)} · ${poseName(f.label) || 'No label'}${f.knee === null ? '' : ` · knee ${Math.round(f.knee)}°`}`;
}
for (const e of ['timeupdate', 'seeked']) video.addEventListener(e, follow);
video.addEventListener('play', function loop() { follow(); if (!video.paused) requestAnimationFrame(loop); });
addEventListener('resize', drawTimeline);

// ----- Expert examples -----
$('expert').onclick = () => {
  if (busy) return;
  const good = labelReps(frames).filter(r => (r.kind === 'good' || isMove(r.kind)) && !r.fast), out = $('expert-status');
  const added = good.map(r => ({ kind: r.kind, source, angles: framesIn(frames, r.start - .01, r.start + r.seconds + .01) })).filter(e => e.angles.length >= 3).map(({ angles, ...e }) => ({ ...e, frames: resample(angles) }));
  if (!added.length) { out.textContent = 'Label at least one complete good squat or move first.'; return; }
  const list = [...savedExperts().filter(e => e.source !== source), ...added]; // Saving again replaces this video's examples.
  if (list.length > 200) { out.textContent = 'You have reached 200 examples. Delete them to start again.'; return; }
  try { saveExperts(list); } catch { out.textContent = 'This browser could not store the examples. Free some space or leave private browsing.'; return; }
  out.textContent = `Saved ${added.length} expert ${added.length === 1 ? 'example' : 'examples'}. Now analyze another video to see how closely it matches.`; showExperts();
};
async function showExperts() {
  experts = await loadExperts(); const counts = {}; for (const e of experts) counts[e.kind] = (counts[e.kind] || 0) + 1;
  $('experts').textContent = experts.length ? `Comparing with: ${Object.entries(counts).map(([k, n]) => `${poseName(k)} (${n})`).join(', ')}.` : 'No expert examples yet. Analyze an expert’s video, check its labels, then save it as an example.';
  $('download-experts').hidden = $('clear-experts').hidden = !savedExperts().length;
  if (frames.length) render();
}
$('clear-experts').onclick = () => { if (!busy && confirm('Delete all expert examples from this browser?')) { saveExperts([]); $('expert-status').textContent = ''; showExperts(); } };
$('download-experts').onclick = downloadExperts;
showExperts();

// ----- Training -----
$('add').onclick = () => task($('status'), async () => {
  video.pause(); const model = await loadModel($('source').value, $('model').value);
  const chosen = frames.filter((f, i) => f.label && i % (ANALYZE_FPS / TRAIN_FPS) === 0), samples = [];
  if (!chosen.length) throw new Error('Label at least one part of the video first.');
  for (const [i, f] of chosen.entries()) {
    checkCancel(); await seek(f.t);
    // Learn both directions, so it does not matter which way someone faces.
    for (const flip of [false, true]) {
      const { pose, posenetOutput } = await model.net.estimatePose(capture(flip));
      if (f.label === 'neutral' || pose?.keypoints.filter(k => k.score > .3).length >= 6) samples.push({ pose: f.label, data: Float32Array.from(posenetOutput) });
    }
    $('progress').value = (i + 1) / chosen.length; $('status').textContent = `Reading training frame ${i + 1} of ${chosen.length}`; await tick();
  }
  if (!samples.length) throw new Error('Nobody was found in the labeled parts of this video.');
  try { await addClip({ name: fileName, samples }); } catch { throw new Error('This browser could not store the samples. Free some space or leave private browsing, then try again.'); }
  $('status').textContent = 'Added to your training videos.'; await showSet();
});
async function showSet() {
  let clips = []; try { clips = await allClips(); } catch { /* Storage is unavailable; adding a video explains it. */ }
  addMoves(clips.flatMap(c => c.samples.map(s => s.pose))); fillPoses($('range-pose'), $('range-pose').value);
  const counts = {}; for (const c of clips) for (const s of c.samples) counts[s.pose] = (counts[s.pose] || 0) + 1;
  $('set').textContent = clips.length ? `${clips.length} training ${clips.length === 1 ? 'video' : 'videos'}. Samples: ${[...new Set([...allPoses(), ...Object.keys(counts)])].filter(p => counts[p]).map(p => `${poseName(p)} ${counts[p]}`).join(', ')}.` : 'No training videos yet. Analyze a video, correct its labels, then add it.';
  $('clear').hidden = !clips.length; $('download').hidden = !trainedInfo();
}
showSet();
$('clear').onclick = async () => { if (!busy && confirm('Delete all training samples from this browser? Your trained model is kept.')) { await clearClips(); await showSet(); } };
$('download').onclick = () => downloadTrained().catch(e => { $('result').textContent = e.message; });
const classifier = (inputs, units, classes, useBias) => tf.sequential({ layers: [tf.layers.dense({ inputShape: [inputs], units, activation: 'relu', kernelInitializer: 'varianceScaling' }), tf.layers.dropout({ rate: .5 }), tf.layers.dense({ units: classes, activation: 'softmax', useBias })] });
/** Copies what a model has learned into one with room for new poses. */
function withMoreClasses(old, extra) {
  const weights = old.getWeights(), [kernel, bias, out, outBias] = weights;
  if (weights.length < 3 || weights.length > 4 || kernel.rank !== 2 || bias.rank !== 1 || out.rank !== 2) throw new Error('New poses cannot be added to this model. Start from a new model instead.');
  const net = classifier(kernel.shape[0], kernel.shape[1], out.shape[1] + extra, !!outBias);
  const grown = tf.tidy(() => [out.concat(tf.randomNormal([out.shape[0], extra], 0, .05), 1), ...(outBias ? [outBias.concat(tf.zeros([extra]))] : [])]);
  net.setWeights([kernel, bias, ...grown]); grown.forEach(t => t.dispose());
  return net;
}
$('train').onclick = () => task($('result'), async () => {
  const fineTune = $('base').value === 'current';
  if (fineTune && ['angles', 'blank'].includes($('source').value)) throw new Error('Joint angles is not a trainable model. Select a model above, or start from a new one.');
  $('result').textContent = 'Preparing…';
  const clips = await allClips(), present = new Set(clips.flatMap(c => c.samples.map(s => s.pose)));
  if (!clips.length) throw new Error('Add a labeled video first.');
  const problem = poseProblem([...present]); if (problem) throw new Error(problem);
  let labels, net, gentle = fineTune;
  if (fineTune) {
    const { net: current } = await loadModel($('source').value, $('model').value); labels = [...current.getClassLabels()]; net = current.model;
    const absent = labels.filter(l => !present.has(poseForClass(l)));
    if (absent.length) throw new Error(`Fine-tuning would make the model forget: ${absent.join(', ')}. Add samples of these, or start from a new model.`);
    const known = labels.map(poseForClass), added = [...present].filter(p => !known.includes(p));
    if (added.length) { gentle = false; net = withMoreClasses(net, added.length); labels.push(...added.map(poseName)); }
  } else {
    labels = [...present].map(poseName); net = classifier(clips[0].samples[0].data.length, 100, labels.length, false);
  }
  const index = pose => labels.findIndex(l => poseForClass(l) === pose);
  const { train, test } = splitSamples(clips.map(c => c.samples.filter(s => index(s.pose) >= 0)));
  const tensors = set => {
    const size = set[0].data.length, flat = new Float32Array(set.length * size); set.forEach((s, i) => flat.set(s.data, i * size));
    return [tf.tensor2d(flat, [set.length, size]), tf.tidy(() => tf.oneHot(tf.tensor1d(set.map(s => index(s.pose)), 'int32'), labels.length).toFloat())];
  };
  const [x, y] = tensors(train), steps = Math.ceil(train.length / 16);
  const epochs = gentle ? 20 : Math.min(200, Math.max(50, Math.ceil(800 / steps))); // Small sets need more passes.
  // Rare poses count as much as common ones; Standing usually fills most of a video.
  const size = labels.map((_, i) => train.filter(s => index(s.pose) === i).length);
  const weights = tf.tensor1d(size.map(n => (n ? train.length / labels.length / n : 0)));
  const loss = (truth, guess) => tf.tidy(() => truth.mul(guess.clipByValue(1e-7, 1).log()).mul(weights).sum(-1).neg().mean());
  try {
    net.compile({ optimizer: tf.train.adam(gentle ? 2e-5 : 1e-4), loss });
    await net.fit(x, y, { epochs, batchSize: 16, shuffle: true, callbacks: { onEpochEnd: async e => { $('progress').value = (e + 1) / epochs; $('result').textContent = `Training ${Math.round((e + 1) / epochs * 100)}%`; if (cancelled) net.stopTraining = true; await tick(); } } });
    checkCancel();
    let score = '';
    if (test.length) {
      const [tx, ty] = tensors(test), guess = net.predict(tx), top = guess.argMax(-1), picks = await top.data();
      const right = test.filter((s, i) => index(s.pose) === picks[i]).length; for (const t of [tx, ty, guess, top]) t.dispose();
      score = ` It matched your labels on ${Math.round(right / test.length * 100)}% of ${test.length} held-back samples from these videos. Try it on someone new for a fairer test.`;
    }
    const few = labels.filter(l => clips.reduce((n, c) => n + c.samples.filter(s => s.pose === poseForClass(l)).length, 0) < 30);
    if (few.length) score += ` Add more video of ${few.join(', ')}: fewer than 30 samples is often unreliable.`;
    await saveTrained(net, labels); fillSources($('source'), $('model'), BLANK);
    $('result').textContent = `Trained and selected for the game on this device.${score}`; await showSet();
  } catch (e) { forgetModel(); throw e; } // A half-tuned model must not be reused.
  finally { for (const t of [x, y, weights]) t.dispose(); }
});
