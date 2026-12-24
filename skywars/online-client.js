// The server owns matches. Clients predict movement and render shared snapshots.
const ONLINE_URL='https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site';
let lobbyTimer=null,onlinePollAt=0,onlineMode='normal',onlineRoom='',onlineAck=0,onlineErrors=0,onlineLastSnapshot=0,onlinePredicted=new Map(),onlineBridgeCD=0,onlineCorrection={x:0,y:0,z:0},onlineCorrectionTotal={x:0,y:0,z:0};

let onlineJumpState=null,onlineSafePose=null;
let onlineMotion={moving:false,changed:false,seq:0,stopId:0,stop:null},onlineForcedMotionUntil=0;
function onlineWalkSignature(){return state==='playing'?((keys.KeyW||keys.ArrowUp?1:0)-(keys.KeyS||keys.ArrowDown?1:0))+':'+((keys.KeyD||keys.ArrowRight?1:0)-(keys.KeyA||keys.ArrowLeft?1:0)):'0:0';}
function onlineWalking(){return onlineWalkSignature()!=='0:0';}
function onlineTrackMotion(){
 const signature=onlineWalkSignature(),moving=signature!=='0:0';
 if(signature!==onlineMotion.signature){
  onlineMotion.changed=true;
  if(!moving&&onlineMotion.moving){
   onlineCorrection.x=onlineCorrection.z=0;
   onlineMotion.stop=onGround&&player.hp>0&&Math.hypot(player.vx||0,player.vz||0)<.05&&!keys.Space?{id:++onlineMotion.stopId,x:player.x,y:player.y,z:player.z}:null;
  }else onlineMotion.stop=null;
  onlineMotion.moving=moving;onlineMotion.signature=signature;
 }
 if(keys.Space||performance.now()<onlineForcedMotionUntil)onlineMotion.stop=null;
}

function onlineJumpCorrection(h,dy){
 const regular=()=>Math.abs(dy)>.35?dy:0,j=onlineJumpState;
 if(!j)return regular();const age=performance.now()-j.at;
 if(h.lastHurt>player.lastHurt||age>1600){onlineJumpState=null;return regular();}
 if(!h.onGround)j.serverAir=true;
 if(onGround&&h.onGround&&(j.serverAir||age>1100)){onlineJumpState=null;return regular();}
 return 0;
}
// Sweep corrections as well as ordinary movement; never skip through a block.
function onlineMoveCorrection(axis,delta){
 if(!Number.isFinite(delta))return 0;
 const amount=clamp(delta,-1,1),steps=Math.max(1,Math.ceil(Math.abs(amount)/.1)),step=amount/steps;let moved=0;
 for(let i=0;i<steps;i++){const p={x:player.x,y:player.y,z:player.z};p[axis]+=step;if(collides(p.x,p.y,p.z))break;
  // Network smoothing must never spend the last bit of footing on a bridge.
  if(axis!=='y'&&onGround&&player.vy<=0&&performance.now()>=onlineForcedMotionUntil&&supported(player.x,player.y,player.z)&&!supported(p.x,p.y,p.z))break;player[axis]+=step;moved+=step;}
 onlineCorrectionTotal[axis]+=moved;return moved;
}
function onlineRecoverCollision(h){
 if(player.hp<=0||playerEliminated)return false;
 if(!collides(player.x,player.y,player.z)){onlineSafePose={x:player.x,y:player.y,z:player.z};return false;}
 const free=p=>p&&Number.isFinite(p.x+p.y+p.z)&&!collides(p.x,p.y,p.z);
 let safe=free(h)?h:free(onlineSafePose)?onlineSafePose:null;
 // Only needed when both the current prediction and saved point were built over.
 if(!safe&&h)for(const dy of [0,1,2]){for(const [dx,dz]of [[0,0],[.5,0],[-.5,0],[0,.5],[0,-.5],[1,0],[-1,0],[0,1],[0,-1]]){const p={x:h.x+dx,y:h.y+dy,z:h.z+dz};if(free(p)){safe=p;break;}}if(safe)break;}
 if(!safe)return false;
 for(const axis of ['x','y','z']){onlineCorrectionTotal[axis]+=safe[axis]-player[axis];player[axis]=safe[axis];}
 player.vx=player.vz=0;onGround=supported(player.x,player.y,player.z);player.vy=onGround?0:h?.vy||0;fallDamageStart=player.y;bridgeFloor=Math.floor(player.y-.01)-1;onlineCorrection={x:0,y:0,z:0};onlineJumpState=null;onlineSafePose={x:player.x,y:player.y,z:player.z};return true;
}
const onlineMovePlayer=movePlayer;
movePlayer=function(dt){const wantsJump=keys.Space||jumpBuffer>0,vy=player.vy;onlineMovePlayer(dt);if(online.active&&wantsJump&&vy<=0&&player.vy>7){onlineJumpState={at:performance.now(),serverAir:false};onlineCorrection.y=0;}};

