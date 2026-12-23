const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..');
const skyHook=`globalThis.__skyTest={get(){return{state,active:online.active,match:online.match,id:online.session?.id,selected,player:{x:player.x,y:player.y,z:player.z,hp:player.hp,eliminated:playerEliminated},inventory:inventory.map(s=>s?{...s}:null),actors:bots.map(b=>({id:b.humanId,x:b.x,z:b.z})),chests:skyState.chests.map(c=>({id:c.id,remaining:c.remaining})),world:world.size};},view(y,p){yaw=y;pitch=p;}};`;
const hallHook=`globalThis.__skyHall={get(){return{room:online.session?.room,colors:[1,2,3].map(n=>({number:n,ready:gameFor(n).status,color:portalColor(gameFor(n),n)}))};},prepare(){const s=VibeWorld.slots.find(s=>s.number===3);catalog.slots.find(g=>g.number===3).url=location.origin+'/skywars/';Object.assign(player,{x:s.x+.5+s.normalX*3,y:1.005,z:s.z+.5+s.normalZ*3,vy:0});yaw=Math.atan2(s.normalX,s.normalZ);pitch=0;lastPortalPosition={...player};portalCooldown=0;online.busy=true;},cross(){const s=VibeWorld.slots.find(s=>s.number===3);lastPortalPosition={x:s.x+.5+s.normalX*.5,y:1,z:s.z+.5+s.normalZ*.5};Object.assign(player,{x:s.x+.5-s.normalX*.5,y:1.005,z:s.z+.5-s.normalZ*.5,vy:0});checkPortals(.02);}};`;
(async()=>{
 const {DatabaseSync}=await import('node:sqlite'),{d1Adapter}=await import('../server/sqlite-adapter.mjs'),sky=(await import('../skywars/generated/worker.mjs')).default,hall=(await import('../dist/server/index.js')).default,{createEngine}=await import('../skywars/generated/engine.mjs');
 const sqlite=new DatabaseSync(':memory:');for(const f of fs.readdirSync(path.join(root,'drizzle')).filter(f=>f.endsWith('.sql')).sort())sqlite.exec(fs.readFileSync(path.join(root,'drizzle',f),'utf8').replaceAll('--> statement-breakpoint',''));
 const env={DB:d1Adapter(sqlite),LOCAL_ONLY:true};let offset=0;
 const server=http.createServer(async(req,res)=>{try{
  let body='';for await(const part of req)body+=part;
  const url=new URL(req.url,'http://127.0.0.1:'+server.address().port);const options={method:req.method,headers:req.headers,...(req.method==='POST'?{body}:{})};
  let r;if(url.pathname.startsWith('/skywars/api/')){const inner=new URL(url);inner.pathname=url.pathname.slice(8);r=await sky.api(new Request(inner,options),env,Date.now()+offset);}else r=await hall.fetch(new Request(url,options),env);
  let content=Buffer.from(await r.arrayBuffer());if(url.pathname==='/game.js')content=Buffer.from(content.toString().replace('// TEST_HOOK',hallHook));
  if(url.pathname==='/skywars/'||url.pathname==='/skywars')content=Buffer.from(content.toString().replace("try{reset();$('hud')",skyHook+"\ntry{reset();$('hud')"));
  res.writeHead(r.status,Object.fromEntries(r.headers));res.end(content);
 }catch(e){res.writeHead(e.status||500);res.end(JSON.stringify({error:e.message}));}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;let browser;
 try{
  browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const errors=[];const newPage=async()=>{const context=await browser.newContext({viewport:{width:1150,height:800}});const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));return p;};
  const a=await newPage();await a.goto(origin);await a.click('#play');await a.evaluate(async()=>{await VibeProfile.ready;await VibeProfile.rename('Sky Alice');});await a.click('#join-create');await a.waitForFunction(()=>__skyHall.get().room);
  const room=await a.evaluate(()=>__skyHall.get().room);const b=await newPage();await b.goto(origin+'/?room='+room);await b.click('#play');await b.evaluate(async()=>{await VibeProfile.ready;await VibeProfile.rename('Sky Bob');});await b.click('#join-existing');await b.waitForFunction(()=>__skyHall.get().room);
  await a.evaluate(()=>__skyHall.prepare());
  const colors=await a.evaluate(()=>__skyHall.get().colors);assert(colors.every(c=>c.ready==='ready'&&Math.max(...c.color)-Math.min(...c.color)>.5),'all three online portals use energetic color palettes');
  fs.mkdirSync(path.join(root,'test-results'),{recursive:true});await a.screenshot({path:path.join(root,'test-results/skywars-portal.png')});
  const profileId=await a.evaluate(async()=>{await VibeProfile.ready;return VibeProfile.profile.id;});await a.evaluate(()=>__skyHall.cross());await a.waitForURL('**/skywars/**');await a.waitForSelector('#lobbyTeams .skySeat');assert.equal(await a.evaluate(async()=>{await VibeProfile.ready;return VibeProfile.profile.id;}),profileId,'walking through the portal preserves the shared profile');
  await b.evaluate(()=>{__skyHall.prepare();__skyHall.cross();});await b.waitForURL('**/skywars/**');await b.waitForSelector('#lobbyTeams .skySeat');

  offset+=15000;await new Promise(r=>setTimeout(r,1200));offset+=15010;
  await a.waitForFunction(()=>globalThis.__skyTest?.get().active);await b.waitForFunction(()=>globalThis.__skyTest?.get().active);
  const first=await a.evaluate(()=>__skyTest.get()),peer=await b.evaluate(()=>__skyTest.get());assert.equal(first.match,peer.match);assert.equal(first.actors.length,15);assert.notEqual(first.player.x,peer.player.x,'players start on separate islands');assert.equal(await a.locator('#hotbar .slot').count(),10);assert.equal(await a.locator('#hotbar .key').last().textContent(),'0');
  const slotRows=await a.locator('#hotbar .slot').evaluateAll(slots=>slots.map(s=>s.getBoundingClientRect().top));assert(slotRows.every(y=>Math.abs(y-slotRows[0])<1),'ten slots remain in one row');
  await a.bringToFront();if(await a.locator('#pause').isVisible())await a.click('#resume');
  await a.evaluate(()=>{const s=__skyTest.get();__skyTest.view(Math.atan2(s.player.x-.5,s.player.z-43.5),-.8);});await a.keyboard.press('e');
  await a.waitForFunction(()=>__skyTest.get().inventory[0]?.id!=='woodSword');await a.waitForFunction(()=>__skyTest.get().chests[1].remaining===0);await b.waitForFunction(()=>__skyTest.get().chests[1].remaining===0);
  await a.keyboard.press('0');assert.equal(await a.evaluate(()=>__skyTest.get().selected),9);
  await a.keyboard.press('1');const before=await a.evaluate(()=>__skyTest.get().player.x);await a.keyboard.down('d');await a.waitForTimeout(300);await a.keyboard.up('d');await a.waitForFunction(x=>Math.abs(__skyTest.get().player.x-x)>.3,before);
  const movedX=await a.evaluate(()=>__skyTest.get().player.x);await b.waitForFunction(({id,x})=>__skyTest.get().actors.some(p=>p.id===id&&Math.abs(p.x-x)<.3),{id:first.id,x:movedX});
  await a.screenshot({path:path.join(root,'test-results/skywars-match.png')});
  await a.keyboard.press('Escape');await a.waitForSelector('#pause:not(.hidden)');assert(!(await a.locator('#returnHallPause').isDisabled()),'solo matches allow early return');
  const row=sqlite.prepare('SELECT data FROM sky_rooms WHERE id=?').get(first.match),data=JSON.parse(row.data),engine=createEngine();engine.load(data.engine);for(const actor of engine.inspect().bots)if(actor.team!==0){actor.hp=0;actor.respawn=Infinity;}engine.step(1/30);data.engine=engine.save();sqlite.prepare('UPDATE sky_rooms SET data=?,version=version+1 WHERE id=?').run(JSON.stringify(data),first.match);
  await a.route('https://vibegame-skygarden-lobby.hzhou8.chatgpt.site/**',r=>r.fulfill({contentType:'text/html',body:'<h1>Returned to game hall</h1>'}));
  await a.waitForURL('https://vibegame-skygarden-lobby.hzhou8.chatgpt.site/**',{timeout:15000});assert.equal(new URL(a.url()).searchParams.get('room'),room);assert.equal(new URL(a.url()).searchParams.get('resume'),'1');
  assert.deepEqual(errors,[]);console.log('PASS SkyWars browser: colorful portals, actual slot-3 crossing, same-room friends, bot-filled match, ten slots/0 key, E shared-chest loot, remote movement, solo exit and automatic original-hall return.');
 }finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));sqlite.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
