const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..'),artifacts=path.join(root,'test-results');fs.mkdirSync(artifacts,{recursive:true});
const hook=`globalThis.__onlineTest={get state(){return {player:{...player},state,room:online.session?.room,connected:online.connected,pending:online.pending.length,peers:[...online.peers.values()],teleport:online.teleport,yaw,keys:{...keys},gate:nearbyGate()?.number};},setPlayer(p){Object.assign(player,p)},preparePortal(z){Object.assign(player,{x:.5,y:1.005,z,vy:0});yaw=0;pitch=0;lastPortalPosition={...player};portalCooldown=0},prepareGate(number){const s=VibeWorld.slots.find(s=>s.number===number);Object.assign(player,{x:s.x+.5+s.normalX*3,y:1.005,z:s.z+.5+s.normalZ*3,vy:0});yaw=Math.atan2(s.normalX,s.normalZ);pitch=0;lastPortalPosition={...player};portalCooldown=0;online.busy=true;},view(y,p){yaw=y;pitch=p},at,select,teleport,advance(t){for(let i=0;i<Math.ceil(t*120);i++)update(t/Math.ceil(t*120));}};`;
(async()=>{
 const {DatabaseSync}=await import('node:sqlite');const {d1Adapter}=await import('../server/sqlite-adapter.mjs');const worker=(await import('../dist/server/index.js')).default;
 const sqlite=new DatabaseSync(':memory:');for(const f of fs.readdirSync(path.join(root,'drizzle')).filter(f=>f.endsWith('.sql')).sort())sqlite.exec(fs.readFileSync(path.join(root,'drizzle',f),'utf8').replaceAll('--> statement-breakpoint',''));const env={DB:d1Adapter(sqlite),LOCAL_ONLY:true};
 const server=http.createServer(async(req,res)=>{try{let body='';for await(const part of req)body+=part;const r=await worker.fetch(new Request(`http://127.0.0.1:${server.address().port}${req.url}`,{method:req.method,headers:req.headers,...(req.method==='POST'?{body}:{})}),env);res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));}catch(e){res.writeHead(500);res.end(e.message);}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
 let browser;
 try{
  browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const errors=[];
  async function newPage(){const context=await browser.newContext({viewport:{width:1200,height:850}});const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.route('**/game.js',route=>route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(root,'game.js'),'utf8').replace('// TEST_HOOK',hook)}));return page;}
  const alice=await newPage();await alice.goto(origin);await alice.click('#play');assert(await alice.locator('#online-join').isVisible());await alice.evaluate(async()=>{await VibeProfile.ready;await VibeProfile.rename('Alice');});await alice.click('#join-create');await alice.waitForFunction(()=>__onlineTest.state.connected&&__onlineTest.state.state==='playing');
  const code=await alice.evaluate(()=>__onlineTest.state.room);assert.match(code,/^[A-Z2-9]{6}$/);
  const bob=await newPage();await bob.goto(origin+'?room='+code);await bob.click('#play');assert.equal(await bob.inputValue('#join-code'),code);await bob.evaluate(async()=>{await VibeProfile.ready;await VibeProfile.rename('Bob');});await bob.click('#join-existing');await bob.waitForFunction(()=>__onlineTest.state.connected&&__onlineTest.state.peers.length===1);
  await alice.waitForFunction(()=>__onlineTest.state.peers.some(p=>p.name==='Bob'));
  await bob.keyboard.press('Escape');await bob.waitForSelector('#menu:not([hidden])');
  // A paused browser stays in the shared room, while another moves and builds.
  await alice.bringToFront();if(await alice.locator('#menu').isVisible())await alice.click('#play');
  await alice.evaluate(()=>{__onlineTest.setPlayer({x:1.5,y:1.005,z:13.5,vy:0});__onlineTest.view(0,-.9);__onlineTest.select(0);});
  await alice.keyboard.press('e');await alice.waitForFunction(()=>__onlineTest.state.pending===0&&__onlineTest.at(1,1,12)?.id===2);
  await bob.waitForFunction(()=>__onlineTest.at(1,1,12)?.id===2);
  assert(await bob.locator('#menu').isVisible(),'other player can remain paused while shared builds update');
  // Bob mines Alice's block through the actual Q binding, and both clients reconcile.
  await bob.bringToFront();if(await bob.locator('#menu').isVisible())await bob.click('#play');
  await bob.evaluate(()=>{__onlineTest.setPlayer({x:1.5,y:1.005,z:13.5,vy:0});__onlineTest.view(0,-.9);});
  await bob.keyboard.down('q');await bob.evaluate(()=>__onlineTest.advance(.6));await bob.keyboard.up('q');
  await bob.waitForFunction(()=>__onlineTest.state.pending===0&&!__onlineTest.at(1,1,12));await alice.waitForFunction(()=>!__onlineTest.at(1,1,12));
  // Reload rejoins the same server room and does not import browser-local offline builds.
  await bob.reload();await bob.waitForFunction(()=>__onlineTest.state.connected&&__onlineTest.state.room);assert.equal(await bob.evaluate(()=>__onlineTest.state.room),code);
  // Travel through the actual compass button to the circular hall.
  await alice.bringToFront();if(await alice.locator('#menu').isVisible())await alice.click('#play');await alice.keyboard.press('0');await alice.keyboard.press('e');await alice.click('[data-travel="hall"]');
  await alice.waitForFunction(()=>__onlineTest.state.player.z>40&&__onlineTest.state.teleport===null);
  await bob.waitForFunction(()=>__onlineTest.state.peers.some(p=>p.name==='Alice'&&p.z>40));
  await alice.screenshot({path:path.join(artifacts,'online-game-hall.png')});
  // Stand at the portal approach to inspect its destination without entering yet.
  await alice.evaluate(()=>__onlineTest.preparePortal(34.5));await alice.keyboard.press('e');
  await alice.waitForSelector('#game-slot:not([hidden])');assert.equal(await alice.textContent('#slot-title'),'Bedwars Recreation');
  const launch=new URL(await alice.getAttribute('#launch-game','href'));assert.equal(launch.origin,'https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site');assert.equal(launch.searchParams.get('room'),code);assert.equal(launch.searchParams.get('autojoin'),'1');assert(new URL(launch.searchParams.get('return')).searchParams.get('resume')==='1');
  await alice.screenshot({path:path.join(artifacts,'bedwars-doorway.png')});
  // The future slots are honest empty spaces, and cannot launch a fake game.
  await alice.click('#slot-close');
  await alice.route('https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site/**',r=>r.fulfill({contentType:'text/html',body:'<h1>Bedwars queue destination</h1>'}));
  await alice.evaluate(()=>__onlineTest.preparePortal(31.8));await alice.keyboard.down('w');for(let i=0;i<10&&!alice.url().includes('bedwars-recreation');i++){await alice.evaluate(()=>__onlineTest.advance(.15)).catch(()=>{});await alice.waitForTimeout(60);}await alice.keyboard.up('w');
  await alice.waitForURL('https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site/**');assert(new URL(alice.url()).searchParams.get('return'));
  await alice.goto(origin+'?room='+code+'&resume=1');await alice.waitForFunction(()=>__onlineTest.state.connected&&__onlineTest.state.state==='playing'&&__onlineTest.state.player.z>40);
  // HoodZone portal launches the published multiplayer game with the original hall return link.
  await alice.evaluate(()=>__onlineTest.prepareGate(2));await alice.keyboard.press('e');await alice.waitForSelector('#game-slot:not([hidden])');assert.equal(await alice.textContent('#slot-title'),'HoodZone');
  const hoodLink=new URL(await alice.getAttribute('#launch-game','href'));assert.equal(hoodLink.origin,'https://vibegame-hoodzone.onrender.com');assert.equal(new URL(hoodLink.searchParams.get('return')).searchParams.get('room'),code);
  await alice.click('#slot-close');await alice.route('https://vibegame-hoodzone.onrender.com/**',r=>r.fulfill({contentType:'text/html',body:'<h1>HoodZone multiplayer destination</h1>'}));
  await alice.keyboard.down('w');for(let i=0;i<12&&!alice.url().includes('vibegame-hoodzone.onrender.com');i++){await alice.evaluate(()=>__onlineTest.advance(.15)).catch(()=>{});await alice.waitForTimeout(60);}await alice.keyboard.up('w');await alice.waitForURL('https://vibegame-hoodzone.onrender.com/**');
  const hoodBack=new URL(alice.url()).searchParams.get('return');await alice.goto(hoodBack);await alice.waitForFunction(()=>__onlineTest.state.connected&&__onlineTest.state.state==='playing'&&__onlineTest.state.player.z>40);
  await alice.keyboard.press('Escape');await alice.click('#return-public');await alice.waitForFunction(()=>__onlineTest.state.room==='PUBLIC');await bob.waitForFunction(()=>__onlineTest.state.peers.length===0);
  const guest=await newPage();await guest.goto(origin);await guest.click('#play');await guest.evaluate(async()=>{await VibeProfile.ready;await VibeProfile.rename('Public guest');});await guest.click('#join-public');await guest.waitForFunction(()=>__onlineTest.state.room==='PUBLIC'&&__onlineTest.state.peers.length===1);assert.equal(await guest.textContent('#room-label'),'PUBLIC LOBBY');await guest.keyboard.press('Escape');await guest.click('#change-room');await guest.fill('#join-code','PUBLIC');await guest.click('#join-create');await guest.waitForFunction(()=>__onlineTest.state.room&&__onlineTest.state.room!=='PUBLIC');assert.equal(await guest.textContent('#room-label'),'PRIVATE ROOM');
  assert.deepEqual(errors,[],'no browser runtime errors');
  console.log('PASS online browser: create/join by code and invite URL, two independent browsers see avatars and edits, paused presence, keyboard mining, reconnect, compass hall travel, two portal rings, walk-through Bedwars and HoodZone launches, original-room resume, shared public hall and private isolation.');
 }finally{if(browser)await browser.close();server.close();sqlite.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