function onlineCommand(type,data={}){if(!online.active)return false;online.actions.push({id:++online.seq,type,...data});if(online.actions.length>60)online.actions.shift();onlinePollAt=0;return true;}
function onlineNotice(text){$('onlineConnection').textContent=text;$('onlineConnection').classList.remove('hidden');}
async function onlineAPI(path,data={}){
 let controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
 try{let response=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',...(online.session?{'Authorization':'Bearer '+online.session.token}:{})},body:JSON.stringify(data),cache:'no-store',signal:controller.signal});let body=await response.json();if(!response.ok)throw Error(body.error||'Could not connect to the game server.');return body;}finally{clearTimeout(timer);}
}
function showOnlineLobby(){
 if(location.protocol==='file:'){location.href=ONLINE_URL+'/?online=1&mode='+$('difficulty').value;return;}
 const roomParam=new URLSearchParams(location.search).get('room')||'';onlineRoom=/^[A-Z2-9]{6}$/.test(roomParam)&&roomParam!=='PUBLIC'?roomParam:'';
 onlineMode=$('difficulty').value==='easy'?'easy':'normal';
 clearInput();document.exitPointerLock?.();state='lobby';started=false;
 ['menu','pause','shop','inventory','chest','chat','death','hud'].forEach(id=>$(id).classList.add('hidden'));$('lobby').classList.remove('hidden');
 $('lobbyModeNote').textContent=onlineMode==='easy'?'Easy mode: enemy bots have the 3-minute preparation timer.':'Normal mode: every bot can leave its base from the start.';
 $('lobbyCountdown').textContent='';$('lobbyTeams').innerHTML='';$('lobbyStatus').textContent='Choose a name, then join the '+(onlineMode==='easy'?'Easy':'Normal')+' lobby.';
 $('onlineJoin').disabled=false;try{$('onlineName').value=window.VibeProfile?.profile?.username||localStorage.getItem('bedwars-name')||'Player';}catch{}
}
async function joinOnline(){
 if(online.busy)return;online.busy=true;$('onlineJoin').disabled=true;$('lobbyStatus').textContent='Joining the shared lobby…';
 try{let r=await onlineAPI('join',{name:$('onlineName').value,mode:onlineMode,room:onlineRoom});online.session=r.session;try{localStorage.setItem('bedwars-name',r.session.name);}catch{}online.active=false;online.match=null;online.actions=[];online.seq=0;onlineAck=0;paintLobby(r);clearInterval(lobbyTimer);lobbyTimer=setInterval(pollLobby,800);}catch(e){$('lobbyStatus').textContent=e.message;$('onlineJoin').disabled=false;}finally{online.busy=false;}
}
async function pollLobby(){if(!online.session||online.active||online.busy)return;online.busy=true;try{let r=await onlineAPI('lobby');if(r.match){await enterOnlineMatch(r);return;}paintLobby(r);}catch(e){$('lobbyStatus').textContent=e.message;}finally{online.busy=false;}}
function paintLobby(r){
 if(r.match){enterOnlineMatch(r);return;}
 let me=r.players.find(p=>p.id===online.session?.id),waiting=r.players.length;
 $('lobbyStatus').textContent=(onlineRoom?'Private room '+onlineRoom:'Public')+' · '+(onlineMode==='easy'?'Easy':'Normal')+' queue · '+waiting+' / 16 players · You are '+(me?TEAM[me.team].name:'in the next group');
 $('lobbyCountdown').textContent=r.launchAt?'Match launches in '+Math.max(0,Math.ceil((r.launchAt-r.now)/1000))+' seconds · starts sooner at 16 players':'Waiting for someone to join';
 $('lobbyQueue').textContent=r.queued?'There are '+r.queued+' more players waiting for the following match.':'16 players start immediately. After 30 seconds, bots fill any empty spots. Choose the same color to team up.';
 $('lobbyTeams').innerHTML='';
 TEAM.forEach((team,i)=>{let card=document.createElement('section');card.className='lobbyTeam'+(me?.team===i?' selected':'');card.style.setProperty('--team-color',team.color);let title=document.createElement('h3');title.textContent=team.name;card.append(title);let list=document.createElement('ul'),members=r.players.filter(p=>p.team===i);for(let j=0;j<4;j++){let li=document.createElement('li');li.textContent=members[j]?members[j].name+(members[j].id===me?.id?' (you)':''):'Bot · open spot';if(!members[j])li.className='botSlot';list.append(li);}card.append(list);let button=document.createElement('button');button.textContent=me?.team===i?'Your team':members.length>=4?'Team full':'Join '+team.name;button.disabled=!me||me.team===i||members.length>=4;button.onclick=()=>chooseOnlineTeam(i);card.append(button);$('lobbyTeams').append(card);});
}
async function chooseOnlineTeam(team){if(online.busy)return;online.busy=true;try{let r=await onlineAPI('team',{team});if(r.match)enterOnlineMatch(r);else paintLobby(r);}catch(e){$('lobbyStatus').textContent=e.message;}finally{online.busy=false;}}
async function enterOnlineMatch(r){
 if(online.match===r.match.id&&online.active)return;
 onlineJumpState=null;onlineSafePose=null;onlineMotion={moving:false,changed:false,seq:0,stopId:0,stop:null};onlineForcedMotionUntil=0;online.inputSeq=0;online.controls={inFlight:0,dirty:false};clearInterval(lobbyTimer);lobbyTimer=null;configureDifficulty(r.match.mode);reset();online.active=true;online.match=r.match.id;online.actions=[];online.seq=0;onlineAck=0;online.chatId=0;online.worldVersion=0;online.worldKeys=new Set();onlineLastSnapshot=0;online.serverPlayer=null;onlineErrors=0;
 started=true;state='playing';lockFailed=true;player.team=r.match.team;yaw=player.team===1?Math.PI:player.team===2?Math.PI/2:player.team===3?-Math.PI/2:0;pitch=0;online.lastApplied=false;onlinePollAt=0;onlinePredicted.clear();onlineBridgeCD=0;onlineCorrection={x:0,y:0,z:0};onlineCorrectionTotal={x:0,y:0,z:0};chatMessages=[];$('chatLog').innerHTML='';$('feed').innerHTML='';
 ['lobby','menu','pause','shop','inventory','chest','chat','death'].forEach(id=>$(id).classList.add('hidden'));$('hud').classList.remove('hidden');$('fallback').classList.remove('hidden');$('fallback').textContent='Match started! Click here to capture the mouse, or move over the game to look.';
 $('brand').querySelector('small').textContent='ONLINE · '+TEAM[player.team].name.toUpperCase()+' · '+r.match.mode.toUpperCase();
 if(r.snapshot)applyOnlineSnapshot(r.snapshot);announce(TEAM[player.team].name.toUpperCase()+' TEAM\n'+(r.match.mode==='easy'?'Easy · 3-minute build phase':'Normal · all teams active'));onlineNotice('Online · connecting to the match');
}
function applyOnlineSnapshot(s,reference=null){
 if(!s||s.tick<onlineLastSnapshot)return;onlineLastSnapshot=s.tick;online.lastReply=performance.now();onlineErrors=0;elapsed=s.elapsed;bedEvent=s.bedEvent;
 let previouslyAlive=player.hp>0,wasEliminated=playerEliminated,oldTeam=player.team;
 teams=s.teams.map(t=>({...t,coordination:{plan:null},chatMemory:{facts:[],events:[]}}));
 let h=s.you;if(!h)return;
 online.serverPlayer=h;player.team=h.team;$('chatInput').placeholder=TEAM[h.team].name+' 2, any ideas?';if(ITEMS.wool.block!==TEAM[h.team].wool){ITEMS.wool.block=TEAM[h.team].wool;ITEMS.wool.name=TEAM[h.team].name+' wool';delete icons.wool;hudCache={};}
 // Compare against the pose when this request was sent, not newer predicted movement.
 const anchor=reference||player,dx=h.x-anchor.x-(onlineCorrectionTotal.x-(anchor.cx??onlineCorrectionTotal.x)),dy=h.y-anchor.y-(onlineCorrectionTotal.y-(anchor.cy??onlineCorrectionTotal.y)),dz=h.z-anchor.z-(onlineCorrectionTotal.z-(anchor.cz??onlineCorrectionTotal.z));
 const motionStale=h.inputSeq!==undefined&&h.inputSeq<onlineMotion.seq;
 const teleport=!previouslyAlive||h.hp<=0||(!motionStale&&Math.hypot(dx,dz)>4)||oldTeam!==h.team||!online.lastApplied||online.pearlTeleportSerial!==(h.teleportSerial||0);
 online.pearlTeleportSerial=h.teleportSerial||0;
 online.lastApplied=true;
 if(teleport){onlineJumpState=null;onlineMotion.stop=null;player.x=h.x;player.y=h.y;player.z=h.z;player.vx=h.vx||0;player.vy=h.vy||0;player.vz=h.vz||0;onGround=h.onGround;fallDamageStart=h.y;bridgeFloor=Math.floor(h.y-.01)-1;onlineCorrection={x:0,y:0,z:0};onlineCorrectionTotal={x:0,y:0,z:0};}
 else{
  onlineTrackMotion();
  const hit=h.lastHurt>player.lastHurt,currentInput=h.inputSeq===undefined||h.inputSeq>=onlineMotion.seq;
  // Old walking replies cannot restart a stopped player or undo a newer turn.
  const correctWalking=currentInput&&(onlineWalking()||!onGround||hit||performance.now()<onlineForcedMotionUntil);
  onlineCorrection.x=correctWalking&&Math.abs(dx)>.025?dx:0;onlineCorrection.z=correctWalking&&Math.abs(dz)>.025?dz:0;
  const stop=onlineMotion.stop;
  if(stop&&h.stopAck>=stop.id&&!stop.resolved){
   stop.resolved=true;
   // A rejected brake still resyncs once to a clear authoritative footing; it
   // must not leave the client stationary while the server stands elsewhere.
   if(!h.stopAccepted&&h.onGround&&supported(h.x,h.y,h.z)&&!collides(h.x,h.y,h.z)&&Math.hypot(h.x-player.x,h.z-player.z)<4){
    for(const axis of ['x','z']){onlineCorrectionTotal[axis]+=h[axis]-player[axis];player[axis]=h[axis];}
   }
  }
  onlineCorrection.y=onlineJumpCorrection(h,dy);
  // A fresh hit must still apply authoritative knockback immediately.
  if(h.lastHurt>player.lastHurt){onlineForcedMotionUntil=performance.now()+650;onlineMotion.stop=null;onlineCorrection.x=dx;onlineCorrection.z=dz;player.vx=h.vx||0;player.vy=h.vy||0;player.vz=h.vz||0;}
 }

 player.hp=h.hp;player.absorb=h.absorb;player.lastHurt=h.lastHurt;playerEliminated=h.eliminated;respawn=h.respawn;wallet=h.wallet;inventory=h.bag;enderStorage=h.vault;upgrades={...teams[h.team].upgrades,armor:h.armor};kills=h.kills||0;bedsBroken=h.bedsBroken||0;
 onlineAck=s.ack||onlineAck;online.actions=online.actions.filter(a=>a.id>onlineAck);
 const previousActors=new Map(bots.map(b=>[b.humanId||b.team+':'+b.member,b]));
 bots=s.actors.filter(a=>a.humanId!==online.session.id).map(a=>{
  const old=previousActors.get(a.humanId||a.team+':'+a.member),blend=old&&old.hp>0&&a.hp>0&&Math.hypot(old.x-a.x,old.y-a.y,old.z-a.z)<6;
  const span=s.elapsed-(old?.netTime??s.elapsed),moving=blend&&span>.001&&span<1;
  let vx=moving?(a.x-old.netX)/span:0,vy=moving?(a.y-old.netY)/span:0,vz=moving?(a.z-old.netZ)/span:0;
  if(a.jumping&&Number.isFinite(a.jumpVY))vy=a.jumpVY;else if(a.jumping===false&&Math.abs(a.y-1)<.06)vy=0;
  const speed=Math.hypot(vx,vy,vz);if(speed>12){const scale=12/speed;vx*=scale;vy*=scale;vz*=scale;}
  return {...a,netX:a.x,netY:a.y,netZ:a.z,netFacing:a.facing,netLookOffset:a.lookOffset||0,netJumping:a.jumping||false,netTime:s.elapsed,netAge:0,netVX:vx,netVY:vy,netVZ:vz,x:blend?old.x:a.x,y:blend?old.y:a.y,z:blend?old.z:a.z,facing:blend?old.facing:a.facing,lookOffset:blend?(old.lookOffset||0):(a.lookOffset||0),brain:{personality:a.personality||'balanced',mood:'ready',order:null,squad:null},bag:[{id:a.sword||'woodSword',n:1}],wallet:{iron:0,gold:0,diamond:0,emerald:0},vault:[],lastHurt:-Infinity};
 });
 online.worldVersion=s.worldVersion??0;
 let confirmed=new Set(s.world.filter(c=>c.id!==null).map(c=>key(c.x,c.y,c.z)));for(let [k,p] of onlinePredicted){if(confirmed.has(k))onlinePredicted.delete(k);else if(performance.now()-p.at>450){setBlock(p.x,p.y,p.z,null);onlinePredicted.delete(k);}}
 for(let c of s.world){let existing=block(c.x,c.y,c.z);if(c.id===null){if(existing)setBlock(c.x,c.y,c.z,null);}else if(!existing||existing.id!==c.id||existing.team!==c.team)setBlock(c.x,c.y,c.z,c.id,c);}
 onlineRecoverCollision(h);
 drops=s.drops.map(d=>({...d}));projectiles=s.projectiles.map(p=>({...p}));explosives=s.explosives.map(p=>({...p}));
 for(let m of s.chat)if(m.id>online.chatId){online.chatId=m.id;chatLine(m.author,m.text,m.channel,m.team,m.system);}
 if(h.message){$('shopStatus').textContent=h.message;$('chestStatus').textContent=h.message;}
 if(h.hp<=0&&!s.winner){if(h.eliminated){state='spectating';['death','chat','shop','inventory','chest'].forEach(id=>$(id).classList.add('hidden'));$('spectatorBanner').textContent='SPECTATING '+TEAM[h.team].name.toUpperCase()+' · Your team can still win';}else{openOverlay('death');$('deathTag').textContent='YOUR BED IS STILL SAFE';$('deathTitle').textContent='You died!';$('deathText').textContent='Respawning in '+Math.max(1,Math.ceil(h.respawn))+'…';$('playAgain').classList.add('hidden');}}
 else if((!previouslyAlive||wasEliminated)&&h.hp>0){state='playing';playerEliminated=false;$('death').classList.add('hidden');$('fallback').classList.remove('hidden');}
 if(s.winner!==null&&s.winner!==undefined){openOverlay('death');state='gameover';$('deathTag').textContent=TEAM[s.winner].name.toUpperCase()+' TEAM WINS';$('deathTitle').textContent=s.winner===h.team?'VICTORY!':'Match complete';$('deathText').textContent='Match finished! Returning to the game hall…';$('playAgain').classList.add('hidden');if(!online.returnTimer)online.returnTimer=setTimeout(returnToOnlineLobby,5000);}
 refreshHallExit();if(state==='chest')renderChest();if(state==='inventory')renderInventory();renderHUD();onlineNotice('ONLINE · '+TEAM[h.team].name+' team · '+s.players+' players');
}
function onlineFrame(dt){
 if(!online.active)return;
 onlineTrackMotion();
 if(!onlineWalking()&&onGround&&performance.now()>=onlineForcedMotionUntil)onlineCorrection.x=onlineCorrection.z=0;
 onlineBridgeCD=Math.max(0,onlineBridgeCD-dt);
 if(state==='playing'&&useHeld()&&onlineBridgeCD<=0&&held()?.id==='wool'&&held().n>0){let p=bridgeCandidate();if(p){setBlock(p.x,p.y,p.z,TEAM[myTeam()].wool,{team:myTeam()});onlinePredicted.set(key(p.x,p.y,p.z),{...p,at:performance.now()});onlineBridgeCD=.1;}}
 const blend=1-Math.exp(-12*dt);
 // Brief, bounded visual prediction avoids stopping at every network sample.
 // Gameplay and hit checks still use the server's authoritative positions.
 for(const b of bots)if(Number.isFinite(b.netX)){
  b.netAge=(b.netAge||0)+dt;const ahead=Math.min(b.netAge,.2);
  let px=b.netX+(b.netVX||0)*ahead,pz=b.netZ+(b.netVZ||0)*ahead,py=b.netY+(b.netVY||0)*ahead-(b.netJumping?11*ahead*ahead:0);
  if(b.netJumping&&b.netY>=.99&&py<1&&block(px,0,pz))py=1;
  b.x+=(px-b.x)*blend;b.y+=(py-b.y)*blend;b.z+=(pz-b.z)*blend;
  let turn=(b.netFacing-b.facing+Math.PI*3)%(Math.PI*2)-Math.PI;b.facing+=turn*blend;b.lookOffset+=((b.netLookOffset||0)-(b.lookOffset||0))*blend;
 }
 if((state==='playing'||state==='chat')&&player.hp>0&&!playerEliminated){
  const steps=Math.max(1,Math.ceil(dt*120));for(let i=0;i<steps;i++){
   const step=dt/steps,before={x:player.x,y:player.y,z:player.z};movePlayer(step);
   const t=1-Math.exp(-12*step),x=onlineCorrection.x*t,y=onlineCorrection.y*t,z=onlineCorrection.z*t;
   onlineCorrection.x-=onlineMoveCorrection('x',x);
   onlineCorrection.z-=onlineMoveCorrection('z',z);
   onlineCorrection.y-=onlineMoveCorrection('y',y);
   if(!Number.isFinite(player.x+player.y+player.z))Object.assign(player,before);
  }
 }

 if(player.hp>0&&!playerEliminated)onlineRecoverCollision(online.serverPlayer);
 swing=Math.max(0,swing-dt);announcement-=dt;if(announcement<=0)$('announce').textContent='';
 if(state==='playing')onlineAim(dt);if(performance.now()>=onlinePollAt&&!online.busy)pollOnlineMatch();
 if(online.lastReply&&performance.now()-online.lastReply>3500)onlineNotice('Reconnecting… Your position will resync when connected.');
}
function onlineAim(dt){
 let e=eye(),d=direction();target=raycast(e,d,5);let ent=rayEntity(e,d,5);let label=ent&&(!target||ent.distance<target.distance)?ent.entity.kind?'E · '+(ent.entity.kind==='items'?'Item shop':'Team upgrades'):botName(ent.entity)+' · '+Math.ceil(ent.entity.hp)+' HP':target?target.block.ender!==undefined?'E · your private ender chest':BLOCKS[target.block.id].name:'';
 $('targetLabel').textContent=label;$('targetLabel').classList.toggle('hidden',!label);
 if(attackHeld()&&target&&!target.block.map&&target.block.bed!==myTeam()){let k=key(target.x,target.y,target.z);if(mineKey!==k){mine=0;mineKey=k;}mine+=dt/mineTime(target.block,held()?.id);$('mineBar').style.display='block';$('mineFill').style.width=clamp(mine*100,0,100)+'%';swing=.1;}else{mine=0;$('mineBar').style.display='none';}
}
async function pollOnlineMatch(){
 if(online.busy||!online.active)return;online.busy=true;onlinePollAt=performance.now()+65;
 const match=online.match,reference={x:player.x,y:player.y,z:player.z,cx:onlineCorrectionTotal.x,cy:onlineCorrectionTotal.y,cz:onlineCorrectionTotal.z};
 let input=onlineInputPacket();
 try{let r=await onlineAPI('play',{match,input,actions:online.actions.slice(0,40),worldVersion:online.worldVersion,chatId:online.chatId});if(online.match!==match||!online.active)return;if(r.snapshot)applyOnlineSnapshot(r.snapshot,reference);else if(r.lobby)returnToOnlineLobby();}catch(e){onlineErrors++;onlineNotice(onlineErrors>3?'Connection interrupted · reconnecting…':e.message);onlinePollAt=performance.now()+Math.min(3000,onlineErrors*400);}finally{online.busy=false;}
}
function canLeaveToHall(){return !online.active||playerEliminated||state==='gameover';}
function refreshHallExit(){
 const allowed=canLeaveToHall();$('returnHallPause').disabled=!allowed;$('hallExitReason').textContent=allowed?'Return to the public or private hall you came from.':'Your team match is still active. Return after you are eliminated or the match ends.';
 $('restart').disabled=online.active;
}
async function leaveToHall(){refreshHallExit();if(!canLeaveToHall())return;try{if(online.session)await onlineAPI('return');returnToOnlineLobby();}catch(e){$('hallExitReason').textContent=e.message;$('lobbyStatus').textContent=e.message;}}
function gameHallReturn(){
 const home='https://vibegame-skygarden-lobby.hzhou8.chatgpt.site';
 const input=new URLSearchParams(location.search).get('return');
 try{const u=new URL(input);if(u.origin===home&&u.pathname==='/'){u.searchParams.set('resume','1');return u.href;}}catch{}
 return home+'/?room='+encodeURIComponent(onlineRoom||'PUBLIC')+'&resume=1';
}
async function returnToOnlineLobby(){
 if(online.session)fetch('/api/leave',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+online.session.token},body:'{}',keepalive:true}).catch(()=>{});
 online.active=false;if(online.returnTimer)clearTimeout(online.returnTimer);online.returnTimer=null;location.assign(gameHallReturn());
}
async function leaveOnline(){
 clearInterval(lobbyTimer);lobbyTimer=null;if(online.returnTimer)clearTimeout(online.returnTimer);online.returnTimer=null;
 if(online.session){try{await onlineAPI('leave');}catch{}}
 online.active=false;online.session=null;online.match=null;online.busy=false;clearInput();state='menu';started=false;$('lobby').classList.add('hidden');$('onlineConnection').classList.add('hidden');['pause','death','hud','chat','shop','inventory','chest'].forEach(id=>$(id).classList.add('hidden'));$('menu').classList.remove('hidden');
}

