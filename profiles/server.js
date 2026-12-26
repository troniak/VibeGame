// Persistent cross-game profiles. Only authoritative game receipts can add results.
export const VIBE_PROFILES=(()=>{
 const games=['bedwars','hoodzone','skywars','pvp'];
 const origins=['https://vibegame-skygarden-lobby.hzhou8.chatgpt.site','https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site','https://vibegame-hoodzone.onrender.com'];
 const encoder=new TextEncoder(),random=()=>crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
 const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
 const hash=async s=>hex(await crypto.subtle.digest('SHA-256',encoder.encode(s)));
 function error(message,status=400){throw Object.assign(Error(message),{status});}
 function username(value){if(typeof value!=='string')error('Choose a username.');const name=value.normalize('NFKC').trim().replace(/\s+/g,' ');if(!/^[A-Za-z0-9 _-]{3,16}$/.test(name))error('Use 3–16 letters, numbers, spaces, _ or -.');return name;}
 async function identify(db,token){if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))return null;return db.prepare('SELECT p.id,p.username,p.created,p.last_seen,p.online_ms FROM vibe_profile_keys k JOIN vibe_profiles p ON p.id=k.profile_id WHERE k.token_hash=?').bind(await hash(token)).first();}
 async function addKey(db,id,now){const token=random();await db.prepare('INSERT INTO vibe_profile_keys(token_hash,profile_id,created) VALUES(?,?,?)').bind(await hash(token),id,now).run();return token;}
 async function record(db,result){
  if(!result||!games.includes(result.game)||typeof result.profileId!=='string'||result.profileId.length>80||typeof result.matchId!=='string'||!result.matchId||result.matchId.length>120||!['win','loss','draw'].includes(result.outcome)||!Number.isSafeInteger(result.ended)||result.ended<0||result.ended>Date.now()+300000)error('Invalid match result.');
  const kills=Number.isSafeInteger(result.kills)?Math.max(0,Math.min(1000,result.kills)):0;
  const r=await db.prepare('INSERT OR IGNORE INTO vibe_profile_results(profile_id,game,match_id,outcome,kills,ended) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM vibe_profiles WHERE id=?)').bind(result.profileId,result.game,result.matchId,result.outcome,kills,result.ended,result.profileId).run();return !!r.meta.changes;
 }
 async function view(db,p){
  // Window groups keep streaks correct even if different game servers report out of order.
  const stats=(await db.prepare(`WITH scoped AS (
   SELECT '*' scope,game,match_id,outcome,kills,ended FROM vibe_profile_results WHERE profile_id=?
   UNION ALL SELECT game scope,game,match_id,outcome,kills,ended FROM vibe_profile_results WHERE profile_id=?
  ), ranked AS (
   SELECT *,SUM(CASE WHEN outcome='win' THEN 0 ELSE 1 END) OVER(PARTITION BY scope ORDER BY ended,game,match_id ROWS UNBOUNDED PRECEDING) grp,
   ROW_NUMBER() OVER(PARTITION BY scope ORDER BY ended DESC,game DESC,match_id DESC) newest FROM scoped
  ), runs AS (SELECT scope,grp,COUNT(*) n FROM ranked WHERE outcome='win' GROUP BY scope,grp), totals AS (
   SELECT scope,COUNT(*) played,SUM(outcome='win') wins,SUM(outcome='loss') losses,SUM(outcome='draw') draws,SUM(kills) kills,
   MAX(CASE WHEN newest=1 THEN grp END) last_group,MAX(CASE WHEN newest=1 THEN outcome END) last_outcome FROM ranked GROUP BY scope
  ) SELECT t.*,COALESCE((SELECT MAX(n) FROM runs r WHERE r.scope=t.scope),0) bestStreak,
   CASE WHEN last_outcome='win' THEN COALESCE((SELECT n FROM runs r WHERE r.scope=t.scope AND r.grp=t.last_group),0) ELSE 0 END streak FROM totals t`).bind(p.id,p.id).all()).results;
  const zero=()=>({played:0,wins:0,losses:0,draws:0,kills:0,streak:0,bestStreak:0,winRate:0});
  const clean=r=>r?{played:r.played,wins:r.wins,losses:r.losses,draws:r.draws,kills:r.kills,streak:r.streak,bestStreak:r.bestStreak,winRate:r.played?Math.round(r.wins/r.played*100):0}:zero();
  const recent=(await db.prepare('SELECT game,match_id,outcome,kills,ended FROM vibe_profile_results WHERE profile_id=? ORDER BY ended DESC,game DESC,match_id DESC LIMIT 12').bind(p.id).all()).results;
  return {id:p.id,username:p.username,joined:p.created,onlineMs:p.online_ms,...clean(stats.find(r=>r.scope==='*')),games:Object.fromEntries(games.map(g=>[g,clean(stats.find(r=>r.scope===g))])),recent};
 }
 async function api(request,env,now=Date.now()){
  const url=new URL(request.url),origin=request.headers.get('Origin');
  const allowed=!origin||origins.includes(origin)||(env.LOCAL_ONLY&&/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
  const cors=allowed&&origin?{'Access-Control-Allow-Origin':origin,'Vary':'Origin','Access-Control-Allow-Headers':'Authorization,Content-Type','Access-Control-Allow-Methods':'POST,OPTIONS'}:{};
  const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  try{
   if(!allowed)error('Use a VibeGame game link.',403);
   if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
   if(request.method!=='POST')return reply({error:'Use POST.'},405);
   if(!env.DB)error('Profiles are temporarily unavailable.',503);
   const raw=await request.text();if(raw.length>14000)error('Request too large.',413);
   let b;try{b=JSON.parse(raw||'{}');}catch{error('Invalid request.');}if(!b||Array.isArray(b)||typeof b!=='object')error('Invalid request.');
   const db=env.DB,path=url.pathname.split('/').at(-1);
   if(path==='create'){
    const id=crypto.randomUUID(),name=b.username?username(b.username):'Player'+Math.floor(Math.random()*90000+10000);
    await db.prepare('INSERT INTO vibe_profiles(id,username,created,last_seen,online_ms) VALUES(?,?,?,?,0)').bind(id,name,now,now).run();
    const token=await addKey(db,id,now);return reply({token,profile:await view(db,{id,username:name,created:now,online_ms:0})});
   }
   if(path==='redeem'){
    if(typeof b.ticket!=='string'||!/^[a-f0-9]{64}$/.test(b.ticket)||!games.includes(b.game))error('That profile link is invalid.');
    const row=await db.prepare('DELETE FROM vibe_profile_tickets WHERE token_hash=? AND game=? AND expires>=? RETURNING profile_id').bind(await hash(b.ticket),b.game,now).first();
    if(!row)error('That profile link expired. Open Profile to link again.',401);
    const token=await addKey(db,row.profile_id,now);return reply({token,profile:await view(db,await identify(db,token))});
   }
   if(path==='claim'){
    const receipt=b.receipt;if(!receipt||!games.includes(receipt.game)||typeof receipt.payload!=='string'||receipt.payload.length>5000||typeof receipt.signature!=='string'||!/^[a-f0-9]{64}$/.test(receipt.signature))error('Invalid match receipt.');
    const secret=env['PROFILE_REPORT_'+receipt.game.toUpperCase()];if(!secret)error('Match reporting is not configured.',503);
    const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
    const signature=Uint8Array.from(receipt.signature.match(/../g),h=>parseInt(h,16));
    if(!await crypto.subtle.verify('HMAC',key,signature,encoder.encode(receipt.payload)))error('Unverified match result.',403);
    const result=JSON.parse(receipt.payload);if(result.game!==receipt.game)error('Invalid game result.');return reply({saved:await record(db,result)});
   }
   const token=request.headers.get('Authorization')?.replace(/^Bearer /,''),p=await identify(db,token);if(!p)error('Open Profile to create or restore your profile.',401);
   if(path==='ticket'){
    if(!games.includes(b.game))error('Choose a game.');const ticket=random();
    await db.batch([db.prepare('DELETE FROM vibe_profile_tickets WHERE expires<?').bind(now),db.prepare('INSERT INTO vibe_profile_tickets(token_hash,profile_id,game,expires) VALUES(?,?,?,?)').bind(await hash(ticket),p.id,b.game,now+120000)]);return reply({ticket});
   }
   if(path==='rename'){p.username=username(b.username);await db.prepare('UPDATE vibe_profiles SET username=? WHERE id=?').bind(p.username,p.id).run();}
   else if(path==='heartbeat'){
    await db.prepare('UPDATE vibe_profiles SET online_ms=online_ms+CASE WHEN ?-last_seen BETWEEN 0 AND 45000 THEN ?-last_seen ELSE 0 END,last_seen=MAX(last_seen,?) WHERE id=?').bind(now,now,now,p.id).run();
    return reply({online:true});
   }else if(path!=='get')return reply({error:'Unknown profile endpoint.'},404);
   return reply({profile:await view(db,p)});
  }catch(e){return reply({error:e.status?e.message:'Profiles could not load. Please try again.'},e.status||500);}
 }
 return {api,identify,record,view};
})();
