// Persistent shared lobby. D1 compare-and-swap keeps edits correct across Worker instances.
import '../world.js';
const W=globalThis.VibeWorld,BASE=W.createWorld();
const ALLOWED=new Set([2,0,5,22,20,25,16]),CAPACITY=16,PUBLIC_ROOM='PUBLIC',PRESENT_MS=30000;
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
function fail(message,status=400){const e=new Error(message);e.status=status;throw e;}
const uid=()=>crypto.randomUUID();
async function hash(value){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(n=>n.toString(16).padStart(2,'0')).join('');}
function safeName(value){return String(value||'Player').normalize('NFKC').replace(/[^a-zA-Z0-9 _-]/g,'').trim().slice(0,20)||'Player';}
function code(){const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',a=crypto.getRandomValues(new Uint8Array(6));return [...a].map(n=>chars[n%chars.length]).join('');}
const roomRow=(db,room)=>db.prepare('SELECT code,version,data FROM vibe_rooms WHERE code = ?').bind(room).first();
async function activePlayers(db,room,now){return (await db.prepare('SELECT id,name,state FROM vibe_players WHERE room = ? AND seen > ?').bind(room,now-PRESENT_MS).all()).results.map(p=>({id:p.id,name:p.name,...JSON.parse(p.state)}));}
const playerOverlaps=(p,x,y,z)=>x+1>p.x-.3&&x<p.x+.3&&y+1>p.y+.02&&y<p.y+1.78&&z+1>p.z-.3&&z<p.z+.3;
function getter(edits){return (x,y,z)=>{const k=W.key(Math.floor(x),Math.floor(y),Math.floor(z));if(BASE.get(k)?.protected||W.reserved(x,y,z))return BASE.get(k)?.id;return Object.hasOwn(edits,k)?edits[k]:BASE.get(k)?.id;};}
function collides(get,p){for(let x=Math.floor(p.x-.29);x<=Math.floor(p.x+.29);x++)for(let y=Math.floor(p.y+.02);y<=Math.floor(p.y+1.76);y++)for(let z=Math.floor(p.z-.29);z<=Math.floor(p.z+.29);z++)if(get(x,y,z)!=null)return true;return false;}
function pose(input,previous,now,seen,get,teleport){
 if(teleport&&W.destinations[teleport]){const d=W.destinations[teleport];const p={...previous,...d};for(let i=0;i<35&&collides(get,p);i++)p.y++;return p;}
 const p={...previous};
 if(!input||!['x','y','z','yaw','pitch'].every(k=>Number.isFinite(input[k])))return p;
 if(Math.abs(input.x)>W.LIMIT||Math.abs(input.z)>W.LIMIT||input.y< -20||input.y>40)return p;
 const elapsed=Math.min(3,Math.max(.15,(now-seen)/1000));
 if(Math.hypot(input.x-previous.x,input.z-previous.z)>10*elapsed+2||Math.abs(input.y-previous.y)>27*elapsed+2)return p;
 Object.assign(p,{x:input.x,y:input.y,z:input.z,yaw:((input.yaw%(Math.PI*2))+Math.PI*2)%(Math.PI*2),pitch:Math.max(-1.5,Math.min(1.5,input.pitch)),selected:Number.isInteger(input.selected)?Math.max(0,Math.min(9,input.selected)):0,sneak:input.sneak===true});
 if(collides(get,p))return previous;return p;
}
function snapshot(row,players,self,version=-1){const data=JSON.parse(row.data);return {room:row.code,roomType:row.code===PUBLIC_ROOM?'public':'private',version:row.version,...(version!==row.version?{edits:data.edits}:{}),players,you:players.find(p=>p.id===self),ack:data.acks[self]?.seq||0};}
async function authenticate(db,req){const token=req.headers.get('Authorization')?.replace(/^Bearer /,'');if(!token||token.length>160)fail('Join a room to play.',401);const p=await db.prepare('SELECT p.*, r.version AS room_version, r.data AS room_data FROM vibe_players p LEFT JOIN vibe_rooms r ON r.code = p.room WHERE p.token_hash = ?').bind(await hash(token)).first();if(!p)fail('Your session expired. Join the room again.',401);return p;}
export async function api(request,env,now=Date.now()){
 const url=new URL(request.url);
 if(url.pathname==='/api/health')return json({ok:!!env.DB,multiplayer:true,api:1});
 if(url.pathname==='/api/catalog')return json(await liveCatalog(env));
 if(!env.DB)fail('The online room database is not available yet.',503);
 if(request.method!=='POST')return json({error:'Use POST.'},405);
 const origin=request.headers.get('Origin');if(origin&&origin!==url.origin)fail('Use the game’s own link to play.',403);
 if(Number(request.headers.get('Content-Length')||0)>12000)fail('Request too large.',413);
 const raw=await request.text();if(raw.length>12000)fail('Request too large.',413);
 let body;try{body=JSON.parse(raw);}catch{fail('Invalid request.');}if(!body||typeof body!=='object'||Array.isArray(body))fail('Invalid request.');
 const db=env.DB;
 if(url.pathname==='/api/join'){
  let room=String(body.room||'').trim().toUpperCase();
  if(body.public===true||(!body.create&&room===PUBLIC_ROOM)){room=PUBLIC_ROOM;await db.prepare('INSERT OR IGNORE INTO vibe_rooms (code,version,data,updated) VALUES (?,0,?,?)').bind(room,JSON.stringify({edits:{},acks:{}}),now).run();}
  else if(body.create===true){
   let created=false;
   for(let i=0;i<8&&!created;i++){room=code();const r=await db.prepare('INSERT OR IGNORE INTO vibe_rooms (code,version,data,updated) VALUES (?,0,?,?)').bind(room,JSON.stringify({edits:{},acks:{}}),now).run();created=!!r.meta.changes;}
   if(!created)fail('Could not create a room. Please try again.',503);
  }else if(!/^[A-Z2-9]{6}$/.test(room))fail('Enter the six-character room code.');
  const row=await roomRow(db,room);if(!row)fail('That room code was not found. Check the code or create a room.',404);
  const profile=await VIBE_PROFILES.identify(db,body.profileToken);
  const id=uid(),token=uid()+uid(),name=safeName(profile?.username||body.name),state={...W.destinations.spawn,selected:0};
  const r=await db.prepare('INSERT INTO vibe_players (id,token_hash,room,name,state,seen) SELECT ?,?,?,?,?,? WHERE ? = ? OR (SELECT count(*) FROM vibe_players WHERE room = ? AND seen > ?) < ?').bind(id,await hash(token),room,name,JSON.stringify(state),now,room,PUBLIC_ROOM,room,now-PRESENT_MS,CAPACITY).run();
  if(!r.meta.changes)fail('This room has 16 players. Create another room or try again later.',409);
  return json({session:{id,token,room,name,roomType:room===PUBLIC_ROOM?'public':'private'},...snapshot(row,await activePlayers(db,room,now),id)});
 }
 const self=await authenticate(db,request);
 if(url.pathname==='/api/profile-name'){const profile=await VIBE_PROFILES.identify(db,body.profileToken);if(!profile)fail('Link a valid profile.',401);const name=safeName(profile.username);await db.prepare('UPDATE vibe_players SET name=? WHERE id=?').bind(name,self.id).run();return json({name});}
 if(url.pathname==='/api/leave'){await db.prepare('UPDATE vibe_players SET seen = ? WHERE id = ?').bind(now-PRESENT_MS-1,self.id).run();return json({left:true});}
 if(url.pathname!=='/api/sync')return json({error:'Unknown endpoint.'},404);
 let row={code:self.room,version:self.room_version,data:self.room_data};if(row.data==null)fail('This room no longer exists.',404);
 let data=JSON.parse(row.data),previous=JSON.parse(self.state);
 const state=pose(body.pose,previous,now,self.seen,getter(data.edits),body.teleport);
 const actions=Array.isArray(body.actions)?body.actions.slice(0,8):[];
 // D1 executes a batch in one transaction and one network trip. Movement-only
 // syncs return committed presence and the latest persistent world together.
 const statements=[
  db.prepare('UPDATE vibe_players SET state = ?, seen = ? WHERE id = ?').bind(JSON.stringify(state),now,self.id),
  db.prepare('SELECT id,name,state FROM vibe_players WHERE room = ? AND seen > ?').bind(self.room,now-PRESENT_MS),
 ];
 if(!actions.length)statements.push(db.prepare('SELECT code,version,data FROM vibe_rooms WHERE code = ?').bind(self.room));
 const results=await db.batch(statements);
 let players=results[1].results.map(p=>({id:p.id,name:p.name,...JSON.parse(p.state)})),messages=[];
 const committedRoom=results[2]?.results[0];
 if(actions.length)for(let attempt=0;attempt<10;attempt++){
  if(attempt)row=await roomRow(db,self.room);data=JSON.parse(row.data);messages=[];let changed=false;
  let ack=data.acks[self.id]?.seq||0;
  for(const a of actions){
   if(!a||!Number.isSafeInteger(a.id)||a.id<=ack)continue;
   if(a.id!==ack+1)break; // A missing action must be retried, never skipped.
   ack=a.id;changed=true;
   const {x,y,z}=a,k=W.key(x,y,z),get=getter(data.edits),old=get(x,y,z);
   let error='';
   if(![x,y,z].every(Number.isInteger)||Math.abs(x)>W.LIMIT||Math.abs(z)>W.LIMIT||y<1||y>32||W.reserved(x,y,z)||BASE.get(k)?.protected)error='The game hall and island foundation are protected.';
   else{
    const hit=W.raycast(get,state,state.yaw,state.pitch);
    if(a.type==='place'){
     if(!ALLOWED.has(a.block))error='Choose a building block.';
     else if(old!=null||!hit||!hit.normal.some(Boolean)||x!==hit.x+hit.normal[0]||y!==hit.y+hit.normal[1]||z!==hit.z+hit.normal[2])error='That block face changed. Aim again.';
     else if(players.some(p=>playerOverlaps(p,x,y,z)))error='Leave room for the other players.';
    }else if(a.type==='mine'){
     if(!hit||x!==hit.x||y!==hit.y||z!==hit.z||old==null)error='That block changed. Aim again.';
    }else error='Unknown building action.';
   }
   if(!error&&!Object.hasOwn(data.edits,k)&&Object.keys(data.edits).length>=4000)error='This room reached its build limit. Remove some placed blocks first.';
   if(error){messages.push(error);continue;}
   const value=a.type==='mine'?null:a.block;
   if((BASE.get(k)?.id??null)===value)delete data.edits[k];else data.edits[k]=value;
  }
  if(!changed)break;
  data.acks[self.id]={seq:ack,at:now};
  for(const [id,a]of Object.entries(data.acks))if(now-a.at>86400000)delete data.acks[id];
  const r=await db.prepare('UPDATE vibe_rooms SET data = ?, version = version + 1, updated = ? WHERE code = ? AND version = ?').bind(JSON.stringify(data),now,self.room,row.version).run();
  if(r.meta.changes){row={...row,data:JSON.stringify(data),version:row.version+1};break;}
  if(attempt===9)fail('The room is busy. Your action will retry.',409);
 }
 // Read latest committed world; room data survives cold Workers and everyone leaving.
 row=actions.length?await roomRow(db,self.room):committedRoom;
 const corrected=!!body.pose&&['x','y','z'].some(k=>!Number.isFinite(body.pose[k])||Math.abs(state[k]-body.pose[k])>.05);
 return json({...snapshot(row,players,self.id,body.version),messages,corrected});
}
let cachedCatalog=null,catalogAt=0;
export async function liveCatalog(env={}){
 if(env.LOCAL_ONLY)return FALLBACK_CATALOG;
 if(cachedCatalog&&Date.now()-catalogAt<60000)return cachedCatalog;
 try{
  const r=await fetch('https://raw.githubusercontent.com/troniak/VibeGame/main/game-catalog.json',{signal:AbortSignal.timeout(3500),cf:{cacheTtl:60,cacheEverything:true}});
  if(r.ok){const c=await r.json();if(c.schema===1&&Array.isArray(c.slots)){
   const seen=new Set();const slots=c.slots.filter(s=>Number.isInteger(s.number)&&s.number>=1&&s.number<=24&&!seen.has(s.number)&&(seen.add(s.number),true)).map(s=>({number:s.number,id:String(s.id||'game').slice(0,40),name:String(s.name||'Future game').slice(0,50),status:s.status==='ready'&&/^https:\/\//.test(s.url||'')?'ready':'future',url:/^https:\/\//.test(s.url||'')?s.url:null,description:String(s.description||'').slice(0,300)}));
   cachedCatalog={schema:1,slots};catalogAt=Date.now();return cachedCatalog;
  }}
 }catch{/* Keep the last valid registry, or the bundled registry, during GitHub outages. */}
 catalogAt=Date.now();return cachedCatalog||FALLBACK_CATALOG;
}
export default {async fetch(request,env){try{
 const url=new URL(request.url);if(url.pathname.startsWith('/api/profile/'))return await VIBE_PROFILES.api(request,env);if(url.pathname.startsWith('/api/'))return await api(request,env);
 if(url.pathname==='/pvp'||url.pathname.startsWith('/pvp/')){const inner=new URL(request.url);inner.pathname=url.pathname.slice(4)||'/';return await PVP_SERVER.fetch(new Request(inner,request),env);}
 if(url.pathname==='/skywars'||url.pathname.startsWith('/skywars/')){
  const inner=new URL(request.url);inner.pathname=url.pathname.slice(8)||'/';
  return await SKYWARS_SERVER.fetch(new Request(inner,request),env);
 }
 const asset=ASSETS[url.pathname==='/'?'/index.html':url.pathname];if(!asset)return new Response('Not found',{status:404});
 return new Response(asset.body,{headers:{'Content-Type':asset.type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'}});
}catch(e){console.error('VibeGame:',e.message);return json({error:e.status?e.message:'The server had a problem. Reconnecting will retry your actions.'},e.status||500);}}};
