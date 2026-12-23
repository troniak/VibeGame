// Run after building the Bedwars checkout: BEDWARS_SOURCE=/path/to/checkout node tests/bedwars-profiles.mjs
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import http from 'node:http';
import {VIBE_PROFILES} from '../profiles/server.js';
import {d1Adapter} from '../server/sqlite-adapter.mjs';
const root=process.env.BEDWARS_SOURCE;if(!root)throw Error('Set BEDWARS_SOURCE to a built Bedwars source checkout.');
const {api}=await import(pathToFileURL(path.join(root,'dist/server/index.js'))),{createEngine}=await import(pathToFileURL(path.join(root,'generated/engine.js')));
const hubDB=new DatabaseSync(':memory:'),gameDB=new DatabaseSync(':memory:');
for(const file of readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort())hubDB.exec(readFileSync(new URL('../drizzle/'+file,import.meta.url),'utf8').replaceAll('--> statement-breakpoint',''));
for(const file of readdirSync(path.join(root,'drizzle')).filter(f=>f.endsWith('.sql')).sort())gameDB.exec(readFileSync(path.join(root,'drizzle',file),'utf8').replaceAll('--> statement-breakpoint',''));
const secret='test-bedwars-profile-only',hubEnv={DB:d1Adapter(hubDB),PROFILE_REPORT_BEDWARS:secret};let now=Date.now(),claims=0;
const server=http.createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;const url=new URL(req.url,'http://127.0.0.1');if(url.pathname.endsWith('/claim'))claims++;const result=await VIBE_PROFILES.api(new Request(url,{method:'POST',headers:req.headers,body}),hubEnv,now);res.writeHead(result.status,Object.fromEntries(result.headers));res.end(await result.text());});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const env={DB:d1Adapter(gameDB),PROFILE_HUB:'http://127.0.0.1:'+server.address().port,PROFILE_REPORT_BEDWARS:secret};
const hubCall=async(path,body={},token='')=>(await VIBE_PROFILES.api(new Request('https://hub.test/api/profile/'+path,{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify(body)}),hubEnv,now)).json();
const call=async(path,body={},session)=>(await api(new Request('https://game.test/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',...(session?{Authorization:'Bearer '+session.token}:{})},body:JSON.stringify(body)}),env,now)).json();
try{
 const a=await hubCall('create',{username:'Bed Alice'}),b=await hubCall('create',{username:'Bed Bob'});
 const alice=await call('join',{room:'PRF234',name:'Alice',profileToken:a.token}),bob=await call('join',{room:'PRF234',name:'Bob'});
 assert.equal(alice.session.name,'Bed Alice');
 await call('profile',{profileToken:b.token},bob.session);
 await call('team',{team:0},alice.session);await call('team',{team:1},bob.session);
 now+=15000;await call('lobby',{},alice.session);await call('lobby',{},bob.session);now+=15001;
 const start=await call('lobby',{},alice.session);await call('lobby',{},bob.session);
 const row=gameDB.prepare('SELECT data FROM game_rooms WHERE id=?').get(start.match.id),data=JSON.parse(row.data),engine=createEngine();engine.load(data.engine);
 const winner=engine.inspect().bots.find(p=>p.humanId===alice.session.id);winner.kills=4;
 for(const t of engine.inspect().teams)t.bedAlive=false;
 for(const actor of engine.inspect().bots)if(actor.team!==0){actor.hp=0;actor.eliminated=true;actor.respawn=Infinity;}
 engine.step(1/30);assert.equal(engine.winner,0);data.engine=engine.save();gameDB.prepare('UPDATE game_rooms SET data=?,version=version+1 WHERE id=?').run(JSON.stringify(data),start.match.id);
 const result=await call('play',{match:start.match.id},alice.session);assert.equal(result.profileReceipts.length,2);
 assert.equal((await hubCall('get',{},a.token)).profile.wins,1);assert.equal((await hubCall('get',{},a.token)).profile.kills,4);assert.equal((await hubCall('get',{},b.token)).profile.losses,1);
 const published=claims;await call('play',{match:start.match.id},alice.session);assert.equal(claims,published,'successful reports do not repeat network work on game updates');
 await call('return',{},alice.session);assert.equal((await hubCall('get',{},a.token)).profile.played,1);assert.equal((await hubCall('get',{},a.token)).profile.kills,4);
 console.log('PASS Bedwars profiles: join and later linking, authoritative win/loss/kills, signed cross-service reporting, exactly-once totals, bounded publication and finished return.');
}finally{server.closeAllConnections();await new Promise(r=>server.close(r));hubDB.close();gameDB.close();}
