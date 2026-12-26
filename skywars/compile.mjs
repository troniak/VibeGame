import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=path.dirname(fileURLToPath(import.meta.url));
const hash=s=>createHash('sha256').update(s).digest('hex');
// Cloudflare may append request-specific challenge markup to the public HTML.
// Keep the game source stable and do not copy another host's challenge into SkyWars.
function gameSource(html){return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,script=>script.includes('__CF$cv$params')?'':script);}
export async function syncBedwars(){
 const meta=JSON.parse(readFileSync(path.join(root,'upstream.json'),'utf8'));
 const response=await fetch(meta.url,{cache:'no-store',signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error('Bedwars source is unavailable: '+response.status);
 const html=gameSource(await response.text());if(!html.includes('function updateBots(')||!html.includes('// ONLINE CLIENT BEGIN'))throw Error('Unexpected Bedwars source');
 writeFileSync(path.join(root,'bedwars-source.html.gz'),gzipSync(html));writeFileSync(path.join(root,'foundation.html'),html);meta.sha256=hash(html);writeFileSync(path.join(root,'upstream.json'),JSON.stringify(meta,null,2)+'\n');return html;
}
export async function buildSkywars(){
 const meta=JSON.parse(readFileSync(path.join(root,'upstream.json'),'utf8')),cache=path.join(root,'bedwars-source.html.gz');
 const pinned=path.join(root,'foundation.html');
 let source;if(existsSync(pinned))source=readFileSync(pinned,'utf8');else if(existsSync(cache))source=gunzipSync(readFileSync(cache)).toString();else{const r=await fetch(meta.url,{signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error('Cannot fetch Bedwars foundation');source=gameSource(await r.text());}
 if(hash(source)!==meta.sha256)throw Error('The published Bedwars bots changed. Run node skywars/sync-bedwars.mjs, then rebuild and test SkyWars.');
 // Share the maintained movement transport without changing the pinned bots.
 const client=readFileSync(path.join(root,'online-client.js'),'utf8');
 source=source.replace(/\/\/ ONLINE CLIENT BEGIN[\s\S]*?\/\/ ONLINE CLIENT END/,'// ONLINE CLIENT BEGIN\n'+client+'\n// ONLINE CLIENT END');
 const variant=readFileSync(path.join(root,'variant-runtime.js'),'utf8');
 let html=source.replaceAll('Bedwars Recreation','SkyWars').replaceAll("https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site'","https://vibegame-skygarden-lobby.hzhou8.chatgpt.site/skywars/'");
 html=html.replace(/<script\b[^>]*data-game="bedwars"[^>]*><\/script>\s*/gi,'');
 html=html.replaceAll("'/api/","'/skywars/api/");
 // Solo messages and a single cached scoreboard, rather than a hidden 16-team HUD.
 html=html.replace("'SPECTATING '+TEAM[h.team].name.toUpperCase()+' · Your team can still win'","'SPECTATING · You are eliminated · Last player standing wins'");
 html=html.replace("TEAM[s.winner].name.toUpperCase()+' TEAM WINS'","TEAM[s.winner].name.toUpperCase()+' WINS'");
 html=html.replace("announce(TEAM[player.team].name.toUpperCase()+' TEAM\\n'+(r.match.mode==='easy'?'Easy · 3-minute build phase':'Normal · all teams active'))","announce('SOLO SKYWARS\\nLast player standing wins')");
 html=html.replace("'Invite link copied. Friends can choose your team in the lobby.'","'Invite link copied. Friends join the same solo match as opponents.'").replace("'Share this page’s address. Pick the same mode and team to join together.'","'Share this page’s address to join the same solo queue.'");
 html=html.replace("if(h.hp<=0&&!s.winner)","if(h.hp<=0&&(s.winner===null||s.winner===undefined))");
 html=html.replace("playerEliminated?bots.find(b=>b.team===myTeam()&&b.hp>0&&b.respawn<=0)","playerEliminated?bots.find(b=>b.hp>0&&b.respawn<=0)");
 html=html.replace(/^ hudHTML\('scoreboard',.*$/m," hudHTML('scoreboard',skyScoreboard());");
 html=html.replace('const planes=viewPlanes(vp);','const planes=viewPlanes(vp);skyViewPlanes=planes;');
 html=html.replace("let labels=[];function nameplate", "if(performance.now()-skyLabelAt>=50){skyLabelAt=performance.now();let labels=[];function nameplate");
 html=html.replace("$('entityLabels').innerHTML=labels.join('');", "$('entityLabels').innerHTML=labels.join('');}");

 html=html.replaceAll('for(let team=0;team<4;team++)','for(let team=0;team<TEAM.length;team++)');
 html=html.replace('function canLeaveToHall(){','function canLeaveToHall(){return true;');
 html=html.replace("let spawn=basePoint(row.team,(b.member-1.5)*1.5,4)","let spawn=basePoint(row.team,0,0)");
 // Keep the existing hall-return origin; only game/API destinations move.
 html=html.replace('Protect your shared bed and defeat the other squads.','Loot chests, bridge to the center, and be the last player alive. No beds or respawns.');
 html=html.replaceAll("target&&!target.block.map", "target&&(!target.block.map||target.block.skyTerrain)");
 html=html.replace("selected=Math.floor(number(raw.selected,0,8,0))","selected=Math.floor(number(raw.selected,0,9,0))");
 html=html.replace('for(let i=0;i<9;i++)','for(let i=0;i<10;i++)').replace(/select\(\(selected\+([^)]*)\+9\)%9\)/g,'select((selected+$1+10)%10)');
 html=html.replace('function select(n){selected=(n+9)%9','function select(n){selected=(n+10)%10');
 html=html.replace('selected=(selected+(e.deltaY>0?1:8))%9','selected=(selected+(e.deltaY>0?1:9))%10');
 html=html.replace("if(e.code.startsWith('Digit')&&+e.code.slice(5)>=1&&+e.code.slice(5)<=9){selected=+e.code.slice(5)-1;","if(e.code.startsWith('Digit')&&+e.code.slice(5)>=0&&+e.code.slice(5)<=9){selected=e.code==='Digit0'?9:+e.code.slice(5)-1;");
 html=html.replace("'Keys 1–9'","'Keys 1–9, 0'").replaceAll('BED WARS','SKYWARS').replaceAll('BEDWARS','SKYWARS');
 html=html.replace("' · Beds '+bedsBroken","' · One life'");
 html=html.replace('SKYWARS RECREATION<small>','SKYWARS<small>').replace("bedEvent?'Sudden death'","bedEvent?'Last player standing'");
 html=html.replace('Place / use / draw bow / shop','Place / use / loot chest / draw bow');
 html=html.replace('for(let t=0;t<29;t++)','for(let t=0;t<30;t++)').replace('if(t===3){',"if(t===29){p.fillStyle='#9c602b';p.fillRect(ox,oy,16,16);p.strokeStyle='#3e291c';p.lineWidth=2;p.strokeRect(ox+1,oy+1,14,14);p.fillStyle='#4b311e';p.fillRect(ox,oy+6,16,2);p.fillStyle='#efbf52';p.fillRect(ox+6,oy+5,4,5);p.fillStyle='#fff0a4';p.fillRect(ox+7,oy+6,2,2);}\nif(t===3){");
 const labelStart=html.indexOf('for(let c of enderChests)nameplate'),labelEnd=html.indexOf("$('entityLabels').innerHTML=labels.join('');",labelStart);
 if(labelStart<0||labelEnd<0)throw Error('Bedwars nameplate hook changed');
 html=html.slice(0,labelStart)+"for(let c of skyState.chests)nameplate(c.x+.5,c.y+1.8,c.z+.5,c.tier==='mid'?'CENTER LOOT':'LOOT CHEST',c.tier==='mid'?'#72eaff':'#ffe292',(c.remaining??c.items.filter(i=>i.n).length)?'E · Take useful gear':'Looted · wait for refill');"+html.slice(labelEnd);
 html=html.replace("'IRON & GOLD FORGE'","'HOME ISLAND'").replace("'Stand here to collect'","'Loot chests, then head to mid'");
 html=html.replace('<h1>Bedwars <span>Recreation</span></h1>','<h1>SKY<span>WARS</span></h1>');
 html=html.replace('First person Bed Wars game','First person SkyWars game');
 html=html.replace('Defend your bed. Build through the void. Break enemy beds, then eliminate their teams. Play solo with bots or join the shared Online lobby with friends.','Loot your island, bridge through the void, and fight for the center. Sixteen players. Solo free-for-all. One life each. Last player standing wins. Play online with friends and Bedwars bots.');
 html=html.replace('<option value="normal">Normal · bots leave base immediately</option><option value="easy">Easy · 3 minutes to build</option>','<option value="normal">SkyWars Solo · 16 players · one life</option>');
 html=html.replace('Choose the same color as your friends to play together. Each team has four spots. Empty spots become bots when the match starts.','Each player starts alone on their own island. Every other player is an opponent. Empty spots fill with bots.');
 html=html.replace('<kbd>1 – 9</kbd>','<kbd>1 – 9, 0</kbd>');
 html=html.replace("<span class=\"key\">'+(i+1)","<span class=\"key\">'+(i===9?0:i+1)");
 html=html.replace(/<div id="instructions" class="hidden subtitle">[\s\S]*?<\/div>/,'<div id="instructions" class="hidden subtitle">Sixteen players start on separate floating islands. Every other player is an opponent. Aim at a brown loot chest and press E or right-click to take useful gear and equip better weapons and armor. Bridge with wool to the outer islands and the rich center chests. Q or left-click attacks and mines; E places and uses items. WASD/arrows move, mouse looks, Shift sprints, Ctrl sneaks, Space jumps, 1–9 and 0 select your hotbar, and I opens inventory. Chests refill after 90 and 180 seconds. After three minutes a shrinking sky ring pushes everyone toward the center. There are no beds or respawns. You can leave for the hall at any time. Leaving ends your run; a bot takes over your spot. Finish the match to return automatically. Every 16 players start a separate match; smaller queues fill with bots after 30 seconds.</div>');
 html=html.replace('</style>','#hotbar{grid-template-columns:repeat(10,minmax(0,1fr))}#bottom{width:min(640px,95vw)}#resources,#nearbyChest{display:none!important}#skywarsInfo{position:fixed;top:52px;left:50%;transform:translateX(-50%);padding:8px 14px;background:#10202dd9;color:#ffe7a2;border:1px solid #77dedc;z-index:4;pointer-events:none;font:700 14px monospace;max-width:calc(100vw - 28px);text-align:center}</style>');
 html=html.replace('<body>','<body><div id="skywarsInfo">SKYWARS · LOOT · BRIDGE · SURVIVE</div>');
 html=html.replace('<script>','<script src="/profile-client.js" data-game="skywars"></script>\n<script>');
 const boot="try{reset();$('hud')";if(!html.includes(boot))throw Error('Bedwars boot hook changed');html=html.replace(boot,variant+'\n'+boot);
 let code=html.split('<script>')[1].split('</script>')[0];
 code=code.replace(/^\s*\(\(\) => \{\s*/,'').replace(/\}\)\(\);\s*$/,'').replace(/\/\/ ONLINE CLIENT BEGIN[\s\S]*?\/\/ ONLINE CLIENT END/,'');
 code=code.slice(0,code.indexOf(boot));
 const begin='// TRAINED CONVERSATION MODEL BEGIN',end='// TRAINED CONVERSATION MODEL END';let shared='';
 if(code.includes(begin)){const a=code.indexOf(begin),b=code.indexOf(end,a)+end.length;shared=code.slice(a,b);code=code.slice(0,a)+code.slice(b);}
 code=code.replace("let allies=bots.filter(b=>b.team===myTeam()","let allies=bots.filter(b=>!b.humanId&&b.team===myTeam()");
 let hooks=readFileSync(path.join(root,'engine-hooks.js'),'utf8').replace(',randomState=38197','');
 hooks=hooks.replace(/ \/\/ All four teams get equal starting bed cover[\s\S]*? \/\/ The solo engine/,' // The solo engine');
 hooks=hooks.replace('refreshTeamPersonalities();chatMessages=[]','skyPrepareMatch();refreshTeamPersonalities();chatMessages=[]');
 hooks=hooks.replace('worldRevision,randomState});','worldRevision,randomState,skyState});');
 hooks=hooks.replace('let s=decodeGraph(encoded);','let s=decodeGraph(encoded);skyState=s.skyState||skyState;');
 hooks=hooks.replace('return{tick:engineTick,elapsed,bedEvent,winner,ack:',"return{sky:{refills:skyState.refills,nextRefill:skyState.nextRefill,radius:skyRadius(),chests:skyState.chests.map(c=>({id:c.id,remaining:c.items.filter(i=>i.n).length}))},tick:engineTick,elapsed,bedEvent,winner,ack:");
 hooks=hooks.replace('reset();engineDummy();\nreturn {',"checkWin=function(){refreshTeams();const alive=teams.map((t,i)=>t.alive?i:null).filter(i=>i!==null);if(alive.length<=1)winner=alive[0]??-1;};\nreset();engineDummy();\nreturn {");
 const prelude=readFileSync(path.join(root,'prelude.js'),'utf8');
 const engine=shared+'\nfunction createEngine(){let randomState=38197;\n'+prelude+'\n'+code+'\n'+hooks+'\n}\n';
 const graph=readFileSync(path.join(root,'graph.js'),'utf8').replaceAll('export ','');
 let worker=readFileSync(path.join(root,'worker.js'),'utf8').replace(/^export async function api/gm,'async function api').replace('export default {','return {api,');
 worker=worker.replace("game:'SkyWars',multiplayer:true","game:'SkyWars',multiplayer:true,foundation:"+JSON.stringify(meta.sha256));
 const profiles=readFileSync(path.join(root,'../profiles/server.js'),'utf8').replace('export const','const');
 const bundle='const SKYWARS_SERVER=(()=>{\n'+profiles+'\n'+graph+'\n'+engine+'\nconst GAME_HTML='+JSON.stringify(html)+';\n'+worker+'\n})();\n';
 mkdirSync(path.join(root,'generated'),{recursive:true});writeFileSync(path.join(root,'generated/game.html'),html);writeFileSync(path.join(root,'generated/engine.mjs'),graph+'\n'+engine+'\nexport {createEngine};\n');
 writeFileSync(path.join(root,'generated/worker.mjs'),bundle+'\nexport default SKYWARS_SERVER;\n');
 return bundle;
}
