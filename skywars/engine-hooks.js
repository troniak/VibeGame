// Compiled into the same closure as the existing game, without eval or a browser.
let activeHuman=null,winner=null,engineTick=0,worldEdits=new Map(),worldRevision=0,trackingWorld=false,randomState=38197;
const originalSetBlock=setBlock,originalHurtBot=hurtBot,originalSelectBotTask=selectBotTask,originalHandleBotMessage=handleBotMessage,originalReviewRecommendation=reviewRecommendation,originalPearlTeleport=applyPearlTeleport;
setBlock=function(x,y,z,id,meta={}){let ok=originalSetBlock(x,y,z,id,meta);if(ok&&trackingWorld)worldEdits.set(key(Math.floor(x),Math.floor(y),Math.floor(z)),{x:Math.floor(x),y:Math.floor(y),z:Math.floor(z),id,...meta,rev:++worldRevision});return ok;};
chatLine=function(author,text,channel='team',team=myTeam(),system=false){let m={author:author==='You'&&activeHuman?activeHuman.name:author,text,channel,team,system,time:elapsed,id:++chatSequence};chatMessages.push(m);if(chatMessages.length>90)chatMessages.shift();};
feed=function(text){chatLine('Match',text,'all',0,true);};
announce=function(){};beep=function(){};damageParticles=function(){};renderHUD=function(){};renderShop=function(){};renderInventory=function(){};renderChest=function(){};
checkWin=function(){refreshTeams();let alive=teams.map((t,i)=>t.alive?i:null).filter(i=>i!==null);if(alive.length===1)winner=alive[0];};
function engineDummy(){player={x:0,y:-100,z:0,hp:0,team:0};inventory=[];wallet={iron:0,gold:0,diamond:0,emerald:0};upgrades=teams[0].upgrades;playerEliminated=true;state='playing';activeHuman=null;}
function humanContext(h,fn){
 let saved={player,inventory,wallet,upgrades,enderStorage,playerEliminated,state,keys,buttons,yaw,pitch,selected,onGround,attackCD,placeCD,jumpBuffer,coyote,bowCharge,mine,mineKey,fallDamageStart,bridgeFloor,bridgeAssist,kills,bedsBroken,respawn,activeChest,activeHuman,bots,lastUserChat,lastChatOrder,conversationBot,conversationAt,chatCoordination,chatCoordinationSerial,recentChatAction,lastChatReleaseAt};
 let p=h.physics;
 activeHuman=h;player=h;inventory=h.bag;wallet=h.wallet;enderStorage=h.vault;upgrades={...teams[h.team].upgrades,armor:h.gearArmor};playerEliminated=h.eliminated;state=h.hp>0?'playing':'death';keys=h.input.keys;buttons=h.input.buttons;yaw=h.input.yaw;pitch=h.input.pitch;selected=h.input.selected;bridgeAssist=h.input.bridgeAssist;
 ({onGround,attackCD,placeCD,jumpBuffer,coyote,bowCharge,mine,mineKey,fallDamageStart,bridgeFloor}=p);kills=h.kills;bedsBroken=h.bedsBroken;respawn=h.respawn;activeChest=h.activeChest||0;
 let talk=h.talk;({lastUserChat,lastChatOrder,conversationBot,conversationAt,chatCoordination,chatCoordinationSerial,recentChatAction,lastChatReleaseAt}=talk);
 bots=bots.filter(b=>b!==h);
 try{return fn();}finally{
  Object.assign(h.physics,{onGround,attackCD,placeCD,jumpBuffer,coyote,bowCharge,mine,mineKey,fallDamageStart,bridgeFloor});Object.assign(h.talk,{lastUserChat,lastChatOrder,conversationBot,conversationAt,chatCoordination,chatCoordinationSerial,recentChatAction,lastChatReleaseAt});
  h.bag=inventory;h.wallet=wallet;h.vault=enderStorage;h.gearArmor=upgrades.armor||0;h.armor=h.gearArmor*.14;h.eliminated=playerEliminated;h.respawn=respawn;h.kills=kills;h.bedsBroken=bedsBroken;h.activeChest=activeChest;
  for(let id of ['sharp','protection','forge','heal'])teams[h.team].upgrades[id]=upgrades[id];
  ({player,inventory,wallet,upgrades,enderStorage,playerEliminated,state,keys,buttons,yaw,pitch,selected,onGround,attackCD,placeCD,jumpBuffer,coyote,bowCharge,mine,mineKey,fallDamageStart,bridgeFloor,bridgeAssist,kills,bedsBroken,respawn,activeChest,activeHuman,bots,lastUserChat,lastChatOrder,conversationBot,conversationAt,chatCoordination,chatCoordinationSerial,recentChatAction,lastChatReleaseAt}=saved);
 }
}
openOverlay=function(name){state=name;clearInput();};
diePlayer=function(reason){
 let h=activeHuman;if(!h||h.hp<=0&&h.respawn>0)return;
 h.pearlLife=(h.pearlLife||0)+1;h.hp=0;emitDeathLoot(h,inventory.filter(slot=>slot&&!ITEMS[slot.id].tool),wallet,null);let tools=inventory.filter(slot=>slot&&ITEMS[slot.id].tool).map(slot=>({...slot}));inventory=Array(36).fill(null);inventory[0]={id:'woodSword',n:1};tools.forEach((s,i)=>inventory[i+2]=s);wallet={iron:0,gold:0,diamond:0,emerald:0};feed(h.name+' '+reason+'.');
 if(teams[h.team].bedAlive)respawn=4;else{respawn=Infinity;playerEliminated=true;}state='death';
};
hurtBot=function(b,amount,source){if(b.humanId){if(b.hp<=0||b.eliminated||source?.team===b.team)return;return humanContext(b,()=>hurtPlayer(amount,'was defeated',source));}return originalHurtBot(b,amount,source);};
function requestHuman(b,proposal=b.brain.order){let id=proposal?.requesterId;return id?(activeHuman?.humanId===id?activeHuman:bots.find(o=>o.humanId===id)):b.brain.commander;}
selectBotTask=function(b,raidsAllowed){let commander=requestHuman(b);return commander?.humanId&&commander.hp>0&&!commander.eliminated?humanContext(commander,()=>originalSelectBotTask(b,raidsAllowed)):originalSelectBotTask(b,raidsAllowed);};
reviewRecommendation=function(b){let commander=requestHuman(b,b.brain.dialogue.pending?.proposal);return commander?.humanId&&commander.hp>0&&!commander.eliminated?humanContext(commander,()=>originalReviewRecommendation(b)):originalReviewRecommendation(b);};
handleBotMessage=function(b,p){let previous=b.brain.order,result=originalHandleBotMessage(b,{...p,requesterId:p.requesterId||activeHuman?.humanId||null});if(activeHuman&&b.brain.order!==previous&&b.brain.order?.requesterId===activeHuman.humanId)b.brain.commander=activeHuman;return result;};
applyPearlTeleport=function(actor,landing,lifeTag){if(!actor||actor.eliminated||actor.hp<=0||actor.respawn>0)return false;return actor.humanId?humanContext(actor,()=>originalPearlTeleport(actor,landing,lifeTag)):originalPearlTeleport(actor,landing,lifeTag);};
withOpinionPlayer=function(d,fn){let h=activeHuman?.humanId===d.requesterId?activeHuman:bots.find(b=>b.humanId===d.requesterId);return h&&h.team===d.team&&h.hp>0&&!h.eliminated&&h.respawn<=0?humanContext(h,fn):null;};
function createOnlineMatch(roster,mode){
 roster=roster.map((p,i)=>({...p,team:i}));
 configureDifficulty(mode);reset();trackingWorld=true;winner=null;engineTick=0;worldRevision=0;worldEdits.clear();
 // All four teams get equal starting bed cover, including Red.
 let bed=teams[0].bed;for(let dx=-1;dx<=1;dx++)for(let dz=-1;dz<=1;dz++)if(!block(bed.x+dx,1,bed.z+dz))setBlock(bed.x+dx,1,bed.z+dz,8,{team:0});setBlock(bed.x,2,bed.z,8,{team:0});
 // The solo engine reserves Red's first spot for its local player.
 let template=bots.find(b=>b.team===1&&b.member===0),extra=cloneGraph(template);Object.assign(extra,{team:0,member:0,brain:newBrain(0),...botSpawn(0,0),y:1,path:[],goal:null,task:null,openingGoal:basePoint(0,-2,0),wait:mode==='easy'?180:0});bots.push(extra);
 for(let row of roster){let b=bots.find(b=>b.team===row.team&&!b.humanId);if(!b)continue;let spawn=basePoint(row.team,0,0);
  Object.assign(b,{humanId:row.id,name:row.name,...spawn,y:1.01,vx:0,vy:0,vz:0,hp:20,lastHurt:-Infinity,invulnerable:2,absorb:0,appleTime:0,bag:Array(36).fill(null),vault:Array(27).fill(null),wallet:{iron:24,gold:4,diamond:0,emerald:0},kills:0,bedsBroken:0,eliminated:false,respawn:0,input:{keys:{},buttons:{},yaw:row.team===1?Math.PI:row.team===2?Math.PI/2:row.team===3?-Math.PI/2:0,pitch:0,selected:0,bridgeAssist:true,ui:'playing'},inputAt:0,ack:0,gearArmor:0,physics:{onGround:false,attackCD:0,placeCD:0,jumpBuffer:0,coyote:0,bowCharge:0,mine:0,mineKey:'',fallDamageStart:1,bridgeFloor:0},talk:{lastUserChat:-Infinity,lastChatOrder:null,conversationBot:null,conversationAt:-Infinity,chatCoordination:null,chatCoordinationSerial:0,recentChatAction:null,lastChatReleaseAt:-Infinity}});b.bag[0]={id:'woodSword',n:1};b.bag[1]={id:'wool',n:64};
 }
 refreshTeamPersonalities();chatMessages=[];chatQueue=[];chatSequence=0;engineDummy();feed('Online match started. '+(mode==='easy'?'Easy mode: bots prepare before leaving base.':'Normal mode: every bot can leave base immediately.'));return this;
}
const INPUT_KEYS=new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','KeyQ','KeyE','Space','ShiftLeft','ShiftRight','ControlLeft','ControlRight']);
// A late release may refer to an earlier point on this player's own walk.
// Accept only recent, grounded footing the server actually visited. No client
// supplied height, arbitrary teleport, hit cancellation or jump rewind is allowed.
function rememberHumanFooting(h){
 const trail=h.motionTrail??=[],previous=trail.at(-1);
 if(previous&&Math.hypot(previous.x-h.x,previous.y-h.y,previous.z-h.z)<.00001&&previous.ground===h.physics.onGround&&previous.hurt===h.lastHurt&&previous.teleport===(h.teleportSerial||0)&&previous.life===(h.pearlLife||0))trail.pop();
 trail.push({at:elapsed,x:h.x,y:h.y,z:h.z,ground:h.physics.onGround,vy:h.vy,hurt:h.lastHurt,teleport:h.teleportSerial||0,life:h.pearlLife||0});
 while(trail.length>64||trail.length&&elapsed-trail[0].at>.75)trail.shift();
}
function brakeHuman(h,stop){
 if(!stop||!Number.isSafeInteger(stop.id)||stop.id<=0||stop.id<=(h.stopAck||0))return;
 h.stopAck=stop.id;h.stopAccepted=false;
 const walking=k=>!!(((k.KeyW||k.ArrowUp?1:0)-(k.KeyS||k.ArrowDown?1:0))||((k.KeyD||k.ArrowRight?1:0)-(k.KeyA||k.ArrowLeft?1:0)));
 const armed=h.brakeArmed;h.brakeArmed=false;
 if(!armed||walking(h.input.keys)||h.input.keys.Space||h.hp<=0||h.eliminated||h.vy>.1||Math.hypot(h.vx||0,h.vz||0)>.05||![stop.x,stop.y,stop.z].every(Number.isFinite)||Math.hypot(stop.x-h.x,stop.z-h.z)>4.5)return;
 const trail=h.motionTrail||[];
 let best=null,error=.19;
 for(let i=trail.length-1;i>=0;i--){const p=trail[i];
  if(elapsed-p.at>.75||!p.ground||Math.abs(stop.y-p.y)>.12||p.hurt!==h.lastHurt||p.teleport!==(h.teleportSerial||0)||p.life!==(h.pearlLife||0))continue;
  // Never rewind across a real jump, respawn, teleport or combat impulse.
  if(trail.slice(i).some(q=>q.vy>1||q.hurt!==p.hurt||q.teleport!==p.teleport||q.life!==p.life||collides(q.x,q.y,q.z)))continue;
  const d=Math.hypot(p.x-stop.x,p.z-stop.z);if(d<error){best=p;error=d;}
 }
 if(!best||!supported(stop.x,best.y,stop.z)||collides(stop.x,best.y,stop.z))return;
 Object.assign(h,{x:stop.x,y:best.y,z:stop.z,vx:0,vy:0,vz:0});
 Object.assign(h.physics,{onGround:true,fallDamageStart:best.y,bridgeFloor:Math.floor(best.y-.01)-1});
 h.stopAccepted=true;h.motionTrail=[];rememberHumanFooting(h);
}