function onlineInputPacket(){onlineTrackMotion();const live=state==='playing',inputSeq=online.inputSeq=(online.inputSeq||0)+1;if(onlineMotion.changed){onlineMotion.seq=inputSeq;onlineMotion.changed=false;}return{inputSeq,stop:onlineMotion.stop,keys:live?{...keys}:{},buttons:live?{...buttons}:{},yaw,pitch,selected,bridgeAssist,ui:state};}
// Key transitions must not wait for an older snapshot's round trip. Two bounded
// urgent requests cover ordinary transitions; one reserved release request cannot
// queue behind those older requests. Input serials reject reordered data.
async function onlineUrgentInput(){
 if(!online.active||!online.session)return;const controls=online.controls??={inFlight:0,dirty:false};
 const braking=controls.inFlight>=2&&!onlineWalking()&&!controls.braking;
 if(controls.inFlight>=2&&!braking){controls.dirty=true;return;}if(braking)controls.braking=true;controls.inFlight++;controls.dirty=false;
 const match=online.match,reference={x:player.x,y:player.y,z:player.z,cx:onlineCorrectionTotal.x,cy:onlineCorrectionTotal.y,cz:onlineCorrectionTotal.z};onlinePollAt=performance.now()+65;
 try{const r=await onlineAPI('play',{match,input:onlineInputPacket(),actions:online.actions.slice(0,40),worldVersion:online.worldVersion,chatId:online.chatId});if(online.active&&online.match===match&&r.snapshot)applyOnlineSnapshot(r.snapshot,reference);}catch{onlinePollAt=0;}finally{controls.inFlight--;if(braking)controls.braking=false;if(controls.dirty&&online.active&&online.match===match)void onlineUrgentInput();}
}
const ONLINE_MOTION_KEYS=new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','ShiftLeft','ShiftRight','ControlLeft','ControlRight']);
window.addEventListener('keydown',e=>{if(online.active&&state==='playing'&&!e.repeat&&ONLINE_MOTION_KEYS.has(e.code))void onlineUrgentInput();});
window.addEventListener('keyup',e=>{if(online.active&&ONLINE_MOTION_KEYS.has(e.code))void onlineUrgentInput();});
window.addEventListener('blur',()=>{if(online.active)void onlineUrgentInput();});

