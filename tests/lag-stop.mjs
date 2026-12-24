import assert from 'node:assert/strict';
import {pathToFileURL,fileURLToPath} from 'node:url';
import path from 'node:path';
const dir=fileURLToPath(new URL('../skywars/',import.meta.url));
const {createEngine}=await import(pathToFileURL(path.resolve(dir,'generated/engine.mjs')));
function setup(){
 const e=createEngine();e.create([{id:'brake',name:'Brake',team:0}],'normal');
 const h=e.inspect().bots.find(b=>b.humanId==='brake');
 for(let x=50;x<56;x++){e.test.setBlock(x,0,10,8);for(let y=1;y<6;y++)e.test.setBlock(x,y,10,null);}
 Object.assign(h,{x:54,y:1.001,z:10.5,vx:0,vy:0,vz:0,invulnerable:999});h.physics.onGround=true;
 e.input('brake',{inputSeq:1,keys:{KeyD:true},yaw:0});for(let i=0;i<70;i++)e.step(1/120);
 return {e,h,stop:{id:1,x:55.95,y:1.001,z:10.5}};
}
{
 const {e,h,stop}=setup();assert(h.x>56.27,'old held input has reached the unsupported end of the bridge');
 e.input('brake',{inputSeq:2,keys:{},stop});assert(h.stopAccepted,'late release finds the authoritative recent footing');assert.equal(h.x,stop.x);assert(h.physics.onGround);assert.equal(h.vy,0);
 for(let i=0;i<120;i++)e.step(1/120);assert.equal(h.x,stop.x);assert(Math.abs(h.y-1)<.01,'stays on the bridge after the delayed release');
 const restored=createEngine();restored.load(e.save());const r=restored.inspect().bots.find(b=>b.humanId==='brake');restored.input('brake',{inputSeq:1,keys:{KeyD:true},stop:{...stop,id:2}});assert.equal(r.inputSerial,2);assert.equal(r.stopAck,1,'stale controls cannot apply a second brake after a cold checkpoint');
 restored.input('brake',{inputSeq:3,keys:{},stop:{...stop,x:54}});assert.equal(r.x,stop.x,'duplicate stop IDs cannot rewind again');assert(r.motionTrail.length<=64,'checkpoint history stays bounded');
 assert.equal(restored.snapshot('brake').you.inputSeq,3);assert.equal(restored.snapshot('brake').you.stopAck,1);
}
for(const reason of ['hit','teleport','jump','wall','fabricated','still-walking','dead']){
 const {e,h,stop}=setup();
 if(reason==='hit'){h.lastHurt=e.elapsed;h.vx=3.5;}
 if(reason==='teleport')h.teleportSerial=1;
 if(reason==='jump'){h.vy=4;h.physics.onGround=false;}
 if(reason==='wall')e.test.setBlock(55,1,10,8);
 if(reason==='fabricated')stop.x=50.1;
 if(reason==='dead')h.hp=0;
 e.input('brake',{inputSeq:2,keys:reason==='still-walking'?{KeyD:true}:{},stop});assert.equal(h.stopAccepted,false,reason+' must not be cancelled by braking');
}
console.log('PASS lag stop: delayed bridge release, stable footing, checkpoint/order safety, bounded history, and hit/teleport/jump/build/death validation.');
