import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {createEngine} from '../skywars/generated/engine.mjs';
const cache=new URL('../skywars/bedwars-source.html.gz',import.meta.url),meta=JSON.parse(readFileSync(new URL('../skywars/upstream.json',import.meta.url),'utf8'));
const upstream=existsSync(cache)?gunzipSync(readFileSync(cache)).toString():await fetch(meta.url).then(r=>{if(!r.ok)throw Error('Bedwars source unavailable');return r.text();}).then(s=>s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,m=>m.includes('__CF$cv$params')?'':m));
assert.equal(createHash('sha256').update(upstream).digest('hex'),meta.sha256,'the test uses the pinned Bedwars source');
const compiled=readFileSync(new URL('../skywars/generated/engine.mjs',import.meta.url),'utf8');
// This section is inherited as-is from the published game, not reimplemented by SkyWars.
const section=upstream.slice(upstream.indexOf('// One committed rescue method per fall.'),upstream.indexOf('\nfunction updateBots(',upstream.indexOf('// One committed rescue method per fall.')));
assert(section.length>4000);assert(compiled.includes(section),'the real Bedwars rescue code is unchanged in SkyWars');
function fixture({wool=8,pearls=0,personality='balanced'}={}){
 const e=createEngine();e.create([],'normal');e.test.setClock(100);
 for(const t of e.inspect().teams){t.coordination.nextCheck=1e8;t.coordination.social={groups:[],nextCheck:1e8};}
 for(const o of e.inspect().bots){o.respawn=Infinity;o.cd=o.hesitateIn=o.sillyIn=o.slipCooldown=1e8;o.brain.nextSense=o.brain.nextIdea=1e8;}
 // Keep a second distant survivor so solo victory does not stop this physics fixture.
 const b=e.inspect().bots.find(o=>o.brain.personality===personality),other=e.inspect().bots.find(o=>o!==b);other.respawn=0;
 for(const c of [...e.inspect().world.values()])if(c.x>=14&&c.x<=38&&c.z>=14&&c.z<=38)e.test.setBlock(c.x,c.y,c.z,null);
 for(let x=27;x<=33;x++)for(let z=20;z<=24;z++)e.test.setBlock(x,0,z,9,{team:b.team});
 Object.assign(b,{x:25.4,y:2.15,z:22.5,hp:14,respawn:0,age:100,wait:0,openingDone:true,think:1e8,bankCooldown:99,lastHurt:100,pace:1,buildCD:0,cd:0,task:{kind:'hold',goal:{x:29.5,z:22.5}}});b.bag[1]=wool?{id:'wool',n:wool}:null;b.bag[2]=pearls?{id:'pearl',n:pearls}:null;
 const j=e.test.botJumpState(b),m=e.test.botMotion(b);Object.assign(j,{airborne:true,vy:-3,vx:5.1,vz:0,targetVX:5.1,targetVZ:0,takeoffs:1,kind:'sprint'});m.vx=5.1;m.vz=0;m.styleAt=1e8;return{e,b,j};
}
for(const type of ['balanced','bold','sneaky','careful']){
 const {e,b}=fixture({personality:type});const plan=e.test.botBlockClutchPlan(b);assert(plan&&plan.reach<=4.5);assert.equal(e.test.botClutchPlacement(b,{x:23,y:0,z:22}),null,'no floating rescue blocks');
 for(let i=0;i<250&&b.hp>0&&!e.test.botClutchStats(b).history.length;i++)e.step(1/120);
 const stats=e.test.botClutchStats(b);assert.equal(stats.blockAttempts,1);assert.equal(stats.pearlAttempts,0);if(stats.blockSaves){assert(b.hp>0);assert.equal(e.test.botCount(b,'wool'),7);}else assert(b.hp<=0);
}
{
 const {e,b}=fixture({wool:0,pearls:1,personality:'careful'});for(let i=0;i<80&&!e.inspect().projectiles.some(p=>p.kind==='pearl');i++)e.step(1/120);
 assert(e.inspect().projectiles.some(p=>p.kind==='pearl'),'a real paid pearl projectile is launched');assert.equal(e.test.botCount(b,'pearl'),0);
 const restored=createEngine();restored.load(e.save());for(let i=0;i<65;i++){e.step(1/120);restored.step(1/120);}const copy=restored.inspect().bots.find(o=>o.team===b.team);assert.equal(copy.x,b.x);assert.equal(copy.y,b.y);assert.deepEqual(copy.brain.clutches,b.brain.clutches);
}
console.log('PASS shared Bedwars bots: unchanged published clutch code, all four personalities, real paid block/pearl saves, ordinary failures and authoritative checkpoint continuity.');