// UI actions become validated requests; the server determines costs and outcomes.
const soloBuy=buy,soloDrop=dropInventorySlot,soloDropResource=dropPlayerResource,soloStore=storeInventory,soloStoreResource=storeResource,soloTake=takeStored,soloSubmitChat=submitChat,soloUse=useItem,soloAttack=performAttack,soloRelease=releaseUse,soloDie=diePlayer;
buy=function(id,n,cost,currency){if(online.active){onlineCommand('buy',{item:id});$('shopStatus').textContent='Purchasing…';return;}return soloBuy(id,n,cost,currency);};
dropInventorySlot=function(index,wholeStack=false){if(online.active)return onlineCommand('drop',{index,wholeStack});return soloDrop(index,wholeStack);};
dropPlayerResource=function(resource,wholeStack=false){if(online.active)return onlineCommand('dropResource',{resource,wholeStack});return soloDropResource(resource,wholeStack);};
storeInventory=function(index,one=false){if(online.active)return onlineCommand('store',{index,one});return soloStore(index,one);};
storeResource=function(resource,one=false){if(online.active)return onlineCommand('storeResource',{resource,one});return soloStoreResource(resource,one);};
takeStored=function(index,one=false){if(online.active)return onlineCommand('take',{index,one});return soloTake(index,one);};
submitChat=function(text,channel='team'){if(online.active){let clean=cleanChat(text);if(!clean){$('chatStatus').textContent='Keep messages friendly and clean.';return false;}return onlineCommand('chat',{text:clean,channel});}return soloSubmitChat(text,channel);};
useItem=function(){if(!online.active)return soloUse();if(state!=='playing')return;let e=eye(),d=direction(),hit=raycast(e,d,5),ent=rayEntity(e,d,5);if(hit?.block.ender!==undefined&&(!ent||hit.distance<ent.distance)){openChest(hit.block.ender);return;}if(ent?.entity.kind&&(!hit||ent.distance<hit.distance)){openShop(ent.entity.kind);return;}onlineCommand('use');};
performAttack=function(dt){if(online.active){onlineCommand('attack');return;}return soloAttack(dt);};
releaseUse=function(){if(online.active){onlineCommand('release');return;}return soloRelease();};
diePlayer=function(reason){if(online.active)return;return soloDie(reason);};
$('onlineButton').onclick=showOnlineLobby;$('onlineJoin').onclick=joinOnline;$('onlineBack').onclick=leaveToHall;$('returnHallQueue').onclick=leaveToHall;$('returnHallPause').onclick=leaveToHall;setInterval(refreshHallExit,500);refreshHallExit();
$('onlineCopy').onclick=async()=>{try{let url=new URL(location.href);url.search='?online=1&mode='+onlineMode;if(onlineRoom)url.searchParams.set('room',onlineRoom);const back=new URLSearchParams(location.search).get('return');if(back)url.searchParams.set('return',gameHallReturn());url.hash='';await navigator.clipboard.writeText(url.href);$('lobbyStatus').textContent='Invite link copied. Friends can choose your team in the lobby.';}catch{$('lobbyStatus').textContent='Share this page’s address. Pick the same mode and team to join together.';}};
window.addEventListener('keydown',e=>{if(online.active&&state==='playing'&&e.code==='Space'&&!e.repeat)onlineCommand('jump');});
window.addEventListener('beforeunload',()=>{if(online.session)fetch('/api/leave',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+online.session.token},body:'{}',keepalive:true}).catch(()=>{});});
// A shared link opens the lobby directly, while the Desktop file retains Solo.
setTimeout(()=>{let q=new URLSearchParams(location.search);if(q.get('online')==='1'){if(q.get('mode')==='easy')$('difficulty').value='easy';showOnlineLobby();if(q.get('name')&&!window.VibeProfile?.profile)$('onlineName').value=q.get('name').slice(0,20);if(q.get('autojoin')==='1')joinOnline();}},0);
