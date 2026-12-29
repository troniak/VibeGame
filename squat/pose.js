// Shared by the game and the video studio: loads pose models and keeps trained data in this browser.
import { MODEL_URL } from './config.js';
import { cleanExperts } from './match.js';
import { labelFromAngles, labelFromPredictions, measure, modelBase, poseForClass, poseProblem } from './engine.js';

export const SIZE = 257;
const TRAINED = 'indexeddb://squat-smash-model';
export const store = {
  get(k) { try { return localStorage.getItem('squat-smash-' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('squat-smash-' + k, v); } catch { /* Private browsing. */ } },
};
export const trainedInfo = () => { try { return JSON.parse(store.get('trained')); } catch { return null; } };

// ----- Expert examples: [{kind, source, frames}] -----
export const savedExperts = () => { try { return cleanExperts(JSON.parse(store.get('experts'))); } catch { return []; } };
export function saveExperts(list) { localStorage.setItem('squat-smash-experts', JSON.stringify(list)); }
let shared = null;
/** This player's own examples, or the ones published with the game's built-in model. */
export async function loadExperts() {
  const own = savedExperts(); if (own.length || !MODEL_URL.startsWith('./')) return own;
  shared ||= fetch(MODEL_URL.replace(/\/?$/, '/experts.json')).then(r => (r.ok ? r.json() : [])).then(cleanExperts).catch(() => []);
  return shared;
}

// ----- Training samples -----
let dbPromise = null;
function db() {
  return dbPromise ||= new Promise((resolve, reject) => {
    const r = indexedDB.open('squat-smash-samples', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('clips', { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { dbPromise = null; reject(r.error); };
  });
}
async function clips(mode, action) {
  const tx = (await db()).transaction('clips', mode), r = action(tx.objectStore('clips'));
  return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(r.result); tx.onerror = tx.onabort = () => reject(tx.error); });
}
/** A clip is {name, samples: [{pose, data: Float32Array}]}. */
export const addClip = clip => clips('readwrite', s => s.add(clip));
export const allClips = () => clips('readonly', s => s.getAll());
export const clearClips = () => clips('readwrite', s => s.clear());

// ----- Models -----
export function fillSources(select, input, extra = []) {
  const linked = new URLSearchParams(location.search).get('model');
  const options = [['angles', 'Joint angles (no model needed)'], ...(MODEL_URL ? [['builtin', 'Squat Smash model']] : []), ['link', 'Teachable Machine link'], ...(trainedInfo() ? [['trained', 'My trained model']] : []), ...extra];
  select.replaceChildren(...options.map(([v, t]) => new Option(t, v)));
  const saved = linked ? 'link' : store.get('source');
  select.value = options.some(o => o[0] === saved) ? saved : MODEL_URL ? 'builtin' : 'angles';
  input.value = linked || store.get('model') || '';
  const sync = () => { input.parentElement.hidden = select.value !== 'link'; };
  select.onchange = sync; sync();
}

let posenet = null, loaded = null, loadedKey = null;
export function forgetModel() { loaded = loadedKey = null; }
/** Returns {net, classify}. Without a model, net still finds body keypoints. */
export async function loadModel(source, link = '') {
  if (!window.tf || !window.tmPose) throw new Error('Pose tracking could not load. Check your connection, then reload the page.');
  let base = '';
  if (source === 'link') {
    base = modelBase(link);
    if (!base) throw new Error('Use a link like https://teachablemachine.withgoogle.com/models/AbCdEf123/');
  } else if (source === 'builtin') base = MODEL_URL.replace(/\/?$/, '/');
  const key = source + base, classify = !['angles', 'blank'].includes(source);
  if (key !== loadedKey) {
    let net;
    try {
      if (base) net = await tmPose.load(base + 'model.json', base + 'metadata.json');
      else {
        posenet ||= await tmPose.createTeachable({ tfjsVersion: tf.version.tfjs });
        net = source === 'trained' ? new tmPose.CustomPoseNet(await tf.loadLayersModel(TRAINED), posenet.posenetModel, metadata(trainedInfo().labels)) : posenet;
      }
    } catch (e) {
      console.error(e);
      throw new Error(base ? 'That model could not load. Check that it is a published pose model.'
        : source === 'trained' ? 'Your trained model could not load. Train it again in the video studio.'
        : 'Pose tracking could not load. Check your connection and try again.');
    }
    if (classify) {
      const problem = poseProblem(net.getClassLabels().map(poseForClass));
      if (problem) throw new Error(`This model cannot be used yet. ${problem}`);
    }
    loaded = { net, classify, blank: source === 'blank', poses: classify ? net.getClassLabels().map(poseForClass) : ['stand', 'good'] }; loadedKey = key;
  }
  if (source !== 'blank') store.set('source', source);
  if (source === 'link') store.set('model', link.trim());
  return loaded;
}
const metadata = labels => ({ tfjsVersion: tf.version.tfjs, tmVersion: '2.4.5', packageVersion: tmPose.version, packageName: '@teachablemachine/pose', timeStamp: new Date().toISOString(), userMetadata: {}, modelName: 'squat-smash', labels, modelSettings: {} });

/** Saves a trained model so the game can use it on this device. */
export async function saveTrained(model, labels) {
  await model.save(TRAINED);
  store.set('trained', JSON.stringify({ labels, savedAt: Date.now() })); store.set('source', 'trained'); forgetModel();
}
function downloadJson(name, value) {
  const a = document.createElement('a'); a.download = name;
  a.href = URL.createObjectURL(new Blob([JSON.stringify(value)], { type: 'application/json' }));
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export const downloadExperts = () => downloadJson('experts.json', savedExperts());
export async function downloadTrained() {
  const model = await tf.loadLayersModel(TRAINED);
  await model.save('downloads://model');
  downloadJson('metadata.json', metadata(trainedInfo().labels));
}

/** Finds the body in one SIZE×SIZE canvas and names its pose. */
export async function detect({ net, classify, blank }, canvas) {
  const { pose, posenetOutput } = await net.estimatePose(canvas), keypoints = pose?.keypoints || [], m = measure(keypoints); // No pose when nobody is in view.
  return { keypoints, output: posenetOutput, m, label: blank ? null : classify ? labelFromPredictions(await net.predict(posenetOutput)) : labelFromAngles(m) };
}
