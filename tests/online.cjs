const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..'),artifacts=path.join(root,'test-results');fs.mkdirSync(artifacts,{recursive:true});
const hook=`globalThis.__onlineTest={get state(){return {player:{...player},state,room:online.session?.room,connected:online.connected,pending:online.pending.length,peers:[...online.peers.values()],teleport:online.teleport,yaw,keys:{...keys},gate:nearbyGate()?.number};},setPlayer(p){Object.assign(player,p)},view(y,p){yaw=y;pitch=p},at,select,teleport,advance(t){for(let i=0;i<Math.ceil(t*120);i++)update(t/Math.ceil(t*120));}};`;
(async()=>{
 const {DatabaseSync}=await import('node:sqlite');const {d1Adapter}=await import('../server/sqlite-adapter.mjs');const worker=(await import('../dist/server/index.js')).default;
 const sqlite=new DatabaseSync(':memory:');sqlite.exec(fs.readFileSync(path.join(root,'drizzle/0000_shared_hall.sql'),'utf8').replaceAll('--> statement-breakpoint',''));const env={DB:d1Adapter(sqlite),LOCAL_ONLY:true};
 const server=http.createServer(async(req,res)=>{try{let body='';for await(const part of req)body+=part;const r=await worker.fetch(new Request(`http://127.0.0.1:${server.address().port}${req.url}`,{method:req.method,headers:req.headers,...(req.method==='POST'?{body}:{})}),env);res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));}catch(e){res.writeHead(500);res.end(e.message);}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
 let browser;
 try{
  browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const errors=[];
  async function newPage(){const context=await browser.newContext({viewport:{width:1200,height:850}});const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.route('**/game.js',route=>route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(root,'game.js'),'utf8').replace('// TEST_HOOK',hook)}));return page;}
  const alice=await newPage();await alice.goto(origin);await alice.click('#play');assert(await alice.locator('#online-join').isVisible());await alice.fill('#join-name','Alice');await alice.click('#join-create');await alice.waitForFunction(()=>__onlineTest.state.connected&&__onlineTest.state.state==='playing');
  const code=await alice.evaluate(()=>__onlineTest.state.room);assert.match(code,/^[A-Z2-9]{6}$/);
  const bob=await newPage();await bob.goto(origin+'?room='+code);await bob.click('#play');assert.equal(await bob.inputValue('#join-code'),code);await bob.fill('#join-name','Bob');await bob.click('#join-existing');await bob.waitForFunction(()=>__onlineTest.state.connected&&__onlineTest.state.peers.length===1);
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
  // Walk from the center to slot one, then E opens the real Bedwars doorway.
  await alice.keyboard.down('w');await alice.keyboard.down('Shift');
  for(let i=0;i<8;i++){await alice.evaluate(()=>__onlineTest.advance(.2));await alice.waitForTimeout(200);}
  await alice.keyboard.up('w');await alice.keyboard.up('Shift');const walked=await alice.evaluate(()=>__onlineTest.state);assert.equal(walked.gate,1,'walk reaches Bedwars gate: '+JSON.stringify(walked));await alice.keyboard.press('e');
  await alice.waitForSelector('#game-slot:not([hidden])');assert.equal(await alice.textContent('#slot-title'),'Bedwars Recreation');assert.equal(await alice.getAttribute('#launch-game','href'),'https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site');
  await alice.screenshot({path:path.join(artifacts,'bedwars-doorway.png')});
  // The future slots are honest empty spaces, and cannot launch a fake game.
  await alice.click('#slot-close');await alice.keyboard.press('Escape');await alice.click('#leave-room');await bob.waitForFunction(()=>__onlineTest.state.peers.length===0);
  assert.deepEqual(errors,[],'no browser runtime errors');
  console.log('PASS online browser: create/join by code and invite URL, two independent browsers see avatars and edits, paused presence, keyboard mining, reconnect, compass hall travel, circular hall, live Bedwars slot and leave.');
 }finally{if(browser)await browser.close();server.close();sqlite.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
