const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..');
const artifacts=process.env.ARTIFACT_DIR||path.join(root,'test-results');
fs.mkdirSync(artifacts,{recursive:true});
const hook=`globalThis.__lobby={get state(){return {player:{...player},yaw,pitch,grounded,selected,state,worldSize:world.size,editCount:edits.size,mining,particles:particles.length,pointerFallback};},setPlayer(p){Object.assign(player,p)},view(y,p){yaw=y;pitch=p},select,at,setEdit,teleport,save,clearInput,update,raycast,collides,placeBlock,play,fallback,advance(seconds){const n=Math.ceil(seconds*120);for(let i=0;i<n;i++)update(seconds/n)},get edits(){return [...edits]}};`;
(async()=>{
 const server=http.createServer((req,res)=>{
  const filename=({'/':'index.html','/style.css':'style.css','/game.js':'game.js','/world.js':'world.js','/game-catalog.json':'game-catalog.json'})[req.url];
  if(!filename){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',filename.endsWith('.js')?'text/javascript':filename.endsWith('.css')?'text/css':'text/html');
  res.end(fs.readFileSync(path.join(root,filename)));
 });
 if(!process.env.LOBBY_URL)await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let browser;
 try{browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 }catch(e){server.close();throw e;}
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 const advance=seconds=>page.evaluate(seconds=>__lobby.advance(seconds),seconds);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/game.js',route=>route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(root,'game.js'),'utf8').replace('// TEST_HOOK',hook)}));
 const url=process.env.LOBBY_URL||`http://127.0.0.1:${server.address().port}`;
 try{
  await page.goto(url);await page.waitForFunction(()=>!!globalThis.__lobby);
  assert.equal(await page.locator('#error').isVisible(),false,'WebGL started');
  assert.equal(await page.locator('#hotbar button').count(),10,'10 hotbar slots');
  await page.screenshot({path:path.join(artifacts,'menu.png')});
  await page.click('#play');await page.waitForFunction(()=>__lobby.state.grounded);
  let s=await page.evaluate(()=>__lobby.state);assert.equal(s.state,'playing');assert(s.grounded,'spawn stands on island');
  const initial=s.player.z;await page.keyboard.down('w');await advance(.42);await page.keyboard.up('w');
  s=await page.evaluate(()=>__lobby.state);assert(s.player.z<initial-1,'W moves forward: '+JSON.stringify(s));
  await page.keyboard.down('ArrowDown');await advance(.22);await page.keyboard.up('ArrowDown');
  assert((await page.evaluate(()=>__lobby.state.player.z))>s.player.z+.4,'arrow key moves backward');
  for(const k of ['1','2','3','4','5','6','7','8','9','0']){await page.keyboard.press(k);assert.equal(await page.evaluate(()=>__lobby.state.selected),Number(k)===0?9:Number(k)-1,'number selects slot '+k);}
  await page.keyboard.press('1');await page.mouse.wheel(0,-100);assert.equal(await page.evaluate(()=>__lobby.state.selected),9,'scroll wraps to tenth slot');
  await page.keyboard.press('1');
  // Aim at the ground in an open part of the island. E places exactly one block.
  await page.evaluate(()=>{__lobby.teleport('spawn');__lobby.setPlayer({x:1.5,y:1.01,z:13.5,vy:0});__lobby.view(0,-.9);__lobby.select(0);});
  await advance(.06);
  const placement=await page.evaluate(()=>{const r=__lobby.raycast();return {x:r.block.x+r.normal[0],y:r.block.y+r.normal[1],z:r.block.z+r.normal[2]};});
  await page.keyboard.press('e');await advance(.06);
  assert.equal(await page.evaluate(p=>__lobby.at(p.x,p.y,p.z)?.id,placement),2,'E places selected grass');
  // Q mines that block; it does not place/drop the selected item.
  await page.keyboard.down('q');await advance(.7);await page.keyboard.up('q');
  assert.equal(await page.evaluate(p=>__lobby.at(p.x,p.y,p.z)??null,placement),null,'Q hold mines aimed block');
  assert.equal(await page.evaluate(()=>__lobby.state.selected),0,'mining retains selected item');
  // Left and right mouse buttons match the same actions.
  await page.mouse.down({button:'right'});await advance(.04);await page.mouse.up({button:'right'});
  assert.equal(await page.evaluate(p=>__lobby.at(p.x,p.y,p.z)?.id,placement),2,'right-click places');
  await page.mouse.down({button:'left'});await advance(.7);await page.mouse.up({button:'left'});
  assert.equal(await page.evaluate(p=>__lobby.at(p.x,p.y,p.z)??null,placement),null,'left-click mines');
  // Protected lobby foundation survives extended mining.
  await page.keyboard.down('q');await advance(.65);await page.keyboard.up('q');
  assert.equal(await page.evaluate(()=>__lobby.raycast().block.protected),true,'foundation cannot be mined');
  // Building cannot trap the player.
  assert.equal(await page.evaluate(()=>{__lobby.teleport('spawn');__lobby.view(0,-1.5);const before=__lobby.state.worldSize;__lobby.placeBlock();return before===__lobby.state.worldSize}),true,'no block placed inside player');
  // Solid walls stop motion. Jump is still available.
  await page.evaluate(()=>{__lobby.setEdit(1,1,11,0);__lobby.setEdit(1,2,11,0);__lobby.setPlayer({x:1.5,y:1.01,z:13.5,vy:0});__lobby.view(0,0);});
  await page.keyboard.down('w');await advance(.65);await page.keyboard.up('w');
  assert((await page.evaluate(()=>__lobby.state.player.z))>=12.28,'solid wall collision');
  await page.keyboard.press('Space');await advance(.1);assert((await page.evaluate(()=>__lobby.state.player.y))>1.4,'Space jumps');
  await advance(.7);
  // Inventory is a real modal and clears movement inputs.
  await page.keyboard.down('w');await page.keyboard.press('i');await page.keyboard.up('w');
  assert.equal(await page.locator('#inventory').isVisible(),true);assert.equal(await page.locator('#inventory-items button').count(),10);
  await page.click('#inventory-items button:nth-child(8)');assert.equal(await page.evaluate(()=>__lobby.state.selected),7);assert.equal(await page.evaluate(()=>__lobby.state.state),'playing');
  await page.keyboard.press('Tab');assert.equal(await page.locator('#inventory').isVisible(),true);await page.keyboard.press('Tab');
  // Compass supports real travel to distinct existing areas.
  await page.keyboard.press('0');await page.keyboard.press('e');assert.equal(await page.locator('#travel').isVisible(),true);
  await page.click('[data-travel="build"]');assert((await page.evaluate(()=>__lobby.state.player.x))>22);
  // Wand activates an item effect, without placing a block.
  await page.keyboard.press('9');await page.keyboard.press('e');assert((await page.evaluate(()=>__lobby.state.particles))>0,'wand effect');
  // Mouse look and keyboard fallback both change the camera.
  const beforeLook=await page.evaluate(()=>__lobby.state.yaw);await page.mouse.move(700,400);await page.mouse.move(760,410);await page.waitForTimeout(70);
  assert.notEqual(await page.evaluate(()=>__lobby.state.yaw),beforeLook,'mouse moves camera');
  const beforeKey=await page.evaluate(()=>__lobby.state.yaw);await page.keyboard.down('j');await advance(.18);await page.keyboard.up('j');
  assert((await page.evaluate(()=>__lobby.state.yaw))>beforeKey+.1,'Bedwars J/L fallback look');
  // Browser-local builds restore after reload.
  await page.evaluate(()=>{__lobby.setEdit(28,1,1,16);__lobby.save();});
  await page.reload();await page.waitForFunction(()=>!!globalThis.__lobby);assert.equal(await page.evaluate(()=>__lobby.at(28,1,1)?.id),16,'edits restore');
  await page.click('#play');await page.evaluate(()=>{__lobby.setEdit(1,1,11,null);__lobby.setEdit(1,2,11,null);__lobby.teleport('spawn');});await advance(.15);
  await page.screenshot({path:path.join(artifacts,'playing.png')});
  // Falls recover, and pause stops simulation inputs.
  await page.evaluate(()=>{__lobby.setPlayer({x:58,y:-20,z:58,vy:0});});await advance(.1);
  assert((await page.evaluate(()=>__lobby.state.player.z))<20,'void respawns safely');
  await page.keyboard.press('Escape');assert.equal(await page.locator('#menu').isVisible(),true);
  const paused=await page.evaluate(()=>__lobby.state.player.z);await page.keyboard.down('w');await advance(.1);await page.keyboard.up('w');assert.equal(await page.evaluate(()=>__lobby.state.player.z),paused,'pause stops movement');
  // A smaller screen still fits all 10 slots and keeps the start button reachable.
  await page.setViewportSize({width:800,height:600});await page.screenshot({path:path.join(artifacts,'small.png')});
  assert.equal(await page.locator('#play').isVisible(),true);
  assert.deepEqual(errors,[],'no browser errors');
  console.log('PASS: WebGL, 10 slots, number/scroll selection, WASD/arrows, collision, jumping, E/right-click placement, Q/left-click mining, foundation/player protection, inventory, compass, wand, mouse/keyboard look, saving, respawn, pause, small layout.');
 }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
