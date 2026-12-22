import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker,{liveCatalog} from '../dist/server/index.js';
import {d1Adapter} from '../server/sqlite-adapter.mjs';
const W=globalThis.VibeWorld;
assert.equal(W.slots.length,24);assert.equal(new Set(W.slots.map(s=>s.number)).size,24);
assert(W.slots.every(s=>Math.abs(Math.hypot(s.x,s.z-48)-(s.ring==='inner'?8:17))<.7),'slots form a circle');
for(const s of W.slots){const dot=s.x*s.normalX+(s.z-48)*s.normalZ;assert(s.ring==='inner'?dot>0:dot<0,'inner portals face outward and outer portals face inward');}
const base=W.createWorld();
assert(W.ISLANDS.length>=16&&W.ISLANDS.filter(i=>i.outer).length>=8,'large island group and outer cloudlets');
for(const b of W.BRIDGES){const n=Math.max(Math.abs(b[2]-b[0]),Math.abs(b[3]-b[1]));for(let i=0;i<=n;i++){const x=Math.round(b[0]+(b[2]-b[0])*i/n),z=Math.round(b[1]+(b[3]-b[1])*i/n);assert(base.get(W.key(x,b[4],z))?.protected,'bridge deck is continuous and protected');}}
assert(base.has(W.key(0,0,148)),'southern outer cloudlet exists');assert(base.has(W.key(-98,0,48)),'western outer cloudlet exists');
for(const s of W.slots)assert(!base.has(W.key(s.x,1,s.z)),'portal openings remain walkable');assert(base.get('0,0,48')?.protected);assert(W.reserved(0,3,31));assert(!W.reserved(28,1,1));
const sqlite=new DatabaseSync(':memory:');sqlite.exec(readFileSync(new URL('../drizzle/0000_shared_hall.sql',import.meta.url),'utf8').replaceAll('--> statement-breakpoint',''));
const env={DB:d1Adapter(sqlite),LOCAL_ONLY:true};let now=100000;
async function call(path,body={},session=null,method='POST',origin='https://vibe.test'){
 const req=new Request('https://vibe.test/api/'+path,{method,headers:{'Content-Type':'application/json',Origin:origin,...(session?{Authorization:'Bearer '+session.token}:{})},...(method==='GET'?{}:{body:JSON.stringify(body)})});
 const response=await worker.fetch(req,env);return {status:response.status,...await response.json()};
}
// The clock is explicit for deterministic presence and movement checks.
async function timed(path,body={},session=null){const {api}=await import('../dist/server/index.js');try{const r=await api(new Request('https://vibe.test/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',...(session?{Authorization:'Bearer '+session.token}:{})},body:JSON.stringify(body)}),env,now);return {status:r.status,...await r.json()};}catch(e){return {status:e.status||500,error:e.message};}}
const publicPlayers=await Promise.all(Array.from({length:18},(_,i)=>timed('join',{public:true,name:'Public'+i})));assert(publicPlayers.every(p=>p.room==='PUBLIC'&&p.roomType==='public'&&p.status===200));
const privateFromPublic=await timed('join',{create:true,room:'PUBLIC',name:'Private host'});assert.notEqual(privateFromPublic.room,'PUBLIC','hosting stays private even from a public invite');
const alice=await timed('join',{create:true,name:'Alice'});assert.equal(alice.status,200);assert.match(alice.room,/^[A-Z2-9]{6}$/);
const bob=await timed('join',{room:alice.room,name:'Bob'});assert.equal(bob.room,alice.room);assert.equal(bob.players.length,2);assert.equal(bob.roomType,'private');assert(!bob.players.some(p=>p.name.startsWith('Public')));assert(!JSON.stringify(bob.players).includes(alice.session.token),'peer tokens stay private');
assert.equal((await timed('join',{room:'ZZZZZZ'})).status,404);
assert.equal((await call('sync',{})).status,401);
assert.equal((await call('sync',{},alice.session,'POST','https://other.test')).status,403);
const pose={x:1.5,y:1.005,z:13.5,yaw:0,pitch:-.9,selected:0};
// Ordinary movement uses one joined read and one transactional batch, rather
// than separate authentication, world, presence-write and presence-read trips.
const normalDB=env.DB;let directReads=0,batches=0,inBatch=false;
env.DB={...normalDB,prepare(sql){const q=normalDB.prepare(sql);return{bind(...args){q.bind(...args);return this;},first(){if(!inBatch)directReads++;return q.first();},all(){if(!inBatch)directReads++;return q.all();},run(){return q.run();}};},batch(statements){batches++;inBatch=true;try{return normalDB.batch(statements);}finally{inBatch=false;}}};
const moving=await timed('sync',{version:0,pose},alice.session);
assert.equal(moving.status,200);assert.equal(moving.you.x,pose.x);assert.equal(moving.you.z,pose.z);
assert.equal(directReads,1,'authentication and current world are read together');assert.equal(batches,1,'presence and committed response use one D1 batch');
env.DB=normalDB;
const ray=W.raycast((x,y,z)=>base.get(W.key(x,y,z))?.id,pose,pose.yaw,pose.pitch);
const target={x:ray.x+ray.normal[0],y:ray.y+ray.normal[1],z:ray.z+ray.normal[2]};const k=W.key(target.x,target.y,target.z);
now+=250;let placed=await timed('sync',{version:0,pose,actions:[{id:1,type:'place',...target,block:2}]},alice.session);assert.equal(placed.ack,1);assert.equal(placed.corrected,false,'accepted poses do not cause stale-response rubber-banding');assert.equal(placed.edits[k],2);
let seen=await timed('sync',{version:0},bob.session);assert.equal(seen.edits[k],2,'other player sees same block');assert(seen.players.some(p=>p.name==='Alice'&&p.x===pose.x));
const version=placed.version;let replay=await timed('sync',{version,pose,actions:[{id:1,type:'place',...target,block:2}]},alice.session);assert.equal(replay.version,version,'lost-response retry is idempotent');
now+=250;let mined=await timed('sync',{version,pose,actions:[{id:1,type:'mine',...target}]},bob.session);assert.equal(mined.ack,1);assert(!(k in mined.edits),'mining a new block restores base air');
// A delayed retry of Alice's old placement must not restore the block Bob removed.
replay=await timed('sync',{version:0,pose,actions:[{id:1,type:'place',...target,block:2}]},alice.session);assert(!(k in replay.edits));
now+=250;const invalid=await timed('sync',{version:0,pose,actions:[{id:2,type:'place',x:0,y:2,z:31,block:2},{id:3,type:'place',x:80,y:1,z:80,block:2}]},alice.session);assert.equal(invalid.messages.length,2);assert(!('0,2,31' in invalid.edits));assert(!('80,1,80' in invalid.edits));
// Keep player's reported movement bounded, and reject non-finite/malformed positions.
const cheating=await timed('sync',{pose:{...pose,x:90,z:90}},alice.session);assert.equal(cheating.you.x,pose.x);assert.equal(cheating.corrected,true);
const catalog=await call('catalog',{},null,'GET');assert.equal(catalog.slots[0].url,'https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site');
const travel=await timed('sync',{teleport:'hall'},alice.session);assert.equal(travel.you.z,W.destinations.hall.z);
// Persistence is in SQLite, not the worker's memory; a fresh session sees prior changes.
now+=500;await timed('sync',{teleport:'spawn'},alice.session);await timed('sync',{pose,actions:[{id:4,type:'place',...target,block:16}]},alice.session);
const charlie=await timed('join',{room:alice.room,name:'Charlie'});assert.equal(charlie.edits[k],16);
const other=await timed('join',{create:true,name:'Other'});assert(!(k in other.edits),'different codes have isolated worlds');
// Presence expires without deleting builds or the room.
now+=31000;const alone=await timed('sync',{},charlie.session);assert.equal(alone.players.length,1);assert.equal((await timed('join',{room:alice.room,name:'Returner'})).edits[k],16);
// Capacity uses a single conditional SQL insert, even across concurrent joins.
const crowded=await timed('join',{create:true,name:'Host'});const joins=await Promise.all(Array.from({length:18},(_,i)=>timed('join',{room:crowded.room,name:'Guest'+i})));assert.equal(joins.filter(j=>j.status===200).length,15);assert.equal(joins.filter(j=>j.status===409).length,3);
await timed('leave',{},crowded.session);assert.equal((await timed('join',{room:crowded.room,name:'Replacement'})).status,200);
// New outer islands share the same network bounds and authoritative building rules.
await timed('sync',{teleport:'cloudletS'},other.session);
const farPose={x:.5,y:1.005,z:148.5,yaw:0,pitch:-.9,selected:0},farHit=W.raycast((x,y,z)=>base.get(W.key(x,y,z))?.id,farPose,0,-.9);
const farCell={x:farHit.x+farHit.normal[0],y:farHit.y+farHit.normal[1],z:farHit.z+farHit.normal[2]};
const farBuilt=await timed('sync',{pose:farPose,actions:[{id:1,type:'place',...farCell,block:2}]},other.session);assert.equal(farBuilt.edits[W.key(farCell.x,farCell.y,farCell.z)],2,'building works beyond the old map boundary');
// Registry updates come from the GitHub main branch, and invalid definitions are ignored.
const originalFetch=globalThis.fetch,originalNow=Date.now;let stamp=1000,fetches=0;Date.now=()=>stamp;
try{globalThis.fetch=async url=>{assert(String(url).includes('troniak/VibeGame/main/game-catalog.json'));fetches++;return new Response(JSON.stringify({schema:1,slots:[{number:1,id:'bedwars',name:'Updated Bedwars',status:'ready',url:'https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site'},{number:2,name:'Future Adventure',status:'ready',url:'javascript:bad'},{number:25,name:'Outside hall'}]}));};let updated=await liveCatalog({});assert.equal(updated.slots[0].name,'Updated Bedwars');assert.equal(updated.slots[1].status,'future');assert.equal(updated.slots.length,2);await liveCatalog({});assert.equal(fetches,1);stamp+=61000;await liveCatalog({});assert.equal(fetches,2,'registry refreshes without redeployment');}finally{globalThis.fetch=originalFetch;Date.now=originalNow;}
sqlite.close();console.log('PASS shared server: circular slots, two-player state, shared edits, duplicate retries, concurrent capacity, protection/reach, pose bounds, room isolation, durable builds, presence/leave, stable Bedwars URL and live GitHub catalog.');
