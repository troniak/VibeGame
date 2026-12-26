// SkyWars rules around the original Bedwars renderer, controls and bot brain.
// This runs inside that game's closure in the browser and authoritative engine.
let skyState={chests:[],refills:0,nextRefill:90,stormAt:0,lastTeam:0};
let skyLabelAt=-Infinity,skyViewPlanes=null;
function skyScoreboard(){return '<b>SKYWARS</b><div>SOLO FREE-FOR-ALL</div><div class="rule"></div><div>Players left <strong>'+teams.filter(t=>t.alive).length+'/16</strong></div><div>Eliminations <strong>'+kills+'</strong></div><div class="rule"></div><div>One life · No teams</div>';}

// One simulation side per player: every other player is an enemy.
TEAM.splice(0,TEAM.length,...Array.from({length:16},(_,i)=>({name:'Player '+(i+1),color:['#ff7070','#71b8ff','#79e59d','#ffe173','#d59aff','#77e8e0','#ffac78','#fa8bce'][i%8],wool:8+i%4,x:Math.round(Math.sin(i*Math.PI/8)*42),z:Math.round(Math.cos(i*Math.PI/8)*42)})));
BLOCKS[29]={name:'SkyWars loot chest',tile:29,top:5,bottom:5,hard:999};
function skyRadius(){return Math.max(9,65-Math.max(0,elapsed-180)*.16);}
function skyContents(id,tier,round=0){
 const rich=tier==='mid',sword=rich?'diamondSword':(id+round)%3?'stoneSword':'ironSword';
 return [{id:sword,n:1},{id:'wool',n:rich?48:32},{id:'apple',n:rich?3:1},
  {id:rich?'diamondArmor':'ironArmor',n:1},...(rich?[{id:'pearl',n:2},{id:'bow',n:1},{id:'arrow',n:24},{id:'fireball',n:1}]:[{id:'pick',n:1},...((id+round)%2?[{id:'bow',n:1},{id:'arrow',n:12}]:[])])];
}
function skyChest(x,z,tier='outer',team=null){
 const c={id:skyState.chests.length,x:Math.floor(x),y:1,z:Math.floor(z),tier,team};
 c.items=skyContents(c.id,tier,skyState.refills);skyState.chests.push(c);
 setBlock(c.x,1,c.z,29,{map:true,skyChest:c.id});return c;
}
function skyBuildWorld(){
 for(const c of chunks.values())gl.deleteBuffer(c.buffer);world.clear();chunks.clear();npcs=[];generators=[];enderChests=[];
 skyState={chests:[],refills:0,nextRefill:90,stormAt:0,lastTeam:0};
 for(let i=0;i<TEAM.length;i++){
  const t=TEAM[i];island(t.x,t.z,5);teams[i].bedAlive=false;
  const center=basePoint(i,0,-3);teams[i].bed={x:Math.floor(center.x),y:1,z:Math.floor(center.z)};teams[i].bed2={...teams[i].bed};
  for(const side of [-2,0,2]){const p=basePoint(i,side,1);skyChest(p.x,p.z,'home',i);}
  const forge=basePoint(i,0,5);generators.push({kind:'forge',team:i,...forge,y:1.15,t:-1e9,g:-1e9,stock:0});
  const tree=basePoint(i,2,3);for(let y=1;y<4;y++)setBlock(Math.floor(tree.x),y,Math.floor(tree.z),4,{map:true});for(let dx=-1;dx<=1;dx++)for(let dz=-1;dz<=1;dz++)setBlock(Math.floor(tree.x)+dx,4,Math.floor(tree.z)+dz,20,{map:true});
 }
 const outer=[[0,22],[0,-22],[22,0],[-22,0],[-20,-20],[-20,20],[20,-20],[20,20]];
 outer.forEach(([x,z],i)=>{island(x,z,4,i<4?2:6);skyChest(x,z);generators.push({kind:i%2?'diamond':'emerald',x:x+.5,y:1.15,z:z+.5,t:-1e9,stock:0});setBlock(x-2,1,z-2,23,{map:true});setBlock(x+2,1,z+2,18,{map:true});});
 island(0,0,11,2);for(const [x,z]of [[-5,-5],[5,-5],[-5,5],[5,5]])skyChest(x,z,'mid');
 for(const [x,z]of [[-8,0],[8,0],[0,-8],[0,8]]){for(let y=1;y<=4;y++)setBlock(x,y,z,23,{map:true});setBlock(x,5,z,19,{map:true});}
 for(const b of world.values())if([0,1,2,6].includes(b.id))b.skyTerrain=true;
}
function skyNeeds(actor,item){
 const bag=actor===player?inventory:actor.bag,armor=actor===player?upgrades.armor:actor.gearArmor;
 if(item.id==='ironArmor'||item.id==='diamondArmor')return (armor||0)<(item.id==='diamondArmor'?2:1);
 if(ITEMS[item.id]?.sword){const best=Math.max(0,...bag.filter(Boolean).map(s=>ITEMS[s.id]?.sword||0));return ITEMS[item.id].sword>best;}
 const count=bag.reduce((n,s)=>n+(s?.id===item.id?s.n:0),0);
 return count<({wool:128,apple:5,arrow:48,pearl:4,bow:1,pick:1,fireball:2}[item.id]||64);
}
function skyLoot(actor,c){
 if(!actor||actor.hp<=0||actor.respawn>0||!c||Math.hypot(actor.x-c.x-.5,actor.z-c.z-.5)>3.8||Math.abs(actor.y-c.y)>2)return false;
 if(elapsed<(actor.skyLootAt||0))return false;actor.skyLootAt=elapsed+.25;
 const bag=actor===player?inventory:actor.bag;let taken=0;
 for(const item of c.items){if(!item.n||!skyNeeds(actor,item))continue;
  if(item.id==='ironArmor'||item.id==='diamondArmor'){const armor=item.id==='diamondArmor'?2:1;actor.gearArmor=Math.max(actor.gearArmor||0,armor);actor.armor=actor.gearArmor*.14;if(actor===player)upgrades.armor=actor.gearArmor;item.n=0;taken++;}
  else if(ITEMS[item.id]?.sword){bag[0]={id:item.id,n:1};item.n--;taken++;}
  else{const moved=insertStack(bag,item.id,item.n);item.n-=moved;taken+=moved;}
 }
 if(taken){setBlock(c.x,1,c.z,29,{map:true,skyChest:c.id,opened:true});actor.activity='Looting a chest';if(actor===player)renderHUD();feed((actor.humanId?actor.name:actor===player?'You':botName(actor))+' looted '+(c.tier==='mid'?'a center chest.':'a chest.'));}
 return taken>0;
}
function skyTick(dt){
 if(skyState.nextRefill&&elapsed>=skyState.nextRefill){skyState.refills++;for(const c of skyState.chests){c.items=skyContents(c.id,c.tier,skyState.refills);setBlock(c.x,1,c.z,29,{map:true,skyChest:c.id});}skyState.nextRefill=skyState.refills<2?180:0;feed('SkyWars chests refilled! Better loot awaits in the center.');}
 for(const b of bots)if(!b.humanId&&b.hp>0&&b.respawn<=0&&!b.brain.threat){const c=skyState.chests.find(c=>Math.hypot(b.x-c.x-.5,b.z-c.z-.5)<2.3&&c.items.some(i=>i.n&&skyNeeds(b,i)));if(c)skyLoot(b,c);}
 if(elapsed>=180&&elapsed>=skyState.stormAt){skyState.stormAt=elapsed+1;const radius=skyRadius();
  for(const actor of bots)if(actor.hp>0&&actor.respawn<=0&&Math.hypot(actor.x,actor.z)>radius){if(actor.humanId)humanContext(actor,()=>hurtPlayer(3,'was caught outside the sky ring',null));else hurtBot(actor,3,null);}
  if(typeof activeHuman==='undefined'&&player.hp>0&&Math.hypot(player.x,player.z)>radius)hurtPlayer(3,'was caught outside the sky ring');
 }
}
const skyOriginalBuild=buildWorld,skyOriginalReset=reset,skyOriginalBots=updateBots,skyOriginalSelect=selectBotTask,skyOriginalGenerators=updateGenerators,skyOriginalUse=useItem;
buildWorld=skyBuildWorld;
reset=function(){skyLabelAt=-Infinity;skyOriginalReset();EASY.buildTime=0;EASY.stagger=0;for(const t of teams)t.bedAlive=false;bots.forEach((b,i)=>{const team=i+1;Object.assign(b,{team,member:0,...basePoint(team,0,0),y:1,wait:0,path:[],goal:null,task:null,openingDone:false,openingGoal:basePoint(team,0,-1)});b.bag=starterBotBag();b.bag[1]={id:'wool',n:64};b.wallet={iron:0,gold:0,diamond:0,emerald:0};});wallet={iron:0,gold:0,diamond:0,emerald:0};inventory[1]={id:'wool',n:64};bedEvent=true;refreshTeamPersonalities();};
nextBotPurchase=function(){return null;};
updateGenerators=function(dt){for(const g of generators){g.t=-1e9;g.g=-1e9;g.stock=0;}skyOriginalGenerators(dt);};
selectBotTask=function(b,raidsAllowed){
 const original=skyOriginalSelect(b,raidsAllowed);
 if(!b.openingDone||b.brain.order||b.brain.syncPlan||elapsed<b.brain.retreatUntil||original.retreat||botRiskDecision(b).retreat)return original;
 const chests=skyState.chests.filter(c=>c.items.some(i=>i.n&&skyNeeds(b,i))&&(elapsed<180||Math.hypot(c.x,c.z)<skyRadius()-2)).sort((a,c)=>dist(b,a)-dist(b,c));
 if(chests.length){const c=chests[0];return{kind:'loot',goal:{x:c.x+1.5,z:c.z+.5},skyChest:c.id};}
 if(elapsed>=180&&Math.hypot(b.x,b.z)>skyRadius()-4)return{kind:'loot',goal:{x:.5,z:.5}};
 if(['attack','flank','escort','squadCover'].includes(original.kind))return original;
 const enemies=bots.filter(o=>o.team!==b.team&&o.hp>0&&o.respawn<=0);if(typeof activeHuman==='undefined'&&humanLive()&&player.team!==b.team)enemies.push(player);
 enemies.sort((a,c)=>dist(b,a)-dist(b,c));return enemies[0]?{kind:'attack',goal:enemies[0],targetTeam:enemies[0].team}:original;
};
updateBots=function(dt){skyOriginalBots(dt);skyTick(dt);};
useItem=function(){const hit=raycast(eye(),direction(),4.5);if(hit?.block.skyChest!==undefined){if(typeof online!=='undefined'&&online.active)return onlineCommand('use');return skyLoot(player,skyState.chests[hit.block.skyChest]);}return skyOriginalUse();};
function skyPrepareMatch(){for(const t of teams)t.bedAlive=false;for(const b of bots){b.wait=0;b.bag[1]={id:'wool',n:64};b.wallet={iron:0,gold:0,diamond:0,emerald:0};}bedEvent=true;}
finishPlayerLife=function(){playerEliminated=true;clearInput();state='spectating';$('death').classList.add('hidden');$('fallback').classList.add('hidden');$('spectatorBanner').textContent='SPECTATING · You are eliminated · Last player standing wins';$('spectatorBanner').classList.remove('hidden');announce('ELIMINATED\nSpectate or return to the game hall');checkWin();};
const skyHUD=renderHUD;
renderHUD=function(){skyHUD();hudHTML('brand','SKYWARS<small>SOLO · 16 PLAYERS · ONE LIFE</small>');if(typeof online!=='undefined'&&online.active)hudText('onlineConnection','SOLO · '+(online.session?.name||'Player')+' · '+(online.playerCount||1)+' online');};
checkWin=function(){refreshTeams();const alive=teams.map((t,i)=>t.alive?i:null).filter(i=>i!==null);if(alive.length<=1&&state!=='gameover'){openOverlay('death');state='gameover';$('deathTag').textContent=alive[0]===myTeam()?'LAST PLAYER STANDING':'MATCH FINISHED';$('deathTitle').textContent=alive[0]===myTeam()?'You won!':alive.length?'Player '+(alive[0]+1)+' won!':'Draw';$('deathText').textContent='Solo SkyWars · One life · Every player for themselves';$('playAgain').classList.remove('hidden');clearInput();}};
if(typeof paintLobby==='function')paintLobby=function(r){if(r.match){enterOnlineMatch(r);return;}$('lobbyStatus').textContent=(onlineRoom?'Private room '+onlineRoom:'Public')+' · Solo free-for-all · '+r.players.length+' / 16 players';$('lobbyCountdown').textContent=r.launchAt?'Match launches in '+Math.max(0,Math.ceil((r.launchAt-r.now)/1000))+' seconds · starts sooner at 16 players':'Waiting for players';$('lobbyQueue').textContent=r.queued?r.queued+' waiting for the next match.':'Each player has their own island. Empty spots fill with bots.';$('lobbyTeams').innerHTML='';for(let i=0;i<16;i++){const tile=document.createElement('section');tile.className='lobbyTeam skySeat';tile.textContent=r.players[i]?.name||'Bot · open spot';$('lobbyTeams').append(tile);}$('lobbyModeNote').textContent='No teams. Every other player is an opponent.';};
if(typeof applyOnlineSnapshot==='function'){
 const skyApply=applyOnlineSnapshot;
 applyOnlineSnapshot=function(s,ref){const draw=s?.winner===-1;skyApply(draw?{...s,winner:0}:s,ref);if(s?.sky){skyState.nextRefill=s.sky.nextRefill;skyState.refills=s.sky.refills;skyState.radius=s.sky.radius;for(const item of s.sky.chests){const c=skyState.chests[item.id];if(c)c.remaining=item.remaining;}}if(draw){$('deathTag').textContent='NO SURVIVORS';$('deathTitle').textContent='Draw';}};
}
if(typeof onlineAim==='function'){
 const aim=onlineAim;onlineAim=function(dt){aim(dt);if(target?.block.skyChest!==undefined){const c=skyState.chests[target.block.skyChest],n=c?.remaining??c?.items.filter(i=>i.n).length??0;$('targetLabel').textContent=n?'E · Loot chest':'Chest looted · next refill '+(skyState.nextRefill?Math.max(0,Math.ceil(skyState.nextRefill-elapsed))+'s':'finished');}};
}
const skyBridge=bridgeCandidate;bridgeCandidate=function(){if(raycast(eye(),direction(),4.5)?.block.skyChest!==undefined)return null;return skyBridge();};
const skyRender=render;
render=function(){skyRender();const note=$('skywarsInfo');if(note){note.classList.toggle('hidden',!['playing','spectating','chat','death'].includes(state));note.textContent='SOLO SKYWARS · '+(skyState.nextRefill?'Chests refill in '+Math.max(0,Math.ceil(skyState.nextRefill-elapsed))+'s':'Be the last player standing')+(elapsed>=180?' · Sky ring '+Math.round(skyState.radius||skyRadius())+'m':'');}
 for(const c of skyState.chests)if(!skyViewPlanes||boxInView(skyViewPlanes,c.x+.5,1.5,c.z+.5,.7,.7,.7)){drawBox(c.tier==='mid'?18:16,c.x+.4,1.35,c.z-.025,.2,.3,.06);}
 if(elapsed>=180){const r=skyState.radius||skyRadius();for(let i=0;i<32;i++){const a=i*Math.PI/16,x=Math.cos(a)*r,z=Math.sin(a)*r;if(!skyViewPlanes||boxInView(skyViewPlanes,x,3,z,.2,2,.2))drawBox(19,x,1,z,.18,4,.18,0,[1.2,.6,1.5]);}}
};