function acceptInput(id,raw={},actions=[]){let h=bots.find(b=>b.humanId===id);if(!h)return;
 let number=(v,lo,hi,fallback)=>Number.isFinite(v)?clamp(v,lo,hi):fallback;
 if(raw.inputSeq===undefined||Number.isSafeInteger(raw.inputSeq)&&raw.inputSeq>=0&&raw.inputSeq>=(h.inputSerial||0)){
 h.input={keys:Object.fromEntries(Object.entries(raw.keys||{}).filter(([k,v])=>INPUT_KEYS.has(k)&&v===true)),buttons:{0:raw.buttons?.[0]===true,2:raw.buttons?.[2]===true},yaw:number(raw.yaw,-1e6,1e6,h.input.yaw),pitch:number(raw.pitch,-1.54,1.54,0),selected:Math.floor(number(raw.selected,0,9,0)),bridgeAssist:raw.bridgeAssist!==false,ui:['playing','chat','inventory','shop','chest','pause','death','spectating','gameover'].includes(raw.ui)?raw.ui:'playing'};h.inputAt=elapsed;if(Number.isSafeInteger(raw.inputSeq))h.inputSerial=raw.inputSeq;if(((h.input.keys.KeyW||h.input.keys.ArrowUp?1:0)-(h.input.keys.KeyS||h.input.keys.ArrowDown?1:0))||((h.input.keys.KeyD||h.input.keys.ArrowRight?1:0)-(h.input.keys.KeyA||h.input.keys.ArrowLeft?1:0)))h.brakeArmed=true;brakeHuman(h,raw.stop);
 }
 for(let a of actions.slice(0,40)){if(!Number.isSafeInteger(a.id)||a.id<=h.ack||a.id>h.ack+100)continue;h.ack=a.id;if(h.eliminated&&a.type!=='chat'||h.hp<=0&&a.type!=='chat')continue;
  humanContext(h,()=>{
   let validIndex=Number.isInteger(a.index)&&a.index>=0&&a.index<36,near=nearestChest(),merchant=npcs.find(n=>dist(h,n)<5&&Math.abs(h.y-n.y)<3);
   if(a.type==='jump')jumpBuffer=.14;
   else if(a.type==='attack'){let previous=keys.KeyQ;keys={...keys,KeyQ:true};performAttack(1/120);keys.KeyQ=previous;}
   else if(a.type==='use')useItem();
   else if(a.type==='release'){keys={...keys,KeyE:false};buttons={...buttons,2:false};releaseUse();}
   else if(a.type==='buy'&&merchant){let entry=Object.values(CATALOG).flat().find(e=>e[0]===a.item);if(entry){let [item,n,cost,currency]=entry,isUpgrade=['sharp','protection','forge','heal'].includes(item);if(merchant.kind!==(isUpgrade?'upgrades':'items'))return;if(item==='protection')cost=2*(upgrades.protection+1);if(item==='forge')cost=2*(upgrades.forge+1);buy(item,n,cost,currency);h.message=$('shopStatus').textContent;}}
   else if(a.type==='drop'&&validIndex)dropInventorySlot(a.index,a.wholeStack===true);
   else if(a.type==='dropResource'&&Object.hasOwn(wallet,a.resource))dropPlayerResource(a.resource,a.wholeStack===true);
   else if(a.type==='swap'&&validIndex&&Number.isInteger(a.to)&&a.to>=0&&a.to<36){[inventory[a.index],inventory[a.to]]=[inventory[a.to],inventory[a.index]];}
   else if(near&&['store','take','storeResource'].includes(a.type)){state='chest';if(a.type==='store'&&validIndex)storeInventory(a.index,a.one===true);if(a.type==='take'&&Number.isInteger(a.index)&&a.index>=0&&a.index<27)takeStored(a.index,a.one===true);if(a.type==='storeResource'&&Object.hasOwn(wallet,a.resource))storeResource(a.resource,a.one===true);}
   else if(a.type==='chat')submitChat(String(a.text||''),a.channel==='all'?'all':'team');
  });
 }
}
function stepMatch(dt){
 if(winner!==null)return;elapsed+=dt;engineTick++;
 for(let h of bots.filter(b=>b.humanId)){
  h.age+=dt;h.facing=Math.PI+h.input.yaw;h.sneaking=!!(h.input.keys.ControlLeft||h.input.keys.ControlRight);if(h.input.ui==='playing'&&Object.keys(h.input.keys).some(k=>['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(k)))h.anim=(h.anim||0)+dt*12;h.invulnerable=Math.max(0,h.invulnerable-dt);if(h.appleTime>0){h.appleTime-=dt;if(h.appleTime<=0)h.absorb=0;}
  if(h.hp<=0){if(!teams[h.team].bedAlive){h.eliminated=true;h.respawn=Infinity;}else if(Number.isFinite(h.respawn)){h.respawn-=dt;if(h.respawn<=0){let p=basePoint(h.team,(h.member-1.5)*1.5,4);Object.assign(h,{...p,y:1.01,vx:0,vy:0,vz:0,hp:20,lastHurt:elapsed,absorb:0,invulnerable:3,eliminated:false});h.physics.onGround=false;insertStack(h.bag,'wool',16);}}continue;}
  humanContext(h,()=>{
   attackCD=Math.max(0,attackCD-dt);placeCD=Math.max(0,placeCD-dt);if(elapsed-h.lastHurt>=EASY.regenDelay)h.hp=Math.min(20,h.hp+dt*EASY.regenRate);if(upgrades.heal&&dist(h,TEAM[h.team])<8)h.hp=Math.min(20,h.hp+dt*.7);
   if(elapsed-h.inputAt>1||h.input.ui!=='playing'){keys={};buttons={};}
   movePlayer(dt);if(h.hp>0){performAttack(dt);if(held()?.id==='bow'&&useHeld())bowCharge=Math.min(1,bowCharge+dt);if(useHeld())useItem();updateChatCoordination();}
  });
  rememberHumanFooting(h);
 }
 engineDummy();updateGenerators(dt);updateBots(dt);updateProjectiles(dt);updateTeamCoordination();updateBotFriendships();updateChat();
 if(!bedEvent&&elapsed>=EASY.bedTime){bedEvent=true;for(let i=0;i<4;i++)if(teams[i].bedAlive)breakBed(i,'Sudden death');}checkWin();
}
function disconnectHuman(id){let h=bots.find(b=>b.humanId===id);if(!h)return;feed(h.name+' left. A bot is taking over their spot.');delete h.humanId;delete h.input;delete h.physics;delete h.talk;delete h.ack;h.brain=newBrain(h.member);h.path=[];h.task=null;h.think=0;h.openingDone=true;if(h.hp>0)h.hp=Math.min(h.hp,EASY.botHealth);refreshTeamPersonalities();}
function snapshotFor(id,cursor={}){let since=Number.isSafeInteger(cursor.worldVersion)&&cursor.worldVersion>=0&&cursor.worldVersion<=worldRevision?cursor.worldVersion:-1,chatAfter=Number.isSafeInteger(cursor.chatId)&&cursor.chatId>=0?cursor.chatId:-1;let h=bots.find(b=>b.humanId===id);if(!h)return null;return{tick:engineTick,elapsed,bedEvent,winner,ack:h.ack,players:bots.filter(b=>b.humanId).length,teams:teams.map((t,i)=>({name:t.name,color:t.color,x:t.x,z:t.z,bed:t.bed,bed2:t.bed2,bedAlive:t.bedAlive,alive:t.alive,upgrades:t.upgrades})),you:{inputSeq:h.inputSerial||0,stopAck:h.stopAck||0,stopAccepted:h.stopAccepted||false,humanId:h.humanId,teleportSerial:h.teleportSerial||0,team:h.team,x:h.x,y:h.y,z:h.z,vx:h.vx,vy:h.vy,vz:h.vz,hp:h.hp,lastHurt:h.lastHurt,absorb:h.absorb,onGround:h.physics.onGround,respawn:Number.isFinite(h.respawn)?h.respawn:1e9,eliminated:h.eliminated,bag:h.bag,wallet:h.wallet,vault:h.vault,armor:h.gearArmor,kills:h.kills,bedsBroken:h.bedsBroken,message:h.message||''},actors:bots.map(b=>({team:b.team,member:b.member,humanId:b.humanId||null,name:b.humanId?b.name:botName(b),x:b.x,y:b.y,z:b.z,hp:b.hp,respawn:Number.isFinite(b.respawn)?b.respawn:1e9,gearArmor:b.gearArmor,facing:b.facing,jumping:b.humanId?!b.physics.onGround:!!b.jump?.airborne,jumpVY:b.humanId?b.vy||0:b.jump?.vy||0,sprinting:b.sprinting||false,lookOffset:b.lookOffset||0,attack:b.motion?.attack||0,anim:b.anim||0,flash:b.flash||0,sneaking:b.sneaking||false,crouchTime:b.crouchTime||0,personality:b.brain.personality,activity:b.humanId?'Player':b.activity,sword:botSword(b)})),worldVersion:worldRevision,world:[...worldEdits.values()].filter(c=>since<0||c.rev>since),drops:drops.slice(-220).map(d=>({x:d.x,y:d.y,z:d.z,id:d.id,n:d.n,life:d.life})),projectiles:projectiles.map(p=>({kind:p.kind,x:p.x,y:p.y,z:p.z,life:p.life})),explosives:explosives.map(p=>({x:p.x,y:p.y,z:p.z,fuse:p.fuse})),chat:chatMessages.filter(m=>m.id>chatAfter&&(m.system||m.channel==='all'||m.team===h.team))};}
function exportMatch(){return encodeGraph({config:{...EASY},teams,bots,npcs,drops,generators,projectiles,explosives,elapsed,bedEvent,chatMessages,chatQueue,nextAmbientChat,chatSequence,nextAlertChat,winner,engineTick,worldEdits,worldRevision,randomState});}
function importMatch(encoded){let s=decodeGraph(encoded);Object.assign(EASY,s.config);({teams,bots,npcs,drops,generators,projectiles,explosives,elapsed,bedEvent,chatMessages,chatQueue,nextAmbientChat,chatSequence,nextAlertChat,winner,engineTick,worldEdits,randomState}=s);worldRevision=Number.isSafeInteger(s.worldRevision)?s.worldRevision:0;for(const c of worldEdits.values()){if(!Number.isSafeInteger(c.rev))c.rev=++worldRevision;worldRevision=Math.max(worldRevision,c.rev);}trackingWorld=false;for(let c of worldEdits.values())originalSetBlock(c.x,c.y,c.z,c.id,c);trackingWorld=true;engineDummy();refreshTeamPersonalities();}
reset();engineDummy();
return {create:createOnlineMatch,input:acceptInput,step:stepMatch,snapshot:snapshotFor,save:exportMatch,load:importMatch,disconnect:disconnectHuman,get winner(){return winner},get elapsed(){return elapsed},inspect(){return{bots,teams,world,worldEdits,config:EASY,projectiles,explosives,npcs}},test:{setClock:v=>elapsed=v,setBlock,hurtBot,selectBotTask,botCount,botSword,skyLoot,skyRadius,skyTick,botJumpState,botMotion,botClutchStats,botBlockClutchPlan,botClutchPlacement,collides}};
