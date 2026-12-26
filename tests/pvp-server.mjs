import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {d1Adapter} from '../server/sqlite-adapter.mjs';
import {createEngine} from '../pvp/generated/engine.mjs';
import pvp from '../pvp/generated/worker.mjs';
import hall from '../dist/server/index.js';
for(const mode of ['singles','duos']){
 const e=createEngine();e.create([{id:'alice',name:'Alice',team:0},{id:'bob',name:'Bob',team:mode==='duos'?0:1}],mode);let s=e.snapshot('alice');
 assert.equal(s.actors.length,20);assert.equal(s.teams.length,mode==='duos'?10:20);assert.equal(s.players,2);assert.equal(s.you.armor,1);assert.equal(s.you.bag[0].id,'ironSword');assert.equal(s.you.bag[1].id,'bow');assert.equal(s.you.bag[10].n,32);assert.equal(s.pvp.mode,mode);assert(s.teams.every(t=>!t.bedAlive));
 const teams=new Map();for(const b of e.inspect().bots){teams.set(b.team,(teams.get(b.team)||0)+1);assert.equal(e.test.collides(b.x,b.y,b.z),false);}
 assert([...teams.values()].every(n=>n===(mode==='duos'?2:1)));assert.equal(new Set(e.inspect().bots.map(b=>b.team+':'+b.member)).size,20);
 const a=e.inspect().bots.find(b=>b.humanId==='alice'),b=e.inspect().bots.find(b=>b.humanId==='bob');a.invulnerable=b.invulnerable=0;e.test.hurtBot(b,4,a);assert.equal(b.hp,mode==='duos'?20:20-4*.86,'friendly fire is off only for teammates');
 const at=e.inspect().world.get('0,0,0');assert(at);assert.equal(e.test.setBlock(0,0,0,null),false,'arena cannot be mined');assert(e.inspect().world.has('0,0,0'));
 const r=createEngine();r.load(e.save());assert.equal(r.snapshot('alice').pvp.mode,mode);assert.equal(r.snapshot('alice').teams.length,s.teams.length);assert.deepEqual(r.snapshot('alice').you.bag,s.you.bag);
 e.test.hurtBot(a,1000,null);for(let i=0;i<100;i++)e.step(1/30);assert.equal(e.snapshot('alice').you.hp,0);assert(e.snapshot('alice').you.eliminated,'one life: no respawn');
 if(mode==='duos')assert.equal(e.winner,null,'one teammate dying does not eliminate a duo');
 const end=createEngine();end.create([{id:'win',name:'Winner',team:0}],mode);for(const bot of end.inspect().bots)if(bot.team!==0){bot.hp=0;bot.respawn=Infinity;}end.step(1/30);assert.equal(end.winner,0,'last surviving player/duo wins');
}
const natural=createEngine();natural.create([{id:'observer',name:'Observer',team:0}],'singles');natural.disconnect('observer');for(let i=0;i<12000&&natural.winner===null;i++)natural.step(1/30);assert.notEqual(natural.winner,null,'actual inherited bots fight to an arena winner');
console.log('PASS PvP engine: 20 loadouts, solo/duo teams, real combat, friendly-fire rules, protected arena, one life, cold checkpoints and natural bot winner.');
const sqlite=new DatabaseSync(':memory:');for(const f of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())sqlite.exec(readFileSync(new URL('../drizzle/'+f,import.meta.url),'utf8').replaceAll('--> statement-breakpoint',''));
const env={DB:d1Adapter(sqlite),LOCAL_ONLY:true};let now=100000;
async function call(route,body={},session){return(await pvp.api(new Request('https://arena.test/api/'+route,{method:'POST',headers:{'Content-Type':'application/json',...(session?{Authorization:'Bearer '+session.token}:{})},body:JSON.stringify(body)}),env,now)).json();}
const profile=await(await hall.fetch(new Request('https://arena.test/api/profile/create',{method:'POST',body:JSON.stringify({username:'PvP Maggie'})}),env)).json();
const a=await call('join',{mode:'duos',room:'PVP234',profileToken:profile.token}),b=await call('join',{mode:'duos',room:'PVP234',name:'Friend'});assert.equal(a.session.name,'PvP Maggie');assert.equal(a.session.mode,'duos');assert.equal(a.players[0].team,b.players[1].team);
await call('team',{team:4},a.session);await call('team',{team:4},b.session);
const c=await call('join',{mode:'duos',room:'PVP234',name:'Third'});await assert.rejects(()=>call('team',{team:4},c.session),/two players/);
const isolated=await call('join',{mode:'singles',room:'PVP234',name:'Singles'});assert.equal(isolated.players.length,1,'modes have separate queues');
for(let i=0;i<3;i++){now+=10000;await call('lobby',{},a.session);await call('lobby',{},b.session);await call('lobby',{},c.session);await call('lobby',{},isolated.session);}
const joined=await call('lobby',{},a.session),peer=await call('lobby',{},b.session),otherMode=await call('lobby',{},isolated.session);assert.equal(joined.snapshot.actors.length,20);assert.equal(joined.snapshot.players,3);assert.equal(joined.snapshot.actors.filter(p=>!p.humanId).length,17);assert.equal(joined.match.id,peer.match.id);assert.equal(joined.match.team,4);assert.equal(peer.match.team,4);assert.notEqual(joined.match.id,otherMode.match.id);
await assert.rejects(()=>call('return',{},a.session),/duo match is still active/);assert.equal((await call('return',{},isolated.session)).left,true,'Singles may leave without disturbing the match');
const batch=[];for(let i=0;i<42;i++)batch.push(await call('join',{mode:'singles',name:'Batch'+i}));const one=await call('lobby',{},batch[0].session),two=await call('lobby',{},batch[20].session);assert.equal(one.snapshot.players,20);assert.equal(two.snapshot.players,20);assert.notEqual(one.match.id,two.match.id);assert.equal((await call('lobby',{},batch[40].session)).players.length,2,'overflow stays in a separate queue');
await assert.rejects(()=>call('play',{match:joined.match.id},batch[0].session),/not in that match/);await assert.rejects(()=>call('team',{team:0},batch[40].session),/Singles is free-for-all/);
const privateRoom=await call('join',{name:'Private',room:'ZZZ234'});assert.equal(privateRoom.players.length,1,'private room is separate from public queue');
// Finish a persisted duo match, then confirm authoritative profile results and early return.
const row=sqlite.prepare('SELECT data FROM pvp_rooms WHERE id=?').get(joined.match.id),data=JSON.parse(row.data),winner=createEngine();winner.load(data.engine);for(const bot of winner.inspect().bots)if(bot.team!==4){bot.hp=0;bot.respawn=Infinity;}winner.step(1/30);data.engine=winner.save();sqlite.prepare('UPDATE pvp_rooms SET data=?,version=version+1 WHERE id=?').run(JSON.stringify(data),joined.match.id);assert.equal((await call('return',{},a.session)).left,true);assert.equal(sqlite.prepare('SELECT outcome FROM vibe_profile_results WHERE profile_id=? AND game=?').get(profile.profile.id,'pvp').outcome,'win');
const stats=await(await hall.fetch(new Request('https://arena.test/api/profile/get',{method:'POST',headers:{Authorization:'Bearer '+profile.token},body:'{}'}),env)).json();assert.equal(stats.profile.games.pvp.wins,1);
for(const [url,status]of [['/pvp/',200],['/pvp/health',200],['/skywars/',200]])assert.equal((await hall.fetch(new Request('https://arena.test'+url),env)).status,status);
sqlite.close();console.log('PASS PvP queues: mode/private isolation, 30-second bot fill, 20-player FIFO batches, overflow, duo selection, authorization, safe returns and shared profile wins.');
