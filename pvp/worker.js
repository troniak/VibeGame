const matchCaches=new WeakMap(),locks=new Map();
function matchCache(db){let cache=matchCaches.get(db);if(!cache){cache=new Map();matchCaches.set(db,cache);}return cache;}
// Sessions are immutable. Keep bounded, short-lived authentication lookups per database binding.
const sessionCaches=new WeakMap();
function sessionCache(db){let cache=sessionCaches.get(db);if(!cache){cache=new Map();sessionCaches.set(db,cache);}return cache;}
function rememberSession(db,hash,session,now){const cache=sessionCache(db);cache.set(hash,{session,until:now+30000});if(cache.size>1024)cache.delete(cache.keys().next().value);}
const MAX_WAITING=100,LAUNCH_DELAY=30000,LOBBY_TIMEOUT=20000,MATCH_TIMEOUT=25000;
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const uid=()=>crypto.randomUUID();
async function tokenHash(token){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))].map(n=>n.toString(16).padStart(2,'0')).join('');}
function friendlyName(raw){return String(raw||'Player').normalize('NFKC').replace(/[^a-zA-Z0-9 _-]/g,'').trim().slice(0,20)||'Player';}
function safeName(raw){let name=friendlyName(raw);return /fuck|shit|bitch|asshole|bastard|dick|cunt|nigg|fagg|retard/i.test(name)?'Player':name;}
const reportedProfiles=new WeakMap();
async function saveProfileResults(db,data,engine,matchId,now){
 let reported=reportedProfiles.get(db);if(!reported){reported=new Map();reportedProfiles.set(db,reported);}
 for(const p of data.roster){if(!p.profileId)continue;const departed=data.profileDeparted?.[p.id];if(engine.winner===null&&!departed)continue;
  const key=matchId+':'+p.profileId;if(reported.has(key))continue;
  const actor=engine.inspect().bots.find(b=>b.humanId===p.id);
  await VIBE_PROFILES.record(db,{profileId:p.profileId,game:'pvp',matchId,outcome:departed?'loss':engine.winner===-1?'draw':engine.winner===p.team?'win':'loss',kills:departed?.kills??actor?.kills??data.profileFinalKills?.[p.id]??0,ended:departed?.ended??data.winnerSince??now});
  reported.set(key,true);if(reported.size>2048)reported.delete(reported.keys().next().value);
 }
}
function fail(message,status=400){let e=Error(message);e.status=status;throw e;}
async function locked(id,fn){let previous=locks.get(id)||Promise.resolve(),done;let gate=new Promise(r=>done=r);locks.set(id,gate);await previous;try{return await fn();}finally{done();if(locks.get(id)===gate)locks.delete(id);}}
async function room(db,id){return db.prepare('SELECT id, version, data, last_tick FROM pvp_rooms WHERE id = ?').bind(id).first();}
async function ensureLobby(db,mode,now){let id='lobby:'+mode;await db.prepare('INSERT OR IGNORE INTO pvp_rooms (id,version,data,last_tick,updated) VALUES (?,0,?,?,?)').bind(id,JSON.stringify({players:[],assignments:{},launchAt:0}),now,now).run();return id;}
function balance(players,mode){if(mode!=='duos')return players.length%20;for(let team=0;team<10;team++)if(players.filter(p=>p.team===team).length<2)return team;return -1;}
function assignRoster(roster,mode){const counts=Array(mode==='duos'?10:20).fill(0);roster.forEach((p,i)=>{if(mode!=='duos')p.team=i;else if(!Number.isInteger(p.team)||p.team<0||p.team>=10||counts[p.team]>=2)p.team=counts.findIndex(n=>n<2);counts[p.team]++;});}
async function mutateLobby(db,mode,change,now,lobby=mode){
 const id=await ensureLobby(db,lobby,now);
 return locked(id,async()=>{for(let tries=0;tries<8;tries++){
  const row=await room(db,id),data=JSON.parse(row.data);
  data.players=data.players.filter(p=>now-p.seen<LOBBY_TIMEOUT);
  for(const [pid,a]of Object.entries(data.assignments))if(now-a.at>3600000)delete data.assignments[pid];
  if(!data.players.length)data.launchAt=0;
  let result,changeError;try{result=change(data);}catch(e){changeError=e;}
  if(data.players.length&&!data.launchAt)data.launchAt=now+LAUNCH_DELAY;
  const matches=[];
  // Drain each complete FIFO group immediately. A partial group gets 30 seconds.
  while(data.players.length>=20||(data.players.length&&data.launchAt&&now>=data.launchAt)){
   const roster=data.players.splice(0,20);assignRoster(roster,mode);
   const matchId=uid(),engine=createEngine();engine.create(roster,mode);
   matches.push({id:matchId,data:{mode,roster,presence:Object.fromEntries(roster.map(p=>[p.id,now])),engine:engine.save(),winnerSince:null}});
   for(const p of roster)data.assignments[p.id]={id:matchId,mode,team:p.team,at:now};
   data.launchAt=data.players.length?now+LAUNCH_DELAY:0;
   data.players.forEach((p,i)=>{if(i<20&&p.team<0)p.team=balance(data.players.slice(0,i),mode);});
  }
  if(!data.players.length)data.launchAt=0;
  const update=db.prepare('UPDATE pvp_rooms SET data = ?, version = version + 1, updated = ? WHERE id = ? AND version = ?').bind(JSON.stringify(data),now,id,row.version);
  let changed;
  if(matches.length){
   // D1 batch is one transaction. Only the winner of this queue version may
   // create its matches, so separate Worker instances cannot duplicate a batch.
   const statements=matches.map(m=>db.prepare('INSERT INTO pvp_rooms (id,version,data,last_tick,updated) SELECT ?,0,?,?,? WHERE EXISTS (SELECT 1 FROM pvp_rooms WHERE id = ? AND version = ?)').bind(m.id,JSON.stringify(m.data),now,now,id,row.version));
   const results=await db.batch([...statements,update]);changed=results.at(-1).meta.changes;
  }else changed=(await update.run()).meta.changes;
  if(changed){if(changeError)throw changeError;return {data,result};}
 }fail('The lobby is busy. Please try again.',409);});
}
function lobbyResponse(data,session,now){let assignment=data.assignments[session.id];return assignment?{match:assignment}:{now,launchAt:data.launchAt,players:data.players.slice(0,20).map(({id,name,team})=>({id,name,team})),queued:Math.max(0,data.players.length-20)};}
function readToken(request){let token=request.headers.get('Authorization')?.replace(/^Bearer /,'');if(!token||token.length>160)fail('Join the lobby to play.',401);return token;}
async function getSession(db,request,now){const hash=await tokenHash(readToken(request)),cached=sessionCache(db).get(hash);if(cached&&cached.until>now)return cached.session;let s=await db.prepare('SELECT id,name,mode,lobby FROM pvp_sessions WHERE token_hash = ?').bind(hash).first();if(!s)fail('Your session expired. Join the lobby again.',401);rememberSession(db,hash,s,now);return s;}
async function play(db,session,matchId,input,actions,now,leave=false,cursor={},hash=null){
 if(typeof matchId!=='string'||matchId.length>80)fail('Choose a match first.');
 return locked(matchId,async()=>{const cache=matchCache(db);let readUntil=cache.get(matchId)?.readUntil||0;for(let tries=0;tries<7;tries++){
  // Authenticate and read the match in a single indexed query, including on a cold isolate.
  // Keep the read inside the lock so requests in one isolate do not race stale versions.
  let row,cached=cache.get(matchId),auth=hash&&sessionCache(db).get(hash);
  // A cached checkpoint is only a proposal: the version-guarded write below must
  // still win before anything is returned. Uncontended warm matches need one
  // database trip; a different isolate's newer checkpoint forces a fresh read.
  const knownSession=session||(auth?.until>now?auth.session:null);
  if(tries===0&&cached?.row&&knownSession&&now>=readUntil){session=knownSession;row=cached.row;}
  else if(!session){
   row=await db.prepare('SELECT r.id,r.version,r.data,r.last_tick,s.id AS session_id,s.name AS session_name,s.mode AS session_mode,s.lobby AS session_lobby FROM pvp_sessions s LEFT JOIN pvp_rooms r ON r.id = ? WHERE s.token_hash = ?').bind(matchId,hash).first();
   if(!row)fail('Your session expired. Join the lobby again.',401);
   session={id:row.session_id,name:row.session_name,mode:row.session_mode,lobby:row.session_lobby};
   rememberSession(db,hash,session,now);
  }else row=await room(db,matchId);
  if(!row?.id||matchId.startsWith('lobby:'))fail('That match has ended. Return to the lobby.',404);
  let data=JSON.parse(row.data);if(!data.roster.some(p=>p.id===session.id))fail('This session is not in that match.',403);
  let engine=cached?.version===row.version?cached.engine:createEngine();if(cached?.version!==row.version)engine.load(data.engine);
  cache.delete(matchId); // Never retain a partly stepped or failed checkpoint.
  if(!engine.inspect().bots.some(b=>b.humanId===session.id))return{lobby:true};
  data.presence[session.id]=now;
  for(let [pid,seen] of Object.entries(data.presence))if(now-seen>MATCH_TIMEOUT){const actor=engine.inspect().bots.find(b=>b.humanId===pid);if(engine.winner===null)(data.profileDeparted??={})[pid]={kills:actor?.kills||0,ended:now};else (data.profileFinalKills??={})[pid]=actor?.kills||0;engine.disconnect(pid);delete data.presence[pid];}
  let remaining=Math.min(.5,Math.max(0,(now-row.last_tick)/1000));while(remaining>.00001){let dt=Math.min(1/30,remaining);engine.step(dt);remaining-=dt;}
  // Advance the previous controls first. Newly received controls apply from now,
  // rather than retroactively moving a player during the preceding network delay.
  if(leave){const actor=engine.inspect().bots.find(b=>b.humanId===session.id);if(engine.winner===null)(data.profileDeparted??={})[session.id]={kills:actor?.kills||0,ended:now};else (data.profileFinalKills??={})[session.id]=actor?.kills||0;engine.disconnect(session.id);}else engine.input(session.id,input,actions);
  if(engine.winner!==null)data.winnerSince??=now;
  data.engine=engine.save();
  const encoded=JSON.stringify(data);
  let result=await db.prepare('UPDATE pvp_rooms SET data = ?, last_tick = ?, updated = ?, version = version + 1 WHERE id = ? AND version = ?').bind(encoded,now,now,matchId,row.version).run();
  if(result.meta.changes){cache.set(matchId,{engine,version:row.version+1,row:{id:matchId,version:row.version+1,data:encoded,last_tick:now},readUntil});if(cache.size>4)cache.delete(cache.keys().next().value);if(engine.winner!==null||leave||Object.keys(data.profileDeparted||{}).length)await saveProfileResults(db,data,engine,matchId,now);return leave?{left:true}:{snapshot:engine.snapshot(session.id,cursor)};}
  // Contended matches briefly use read-before-write, avoiding repeated failed
  // optimistic writes while players are served by different Worker instances.
  readUntil=now+5000;
 }fail('Resynchronizing the match. Please wait a moment.',409);});
}
export async function api(request,env,now=Date.now()){
 if(!env.DB)fail('The shared game database is not connected yet.',503);
 let url=new URL(request.url);if(request.method!=='POST')return json({error:'Use POST.'},405);
 let origin=request.headers.get('Origin');if(origin&&origin!==url.origin)fail('Please use the game’s own link.',403);
 if(Number(request.headers.get('Content-Length')||0)>18000)fail('Request is too large.',413);
 let text=await request.text();if(text.length>18000)fail('Request is too large.',413);let body;try{body=JSON.parse(text||'{}');}catch{fail('Invalid game request.');}
 if(!body||typeof body!=='object'||Array.isArray(body))fail('Invalid game request.');
 let path=url.pathname.slice(5),db=env.DB;
 if(path==='join'){
  let id=uid(),token=uid()+uid(),name=safeName(body.name),mode=body.mode==='duos'?'duos':'singles';const profile=await VIBE_PROFILES.identify(db,body.profileToken);if(profile)name=safeName(profile.username);
  const privateRoom=String(body.room||'').toUpperCase();if(privateRoom&&privateRoom!=='PUBLIC'&&!/^[A-Z2-9]{6}$/.test(privateRoom))fail('Invalid private room code.');
  const lobby=privateRoom&&privateRoom!=='PUBLIC'?'private:'+privateRoom+':'+mode:mode,session={id,name,mode,lobby};
  let r=await mutateLobby(db,mode,data=>{if(data.players.length>=MAX_WAITING)fail('This lobby is full. Try again in 30 seconds.',409);let team=data.players.length<20?balance(data.players,mode):-1;data.players.push({id,name,team,seen:now,...(profile?{profileId:profile.id}:{})});},now,lobby);
  const hash=await tokenHash(token);await db.prepare('INSERT INTO pvp_sessions (id,token_hash,name,mode,created,lobby) VALUES (?,?,?,?,?,?)').bind(id,hash,name,mode,now,lobby).run();rememberSession(db,hash,session,now);
  return json({session:{...session,token},...lobbyResponse(r.data,session,now)});
 }
 if(path==='play')return json(await play(db,null,body.match,body.input||{},Array.isArray(body.actions)?body.actions:[],now,false,{worldVersion:body.worldVersion,chatId:body.chatId},await tokenHash(readToken(request))));
 let session=await getSession(db,request,now);const guardedReturn=path==='return';let eligibleReturnMatch=null;
 if(path==='profile'){
  const profile=await VIBE_PROFILES.identify(db,body.profileToken);if(!profile)fail('Link a valid profile first.',401);
  const r=await mutateLobby(db,session.mode,data=>{const p=data.players.find(p=>p.id===session.id);if(p){p.profileId=profile.id;p.name=safeName(profile.username);}return data.assignments[session.id];},now,session.lobby||session.mode);
  if(r.result)await locked(r.result.id,async()=>{for(let n=0;n<8;n++){const row=await room(db,r.result.id),data=JSON.parse(row.data),p=data.roster.find(p=>p.id===session.id);if(p)p.profileId=profile.id;const ok=await db.prepare('UPDATE pvp_rooms SET data=?,version=version+1 WHERE id=? AND version=?').bind(JSON.stringify(data),row.id,row.version).run();if(ok.meta.changes){matchCache(db).delete(row.id);return;}}fail('Profile link is busy. Try again.',409);});
  return json({profileLinked:true});
 }
 if(guardedReturn){
  // Recheck on the server: a queued client may have entered a match since its last reply.
  const lobby=await room(db,'lobby:'+(session.lobby||session.mode));
  const assignment=lobby&&JSON.parse(lobby.data).assignments[session.id];
  eligibleReturnMatch=assignment?.id||null;
  if(eligibleReturnMatch&&session.mode==='duos'){
   const current=await room(db,eligibleReturnMatch);if(current){const engine=createEngine();engine.load(JSON.parse(current.data).engine);const actor=engine.inspect().bots.find(b=>b.humanId===session.id);if(engine.winner===null&&actor?.hp>0&&!actor.eliminated)fail('Your duo match is still active. Return after elimination or match end.',409);}
  }
  path='leave';
 }
 if(path==='lobby'||path==='team'||path==='leave'){
  let r=await mutateLobby(db,session.mode,data=>{
   let p=data.players.find(p=>p.id===session.id),assignment=data.assignments[session.id];
   if(path==='leave'){if(guardedReturn&&assignment&&assignment.id!==eligibleReturnMatch)fail('A team match just started. Return after elimination or match end.',409);data.players=data.players.filter(p=>p.id!==session.id);return assignment||null;}
   if(p)p.seen=now;
   if(path==='team'){
    if(session.mode!=='duos')fail('Singles is free-for-all. Choose Duos to team up.',409);
    if(!p||assignment)fail('This match has already started.',409);
    const team=body.team;if(!Number.isInteger(team)||team<0||team>=10)fail('Choose a valid duo.');
    if(data.players.filter(o=>o.id!==p.id&&o.team===team).length>=2)fail('That duo already has two players.',409);p.team=team;
   }
   if(!p&&!assignment&&path!=='leave')fail('You left the lobby. Join again.',401);
  },now,session.lobby||session.mode);
  if(path==='leave'){if(r.result)await play(db,session,r.result.id,{},[],now,true);return json({left:true});}
  let response=lobbyResponse(r.data,session,now);if(response.match){let match=await play(db,session,response.match.id,{},[],now);Object.assign(response,match);}return json(response);
 }
 return json({error:'Unknown game endpoint.'},404);
}
export default {async fetch(request,env){try{let url=new URL(request.url);if(url.pathname.startsWith('/api/'))return await api(request,env);if(url.pathname==='/health')return json({ok:true,game:'Arena PvP',multiplayer:true});if(url.pathname!=='/'&&url.pathname!=='/index.html')return new Response('Not found',{status:404});return new Response(GAME_HTML,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'}});}catch(e){console.error('Game request failed:',e.message);return json({error:e.status?e.message:'The game server had a problem. Please reconnect.'},e.status||500);}}};
