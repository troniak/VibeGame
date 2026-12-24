// One-life arena rules around the shared Bedwars movement, combat and bot brains.
let pvpMode='singles',pvpState={mode:'singles',chests:[]},pvpLabelAt=-Infinity,pvpViewPlanes=null;
const PVP_COLORS=['#ff777c','#78bdff','#8beba8','#ffe77c','#cb9cff','#78e8e1','#ffb477','#f7a0d5','#bada77','#a5b7ff'];
function pvpTeams(mode){const n=mode==='duos'?10:20;TEAM.splice(0,TEAM.length,...Array.from({length:n},(_,i)=>({name:(mode==='duos'?'Duo ':'Fighter ')+(i+1),color:PVP_COLORS[i%10],wool:8+i%4,x:Math.round(Math.sin(i*Math.PI*2/n)*24),z:Math.round(Math.cos(i*Math.PI*2/n)*24)})));}
function pvpSpawn(team,member=0){const n=pvpMode==='duos'?10:20,a=team*Math.PI*2/n,side=pvpMode==='duos'?(member?1:-1)*.8:0;return{x:Math.sin(a)*24+Math.cos(a)*side+.5,z:Math.cos(a)*24-Math.sin(a)*side+.5};}
function pvpKit(size=36){const bag=Array(size).fill(null);bag[0]={id:'ironSword',n:1};bag[1]={id:'bow',n:1};bag[2]={id:'apple',n:2};bag[3]={id:'pearl',n:1};bag[10]={id:'arrow',n:32};return bag;}
const pvpConfigure=configureDifficulty;
configureDifficulty=function(mode){pvpMode=mode==='duos'?'duos':'singles';pvpState.mode=pvpMode;pvpConfigure('normal');pvpTeams(pvpMode);};
pvpTeams(pvpMode);
let pvpBuildingWorld=false;const pvpSetBlock=setBlock;
setBlock=function(x,y,z,id,meta={}){if(!pvpBuildingWorld)return false;return pvpSetBlock(x,y,z,id,meta);};
function pvpGenerators(){generators=TEAM.map((t,team)=>({kind:'forge',team,...pvpSpawn(team,0),y:1.15,t:-1e9,g:-1e9,stock:0}));}
function pvpBuildWorld(){
 pvpBuildingWorld=true;
 for(const c of chunks.values())gl.deleteBuffer(c.buffer);world.clear();chunks.clear();npcs=[];generators=[];enderChests=[];
 for(let x=-31;x<=31;x++)for(let z=-31;z<=31;z++){
  const edge=Math.max(Math.abs(x),Math.abs(z)),center=Math.abs(x)<=5&&Math.abs(z)<=5;
  setBlock(x,0,z,center?2:edge>=30?23:(Math.floor(x/4)+Math.floor(z/4))%2?6:2,{map:true});
  if(edge===31)for(let y=1;y<=5;y++)setBlock(x,y,z,y===4?19:23,{map:true});
 }
 for(let i=0;i<20;i++){const a=i*Math.PI/10,x=Math.round(Math.sin(a)*24),z=Math.round(Math.cos(a)*24);for(let dx=-1;dx<=1;dx++)for(let dz=-1;dz<=1;dz++)setBlock(x+dx,0,z+dz,8+i%4,{map:true});}
 for(let i=0;i<8;i++){const a=i*Math.PI/4,x=Math.round(Math.sin(a)*13),z=Math.round(Math.cos(a)*13);for(let y=1;y<=3;y++)setBlock(x,y,z,23,{map:true});setBlock(x,4,z,19,{map:true});for(const d of [-1,1])setBlock(x+d,1,z,2,{map:true});}
 for(const [x,z]of [[-5,-5],[5,-5],[-5,5],[5,5]]){setBlock(x,1,z,18,{map:true});setBlock(x,2,z,23,{map:true});}
 pvpGenerators();pvpBuildingWorld=false;
}
const pvpReset=reset,pvpOriginalSelect=selectBotTask;
buildWorld=pvpBuildWorld;
reset=function(){
 pvpLabelAt=-Infinity;pvpReset();pvpState={mode:pvpMode,chests:[]};EASY.buildTime=0;EASY.stagger=0;EASY.botHealth=20;bedEvent=true;
 for(const t of teams){t.bedAlive=false;t.bed={x:t.x,y:1,z:t.z};t.bed2={...t.bed};}
 const template=bots[0];bots=Array.from({length:19},(_,i)=>{const seat=i+1,team=pvpMode==='duos'?Math.floor(seat/2):seat,member=pvpMode==='duos'?seat%2:0;return{...template,brain:newBrain(seat%4),team,member,...pvpSpawn(team,member),y:1,vx:0,vy:0,vz:0,hp:20,armor:.14,gearArmor:1,bag:pvpKit(18),wallet:{iron:0,gold:0,diamond:0,emerald:0},vault:Array(27).fill(null),spent:{iron:0,gold:0,diamond:0,emerald:0},path:[],goal:null,task:null,think:0,wait:0,respawn:0,openingDone:true,openingGoal:pvpSpawn(team,member),damage:EASY.botDamage,lastEnemy:null,targetTeam:team===0?1:0,activity:'Finding an opponent'};});
 Object.assign(player,{...pvpSpawn(0,0),y:1.01,hp:20});inventory=pvpKit();wallet={iron:0,gold:0,diamond:0,emerald:0};upgrades.armor=1;teams[0].upgrades={sharp:0,protection:0,forge:0,heal:0};refreshTeamPersonalities();chatMessages=[];chatQueue=[];chatSequence=0;$('chatLog').innerHTML='';$('feed').innerHTML='';feed('Arena PvP · '+(pvpMode==='duos'?'10 duos':'20 independent fighters')+' · One life');feed('Use cover, watch your health, and be the last '+(pvpMode==='duos'?'duo':'player')+' standing.');renderHUD();
};
function pvpPrepareMatch(){pvpState.mode=pvpMode;for(const t of teams)t.bedAlive=false;for(const b of bots){b.wait=0;b.hp=20;b.bag=pvpKit(b.humanId?36:18);b.gearArmor=1;b.armor=.14;b.wallet={iron:0,gold:0,diamond:0,emerald:0};}bedEvent=true;}
nextBotPurchase=function(){return null;};
updateGenerators=function(){};
selectBotTask=function(b,raidsAllowed){
 const original=pvpOriginalSelect(b,raidsAllowed);if(b.brain.order||original.retreat||botRiskDecision(b).retreat)return original;
 const enemies=bots.filter(o=>o!==b&&o.team!==b.team&&o.hp>0&&o.respawn<=0);if(humanLive()&&player.team!==b.team&&!enemies.includes(player))enemies.push(player);
 enemies.sort((a,c)=>dist(b,a)-dist(b,c));return enemies[0]?{kind:'attack',goal:enemies[0],targetTeam:enemies[0].team}:original;
};
function pvpScoreboard(){const alive=bots.filter(b=>b.hp>0&&b.respawn<=0).length+(humanLive()?1:0);return '<b>ARENA PVP</b><div>'+(pvpMode==='duos'?'DUOS · 10 TEAMS':'SINGLES · FREE-FOR-ALL')+'</div><div class="rule"></div><div>Players left <strong>'+alive+'/20</strong></div>'+(pvpMode==='duos'?'<div>Duos left <strong>'+teams.filter(t=>t.alive).length+'/10</strong></div>':'')+'<div>Eliminations <strong>'+kills+'</strong></div><div class="rule"></div><div>One life · Last '+(pvpMode==='duos'?'duo':'player')+' standing</div>';}
finishPlayerLife=function(){playerEliminated=true;clearInput();state='spectating';$('death').classList.add('hidden');$('fallback').classList.add('hidden');$('spectatorBanner').textContent=pvpMode==='duos'?'SPECTATING · Your duo can still win':'SPECTATING · You are eliminated';$('spectatorBanner').classList.remove('hidden');announce('ELIMINATED\n'+(pvpMode==='duos'?'Your duo can still win':'Spectate or return to the hall'));checkWin();};
const pvpHUD=renderHUD;
renderHUD=function(){pvpHUD();hudHTML('brand','ARENA PVP<small>'+(pvpMode==='duos'?'DUOS · 10 TEAMS':'SINGLES · FREE-FOR-ALL')+' · 20 PLAYERS · ONE LIFE</small>');};
checkWin=function(){refreshTeams();const alive=teams.map((t,i)=>t.alive?i:null).filter(i=>i!==null);if(alive.length<=1&&state!=='gameover'){openOverlay('death');state='gameover';$('deathTag').textContent=alive[0]===myTeam()?'LAST '+(pvpMode==='duos'?'DUO':'PLAYER')+' STANDING':'MATCH FINISHED';$('deathTitle').textContent=alive[0]===myTeam()?'VICTORY!':alive.length?TEAM[alive[0]].name+' won!':'Draw';$('deathText').textContent='One life · Last '+(pvpMode==='duos'?'duo':'player')+' standing';$('playAgain').classList.remove('hidden');clearInput();}};
if(typeof canLeaveToHall==='function')canLeaveToHall=function(){return !online.active||pvpMode==='singles'||playerEliminated||state==='gameover';};
if(typeof paintLobby==='function')paintLobby=function(r){
 if(r.match){enterOnlineMatch(r);return;}pvpMode=onlineMode;const me=r.players.find(p=>p.id===online.session?.id);
 $('lobbyStatus').textContent=(onlineRoom?'Private room '+onlineRoom:'Public')+' · '+(pvpMode==='duos'?'Duos':'Singles')+' · '+r.players.length+' / 20 players';
 $('lobbyCountdown').textContent=r.launchAt?'Match launches in '+Math.max(0,Math.ceil((r.launchAt-r.now)/1000))+' seconds · starts sooner at 20 players':'Waiting for players';
 $('lobbyQueue').textContent=r.queued?r.queued+' waiting for a separate overflow match.':'Full groups of 20 start immediately. After 30 seconds, bots fill empty spots.';
 $('lobbyModeNote').textContent=pvpMode==='duos'?'Choose the same duo as your friend. Friendly fire is off. Last duo standing wins.':'Every other player is an opponent. Last player standing wins.';
 $('pvpMode').disabled=!!online.session;$('lobbyTeams').replaceChildren();
 for(let t=0;t<(pvpMode==='duos'?10:20);t++){const card=document.createElement('section');card.className='lobbyTeam'+(me?.team===t?' selected':'');card.style.setProperty('--team-color',TEAM[t].color);const title=document.createElement('h3');title.textContent=pvpMode==='duos'?'Duo '+(t+1):'Seat '+(t+1);card.append(title);const members=r.players.filter(p=>p.team===t),list=document.createElement('ul');for(let i=0;i<(pvpMode==='duos'?2:1);i++){const li=document.createElement('li');li.textContent=members[i]?members[i].name+(members[i].id===me?.id?' (you)':''):'Bot · open spot';list.append(li);}card.append(list);if(pvpMode==='duos'){const button=document.createElement('button');button.textContent=me?.team===t?'Your duo':'Join duo';button.disabled=!me||me.team===t||members.length>=2;button.onclick=()=>chooseOnlineTeam(t);card.append(button);}$('lobbyTeams').append(card);}
};
if(typeof applyOnlineSnapshot==='function'){
 const apply=applyOnlineSnapshot;applyOnlineSnapshot=function(s,ref){if(s?.pvp){pvpMode=s.pvp.mode;pvpState.mode=pvpMode;}const draw=s?.winner===-1;apply(draw?{...s,winner:0}:s,ref);if(s)onlineNotice((pvpMode==='duos'?'DUOS':'SINGLES')+' · '+s.players+' online · '+(20-s.players)+' bots');if(s?.you?.eliminated&&s.winner===null)$('spectatorBanner').textContent=pvpMode==='duos'&&s.teams[s.you.team].alive?'SPECTATING · Your duo can still win':'SPECTATING · You are eliminated';if(Number.isInteger(s?.winner)&&s.winner>=0&&pvpMode==='singles'){const name=s.actors.find(a=>a.team===s.winner&&a.hp>0)?.name||TEAM[s.winner].name;$('deathTag').textContent='LAST PLAYER STANDING';$('deathTitle').textContent=s.winner===s.you.team?'VICTORY!':name+' won!';}if(draw){$('deathTag').textContent='NO SURVIVORS';$('deathTitle').textContent='Draw';}};
}
if(typeof refreshHallExit==='function'){const old=refreshHallExit;refreshHallExit=function(){old();if(!canLeaveToHall())$('hallExitReason').textContent='Your duo match is still active. Return after you are eliminated or the match ends.';};}

const pvpRender=render;render=function(){pvpRender();const note=$('pvpInfo');if(note){note.classList.toggle('hidden',!['playing','chat','spectating','death'].includes(state));note.textContent=(pvpMode==='duos'?'DUOS · TEN TEAMS':'SINGLES · FREE-FOR-ALL')+' · ONE LIFE · LAST STANDING WINS';}};
