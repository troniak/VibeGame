import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createEngine} from '../skywars/generated/engine.mjs';
import sky from '../skywars/generated/worker.mjs';
import hall from '../dist/server/index.js';
import {d1Adapter} from '../server/sqlite-adapter.mjs';

const engine=createEngine();engine.create([{id:'alice',name:'Alice',team:0},{id:'bob',name:'Bob',team:0}],'normal');
let s=engine.snapshot('alice');assert.equal(s.actors.length,16);assert.equal(s.players,2);assert(s.teams.every(t=>!t.bedAlive));assert.equal(s.sky.chests.length,24);
assert(engine.inspect().bots.filter(b=>!b.humanId).every(b=>b.wait===0&&b.brain.personality),'the original Bedwars personalities and bot spots are retained');
assert(![...engine.inspect().world.values()].some(b=>b.bed!==undefined),'SkyWars has no beds');
const alice=engine.inspect().bots.find(b=>b.humanId==='alice'),chest=engine.inspect().world.get('0,1,39');assert.equal(chest.skyChest,1);
Object.assign(alice,{x:.5,y:1.01,z:41.5});engine.input('alice',{yaw:0,pitch:-.55,selected:0},[{id:1,type:'use'}]);
s=engine.snapshot('alice');assert(s.you.bag[0].id!=='woodSword','E loots and equips a real chest weapon');assert(s.you.armor>0,'chest armor applies to the player');
const count=s.you.bag.filter(Boolean).reduce((n,item)=>n+item.n,0);engine.input('alice',{yaw:0,pitch:-.55},[{id:1,type:'use'}]);assert.equal(engine.snapshot('alice').you.bag.filter(Boolean).reduce((n,item)=>n+item.n,0),count,'replayed actions do not duplicate chest loot');
const bob=engine.inspect().bots.find(b=>b.humanId==='bob');Object.assign(bob,{x:.5,y:1.01,z:41.5});engine.input('bob',{yaw:0,pitch:-.55},[{id:1,type:'use'}]);assert.equal(engine.snapshot('bob').you.armor,0,'a second player cannot take armor already removed from a shared chest');
const saved=engine.save(),restored=createEngine();restored.load(saved);assert.deepEqual(restored.snapshot('alice').sky,s.sky,'loot/refills survive a cold Worker');
assert.deepEqual(restored.snapshot('alice').you.bag,s.you.bag);
alice.invulnerable=0;engine.test.hurtBot(alice,100,null);for(let i=0;i<160;i++)engine.step(1/30);assert(engine.snapshot('alice').you.eliminated);assert.equal(engine.snapshot('alice').you.hp,0,'one life, no respawn');
const alive=engine.inspect().bots.find(b=>!b.humanId&&b.hp>0);assert(alive);const task=engine.test.selectBotTask(alive,true);assert(task.goal,'Bedwars bot objective adapter selects actual SkyWars loot or enemies');
const refill=createEngine();refill.create([{id:'refill',name:'Refill',team:0}],'normal');refill.test.setClock(89.99);refill.step(1/30);assert.equal(refill.snapshot('refill').sky.refills,1);assert.equal(refill.snapshot('refill').sky.nextRefill,180);
refill.test.setClock(240);assert(refill.test.skyRadius()<65,'the sky ring contracts to end camping');
const victory=createEngine();victory.create([{id:'winner',name:'Winner',team:0}],'normal');for(const b of victory.inspect().bots)if(b.team!==0){b.hp=0;b.respawn=Infinity;}victory.step(1/30);assert.equal(victory.winner,0);
console.log('PASS SkyWars engine: shared Bedwars bots, 16 spots, 24 shared chests, real E loot/armor, replay protection, checkpoints, one life, refill/ring and victory.');
const natural=createEngine();natural.create([{id:'observer',name:'Observer',team:0}],'normal');for(let i=0;i<9000&&natural.winner===null;i++)natural.step(1/30);
assert.notEqual(natural.winner,null,'the actual Bedwars bots loot, bridge and fight to a natural SkyWars result');
assert([...natural.inspect().worldEdits.values()].filter(c=>c.id>=8&&c.id<=11).length>20,'bots build real shared bridges');

const sqlite=new DatabaseSync(':memory:');for(const file of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())sqlite.exec(readFileSync(new URL('../drizzle/'+file,import.meta.url),'utf8').replaceAll('--> statement-breakpoint',''));
const env={DB:d1Adapter(sqlite),LOCAL_ONLY:true};let now=100000;
async function call(path,body={},session){const r=await sky.api(new Request('https://vibe.test/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',...(session?{Authorization:'Bearer '+session.token}:{})},body:JSON.stringify(body)}),env,now);return r.json();}
const a=await call('join',{name:'Friend A',room:'SKY234'}),b=await call('join',{name:'Friend B',room:'SKY234'});await call('team',{team:0},b.session);
for(let i=0;i<3;i++){now+=10000;await call('lobby',{},a.session);await call('lobby',{},b.session);}
const match=await call('lobby',{},a.session),peer=await call('lobby',{},b.session);assert.equal(match.match.id,peer.match.id);assert.equal(match.snapshot.players,2);assert.equal(match.snapshot.actors.filter(p=>!p.humanId).length,14);assert.equal(match.match.team,peer.match.team);
const another=await call('join',{name:'Other',room:'ZZZ234'});assert.equal((await call('lobby',{},another.session)).match,undefined);
const full=[];for(let i=0;i<18;i++)full.push(await call('join',{name:'Batch'+i}));const first=await call('lobby',{},full[0].session);assert.equal(first.snapshot.players,16);assert.equal(first.snapshot.actors.filter(p=>!p.humanId).length,0);assert.equal((await call('lobby',{},full[16].session)).players.length,2,'overflow stays in the next queue');
await assert.rejects(()=>call('play',{match:match.match.id},full[0].session),/not in that match/);
await assert.rejects(()=>call('return',{},a.session),/team match is still active/);
const row=sqlite.prepare('SELECT data FROM sky_rooms WHERE id=?').get(match.match.id),data=JSON.parse(row.data),ended=createEngine();ended.load(data.engine);for(const bot of ended.inspect().bots)if(bot.team!==0){bot.hp=0;bot.respawn=Infinity;}ended.step(1/30);data.engine=ended.save();sqlite.prepare('UPDATE sky_rooms SET data=?,version=version+1 WHERE id=?').run(JSON.stringify(data),match.match.id);assert.equal((await call('return',{},a.session)).left,true,'finished match can return to its hall');
const page=await hall.fetch(new Request('https://vibe.test/skywars/'),env);assert.equal(page.status,200);const html=await page.text();assert(html.includes('SKYWARS'));assert(html.includes('/skywars/api/'));assert(html.includes('skywarsInfo'));
const health=await hall.fetch(new Request('https://vibe.test/skywars/health'),env);assert.equal((await health.json()).game,'SkyWars');
const room=await hall.fetch(new Request('https://vibe.test/api/join',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({create:true,name:'Hall user'})}),env);assert.equal(room.status,200,'existing hall still works and uses separate tables');
sqlite.close();console.log('PASS SkyWars online: private/public isolation, same-team friends, timed bot fill, immediate 16-player batches, overflow, authorization, safe match return and unchanged hall storage.');
