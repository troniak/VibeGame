// Bridge for an authoritative game hosted outside the profile database.
// Match receipts use the platform Web Crypto implementation; clients cannot invent results.
export const GAME_PROFILES=(()=>{
 const hub='https://vibegame-skygarden-lobby.hzhou8.chatgpt.site',enc=new TextEncoder(),cache=new Map();
 async function identify(token,env={}){
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))return null;
  const cached=cache.get(token);if(cached&&cached.until>Date.now())return cached.profile;
  try{const r=await fetch((env.PROFILE_HUB||hub)+'/api/profile/get',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{}',signal:AbortSignal.timeout(4000)});if(!r.ok)return null;const p=(await r.json()).profile;const profile={id:p.id,username:p.username};cache.set(token,{profile,until:Date.now()+30000});if(cache.size>1024)cache.delete(cache.keys().next().value);return profile;}catch{return null;}
 }
 async function receipt(game,secret,result){if(!secret||!result.profileId)return null;const payload=JSON.stringify({...result,game});const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);const signature=Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(payload))),v=>v.toString(16).padStart(2,'0')).join('');return {game,payload,signature};}
 const publications=new Map();
 async function publish(receipts,env={}){await Promise.allSettled(receipts.map(async r=>{
  const memo=publications.get(r.signature);if(memo&&(memo.saved||memo.retryAt>Date.now()))return;
  const attempt={saved:false,retryAt:Date.now()+30000};publications.set(r.signature,attempt);if(publications.size>2048)publications.delete(publications.keys().next().value);
  const response=await fetch((env.PROFILE_HUB||hub)+'/api/profile/claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({receipt:r}),signal:AbortSignal.timeout(4000)});attempt.saved=response.ok;
 }));}
 async function results(game,env,data,engine,matchId,now){
  const actors=engine.inspect().bots,secret=env['PROFILE_REPORT_'+game.toUpperCase()],out=[];
  if(!secret)return out;
  for(const p of data.roster){if(!p.profileId)continue;const left=data.profileDeparted?.[p.id];if(engine.winner===null&&!left)continue;
   const actor=actors.find(b=>b.humanId===p.id),r=await receipt(game,secret,{profileId:p.profileId,matchId,outcome:left?'loss':engine.winner===-1?'draw':engine.winner===p.team?'win':'loss',kills:left?.kills??actor?.kills??data.profileFinalKills?.[p.id]??0,ended:left?.ended??data.winnerSince??now});if(r)out.push(r);
  }return out;
 }
 return {identify,receipt,publish,results};
})();
