import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {Script} from 'node:vm';
const root=path.dirname(fileURLToPath(import.meta.url)),sky=path.join(root,'../skywars');
export function buildPvp(){
 const skyRuntime=readFileSync(path.join(sky,'variant-runtime.js'),'utf8'),runtime=readFileSync(path.join(root,'variant-runtime.js'),'utf8');
 function adapt(s){
  if(!s.includes(skyRuntime))throw Error('SkyWars runtime boundary changed');
  return s.replace(skyRuntime,runtime).replaceAll('skyScoreboard','pvpScoreboard').replaceAll('skyState','pvpState').replaceAll('skyLabelAt','pvpLabelAt').replaceAll('skyViewPlanes','pvpViewPlanes').replaceAll('skyTerrain','pvpTerrain');
 }
 let html=adapt(readFileSync(path.join(sky,'generated/game.html'),'utf8'));
 html=html.replaceAll('/skywars/','/pvp/').replaceAll('data-game="skywars"','data-game="pvp"').replaceAll('SkyWars','Arena PvP').replaceAll('SKYWARS_WORD_BRAIN','PVP_WORD_BRAIN').replaceAll('SKYWARS','ARENA PVP').replaceAll('skywarsInfo','pvpInfo').replaceAll('HOME ISLAND','SPAWN PAD').replaceAll('Loot chests, then head to mid','Find cover and watch all sides');
 html=html.replaceAll('SOLO ARENA PVP','ARENA PVP').replaceAll('b.team+8','TEAM[b.team].wool').replaceAll('bot.team+8','TEAM[bot.team].wool');
 html=html.replace("onlineMode=$('difficulty').value==='easy'?'easy':'normal';","onlineMode=$('difficulty').value==='duos'?'duos':'singles';$('pvpMode').value=onlineMode;");
 html=html.replace("if(q.get('mode')==='easy')$('difficulty').value='easy';","if(q.get('mode')==='duos')$('difficulty').value='duos';");
 html=html.replace("onlineMode==='easy'?'Easy mode: enemy bots have the 3-minute preparation timer.':'Normal mode: every bot can leave its base from the start.'","onlineMode==='duos'?'Duos: ten teams of two. Choose your duo after joining.':'Singles: twenty independent fighters.'");
 html=html.replace("onlineMode==='easy'?'Easy':'Normal'","onlineMode==='duos'?'Duos':'Singles'");
 html=html.replace("announce('ARENA PVP\\nLast player standing wins')","announce('ARENA PVP\\n'+(pvpMode==='duos'?'Last duo standing wins':'Last player standing wins'))");
 html=html.replace("'SPECTATING · You are eliminated · Last player standing wins'","pvpMode==='duos'?'SPECTATING · Your duo can still win':'SPECTATING · You are eliminated'");
 html=html.replace("'Invite link copied. Friends join the same solo match as opponents.'","'Invite link copied. Choose the same mode; Duos partners can pick the same duo.'").replace("'Share this page’s address to join the same solo queue.'","'Share this page’s address and choose the same mode.'");
 html=html.replace('<option value="normal">Arena PvP Solo · 16 players · one life</option>','<option value="singles">Singles · 20 players</option><option value="duos">Duos · 10 teams of two</option>');
 html=html.replace('<h1>SKY<span>WARS</span></h1>','<h1>ARENA <span>PVP</span></h1>');
 html=html.replace('Loot your island, bridge through the void, and fight for the center. Sixteen players. Solo free-for-all. One life each. Last player standing wins. Play online with friends and Bedwars bots.','Twenty fighters. One life. Choose Singles or Duos, enter the arena, and be the last player or duo standing. Online friends and Bedwars bots share the same match.');
 html=html.replace('Each player starts alone on their own island. Every other player is an opponent. Empty spots fill with bots.','Twenty players per match. Choose Singles or Duos; bots fill open spots after 30 seconds. Extra players get separate matches.');
 html=html.replace(/<div id="instructions" class="hidden subtitle">[\s\S]*?<\/div>/,'<div id="instructions" class="hidden subtitle">Arena PvP has twenty fighters and one life each. Singles is free-for-all; Duos has ten teams of two with friendly fire off. Everyone starts with an iron sword, bow, arrows, iron armor, two golden apples and an ender pearl. WASD or arrows move, mouse looks, Shift sprints, Ctrl sneaks, Space jumps, Q or left-click attacks, E or right-click uses your selected item, and 1–9 / 0 select ten hotbar slots. The arena stays protected. Choose the same duo as your friend in the waiting room. Full groups of twenty start immediately; after thirty seconds bots fill empty spots. Overflow starts separate matches. Last player or duo standing wins and returns to the hall. Singles players can return early; active duo players stay until elimination or match end.</div>');
 html=html.replaceAll('16 queued players','20 queued players').replaceAll('Building the sky islands…','Preparing the arena…').replaceAll('SKY ISLANDS · 4v4v4v4 · EASY','ARENA PVP · 20 FIGHTERS').replaceAll('SKY ISLANDS · 4v4v4v4','ARENA PVP · SINGLES OR DUOS').replaceAll('Place / use / loot chest / draw bow','Use selected item / draw bow');
 html=html.replace('ARENA PVP · LOOT · BRIDGE · SURVIVE','ARENA PVP · 20 FIGHTERS · ONE LIFE');
 html=html.replace('<input id="onlineName"','<label for="pvpMode">Mode</label><select id="pvpMode" aria-label="PvP mode"><option value="singles">Singles · 20 fighters</option><option value="duos">Duos · 10 teams of two</option></select><input id="onlineName"');
 html=html.replace('<label for="onlineName">Your name</label><label for="pvpMode">Mode</label>','<label for="pvpMode">Mode</label>').replace('</select><input id="onlineName"','</select><label for="onlineName">Your name</label><input id="onlineName"');
 html=html.replace("$('onlineButton').onclick=showOnlineLobby;","$('pvpMode').onchange=()=>{$('difficulty').value=$('pvpMode').value;showOnlineLobby();};$('onlineButton').onclick=showOnlineLobby;");
 // The variant chooses its mode before joining; hall entry never silently chooses Singles.
 html=html.replace("if(q.get('autojoin')==='1')joinOnline();","if(q.get('autojoin')==='1'&&q.get('mode'))joinOnline();");
 html=html.replace("playerEliminated?bots.find(b=>b.hp>0&&b.respawn<=0)","playerEliminated?bots.filter(b=>b.hp>0&&b.respawn<=0).sort((a,b)=>(b.team===myTeam())-(a.team===myTeam()))[0]");
 html=html.replace('if(distance>51)return','if(distance>16)return').replace("b.humanId?'Player':b.activity","b.humanId?'Online player':pvpMode==='duos'&&b.team===myTeam()?'Your teammate':'Opponent'");
 html=html.replace('</style>','#bridgeHint{display:none!important}</style>').replaceAll('Arrows/WASD move · E use · Q mine','Arrows/WASD move · E use · Q attack');
 html=html.replaceAll('target&&(!target.block.map||target.block.pvpTerrain)','target&&!target.block.map');
 new Script(html.split('<script>')[1].split('</script>')[0],{filename:'pvp-game.js'});
 let engine=adapt(readFileSync(path.join(sky,'generated/engine.mjs'),'utf8'));
 engine=engine.replace('roster=roster.map((p,i)=>({...p,team:i}));','roster=roster.map((p,i)=>({...p,team:Number.isInteger(p.team)?p.team:mode===\'duos\'?Math.floor(i/2):i}));');
 engine=engine.replace('let spawn=basePoint(row.team,0,0)','let spawn=pvpSpawn(row.team,b.member)');
 engine=engine.replace('skyPrepareMatch();','pvpPrepareMatch();');
 engine=engine.replace(/return\{sky:\{[\s\S]*?\},tick:engineTick,elapsed/,"return{pvp:{mode:pvpMode},tick:engineTick,elapsed");
 engine=engine.replace('pvpState=s.pvpState||pvpState;','pvpState=s.pvpState||pvpState;pvpMode=pvpState.mode||\'singles\';pvpTeams(pvpMode);pvpGenerators();');
 engine=engine.replaceAll('b.team+8','TEAM[b.team].wool').replaceAll('bot.team+8','TEAM[bot.team].wool');
 // Test hooks expose the actual arena spawn and objective adapter.
 engine=engine.replace(',skyLoot,skyRadius,skyTick','');
 engine=engine.replace('test:{setClock:', 'test:{pvpSpawn,pvpMode:()=>pvpMode,setClock:');
 mkdirSync(path.join(root,'generated'),{recursive:true});writeFileSync(path.join(root,'generated/game.html'),html);writeFileSync(path.join(root,'generated/engine.mjs'),engine);
 const core=engine.replace('export function createEngine','function createEngine').replace(/export \{createEngine\};?\s*$/,'');
 const profiles=readFileSync(path.join(root,'../profiles/server.js'),'utf8').replace('export const','const');
 const worker=readFileSync(path.join(root,'worker.js'),'utf8').replace(/^export async function api/gm,'async function api').replace('export default {','return {api,');
 const bundle='const PVP_SERVER=(()=>{\n'+profiles+'\n'+core+'\nconst GAME_HTML='+JSON.stringify(html)+';\n'+worker+'\n})();\n';
 writeFileSync(path.join(root,'generated/worker.mjs'),bundle+'\nexport default PVP_SERVER;\n');return bundle;
}
