import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
const source=process.env.BEDWARS_SOURCE;const {createEngine}=source?await import(pathToFileURL(path.join(source,'generated/engine.js'))):await import('../skywars/generated/engine.mjs');
const e=createEngine();e.create([{id:'ordered',name:'Ordered',team:0}],'normal');for(let n=0;n<10;n++)e.step(1/120);const b=e.inspect().bots.find(b=>b.humanId==='ordered'),start={x:b.x,z:b.z};
e.input('ordered',{inputSeq:2,keys:{KeyD:true}});e.input('ordered',{inputSeq:1,keys:{KeyW:true}});for(let n=0;n<20;n++)e.step(1/120);assert(b.x>start.x+.5);assert(Math.abs(b.z-start.z)<.001);assert(b.input.keys.KeyD&&!b.input.keys.KeyW,'an older in-flight packet cannot restore stale walking keys');
const restored=createEngine();restored.load(e.save());restored.input('ordered',{inputSeq:1,keys:{}});const copy=restored.inspect().bots.find(b=>b.humanId==='ordered');assert(copy.input.keys.KeyD,'input ordering survives a cold worker checkpoint');restored.input('ordered',{inputSeq:3,keys:{}});assert.deepEqual(copy.input.keys,{});console.log('PASS '+(source?'Bedwars':'SkyWars')+' ordered inputs: immediate transitions, stale packet rejection and checkpoint continuity.');
