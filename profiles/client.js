(()=>{
 'use strict';
 const script=document.currentScript,game=script?.dataset.game||(location.pathname.startsWith('/pvp')?'pvp':location.pathname.startsWith('/skywars')?'skywars':location.hostname.startsWith('bedwars-')?'bedwars':location.hostname.startsWith('vibegame-hoodzone')?'hoodzone':'hall');
 const HUB=script?.dataset.hub||window.VIBE_PROFILE_HUB||(/^(localhost|127\.0\.0\.1)$/.test(location.hostname)?location.origin:'https://vibegame-skygarden-lobby.hzhou8.chatgpt.site'),rawFetch=window.fetch.bind(window),key='vibegame.profile.key',pendingKey='vibegame.profile.receipts';
 let token='',profile=null,popup=null,gameSession=null,pending=[],busy=false,storageOK=true;
 try{token=localStorage.getItem(key)||'';pending=JSON.parse(localStorage.getItem(pendingKey)||'[]');if(!Array.isArray(pending))pending=[];}catch{storageOK=false;}
 function save(){try{localStorage.setItem(key,token);localStorage.setItem(pendingKey,JSON.stringify(pending));storageOK=true;}catch{storageOK=false;}}
 async function api(path,body={},auth=token){const r=await rawFetch(HUB+'/api/profile/'+path,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw Object.assign(Error(d.error||'Profile unavailable'),{status:r.status});return d;}
 function notify(){window.dispatchEvent(new CustomEvent('vibegame-profile',{detail:{profile,linked:!!token,storageOK}}));updateButton();}
 async function adopt(d){token=d.token||token;profile=d.profile;save();notify();if(gameSession&&game!=='hoodzone')await rawFetch(game==='hall'?'/api/profile-name':game==='skywars'?'/skywars/api/profile':game==='pvp'?'/pvp/api/profile':'/api/profile',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+gameSession},body:JSON.stringify({profileToken:token})}).catch(()=>{});void flush();return profile;}
 async function ensure(){if(token){try{return await adopt(await api('get'));}catch(e){if(e.status!==401)throw e;token='';save();}}if(game!=='hall'&&!location.pathname.startsWith('/profile'))return null;return adopt(await api('create',{}));}
 async function redeem(ticket){return adopt(await api('redeem',{game,ticket},''));}
 async function flush(){if(busy||!pending.length)return;busy=true;try{while(pending.length){await api('claim',{receipt:pending[0]},'');pending.shift();save();}}catch{/* Keep receipts on this device and retry after reconnect/reload. */}finally{busy=false;}}
 function claim(receipt){if(!receipt?.signature||pending.some(r=>r.signature===receipt.signature))return;pending.push(receipt);save();void flush();}
 async function portal(gameId,href){const url=new URL(href,location.href);if(token){const d=await api('ticket',{game:gameId});const hash=new URLSearchParams(url.hash.slice(1));hash.set('vibeProfileTicket',d.ticket);url.hash=hash.toString();}return url.href;}
 function open(){popup=window.open(HUB+'/profile?connect='+encodeURIComponent(game),'vibegame-profile','width=1020,height=820');if(!popup)location.assign(HUB+'/profile');}
 function updateButton(){for(const id of ['join-name','onlineName']){const field=document.getElementById(id);if(field&&profile){field.value=profile.username;field.readOnly=true;field.title='Change your shared username in Profile.';}}const b=document.getElementById('vibe-profile-button');if(b){b.textContent=profile?'Profile · '+profile.username:'Profile';b.title=token?'View your shared profile and match stats':'Create or link your shared VibeGame profile';}}
 function mount(){if(location.pathname.startsWith('/profile'))return;const style=document.createElement('style');style.textContent='#vibe-profile-button{position:fixed;right:24px;bottom:210px;z-index:40;pointer-events:auto;background:#10283aeb;color:#ffe6a1;border:2px solid #79dfcf;border-radius:3px;padding:10px 14px;font:700 14px ui-monospace,monospace;cursor:pointer;max-width:240px}#vibe-profile-button:focus-visible{outline:3px solid white}';document.head.append(style);const b=document.createElement('button');b.id='vibe-profile-button';b.onclick=open;document.body.append(b);updateButton();}
 window.addEventListener('message',async event=>{if(event.origin!==HUB||event.source!==popup||event.data?.type!=='vibegame-profile-link'||event.data.game!==game)return;try{await redeem(event.data.ticket);}catch(e){console.warn('Profile link could not finish:',e.message);}});
 window.fetch=async(input,init)=>{
  let url;try{url=new URL(typeof input==='string'?input:input.url,location.href);}catch{return rawFetch(input,init);}
  if(url.origin===location.origin&&/\/api\/join$/.test(url.pathname)){await ready;if(token&&typeof init?.body==='string'){try{init={...init,body:JSON.stringify({...JSON.parse(init.body),profileToken:token,...(profile?{name:profile.username}:{})})};}catch{}}}
  const response=await rawFetch(input,init);
  if(url.origin===location.origin&&url.pathname.includes('/api/')&&response.headers.get('Content-Type')?.includes('json'))void response.clone().json().then(d=>{if(d.session?.token)gameSession=d.session.token;for(const receipt of d.profileReceipts||[])claim(receipt);}).catch(()=>{});
  return response;
 };
 const ticketParams=new URLSearchParams(location.hash.slice(1)),ticket=ticketParams.get('vibeProfileTicket');
 if(ticket){ticketParams.delete('vibeProfileTicket');history.replaceState(null,'',location.pathname+location.search+(ticketParams.size?'#'+ticketParams.toString():''));}
 const ready=(ticket?redeem(ticket):ensure()).catch(e=>{console.warn('Profile unavailable:',e.message);return null;});
 window.VibeProfile={ready,ensure,open,portal,claim,get token(){return token;},get profile(){return profile;},get storageOK(){return storageOK;},async rename(name){return adopt(await api('rename',{username:name}));},async restore(value){const restored=value.trim(),d=await api('get',{},restored);return adopt({...d,token:restored});},async ticket(gameId){return (await api('ticket',{game:gameId})).ticket;},async refresh(){if(token)return adopt(await api('get'));}};
 setInterval(()=>{if(token&&navigator.onLine)void api('heartbeat').catch(()=>{});void flush();},20000);
 window.addEventListener('online',()=>{void flush();});
 let refreshedAt=0;window.addEventListener('focus',()=>{if(token&&Date.now()-refreshedAt>1000){refreshedAt=Date.now();void ready.then(()=>api('get')).then(adopt).catch(()=>{});}});
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount();
})();
