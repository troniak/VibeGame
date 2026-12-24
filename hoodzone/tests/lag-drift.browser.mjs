/** Real browser keys + production NetClient/Predictor + authoritative Match behind delayed WebSockets. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer } from 'vite';
import { GameServer } from '../server/src/net/GameServer.ts';
import { Match } from '../server/src/match/Match.ts';
import { createMoveState } from '../shared/src/movement.ts';
import { PropColliders } from '../shared/src/colliders.ts';
const require=createRequire(import.meta.url),{chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=fileURLToPath(new URL('..',import.meta.url));
const bridge={config:{seed:1,size:100},size:100,half:50,pois:[],river:[],riverHalfWidth:0,roads:[],bridges:[],buildings:[],heightAt:x=>x<=2?2:-20,surfaceAt:x=>x<=2?2:-20,riverDistance:()=>1e9,isLand:()=>true,treeSpots:()=>[]};
const game=new GameServer({port:0,botFactory:id=>({id,think:v=>({seq:0,dt:v.dt,buttons:0,yaw:0,pitch:0,slot:0,viewTick:v.tick})}),matchFactory:opts=>{
 const match=new Match({...opts,islandSize:100});
 Object.assign(match,{island:bridge,props:new PropColliders(50)});
 for(const spec of opts.players){const p=match.inspect(spec.id);Object.assign(p.move,createMoveState(bridge,spec.bot?-20:1.35,spec.bot?-20:0));}
 return match;
}});
let vite,browser,proxy;const peers=new Set(),timers=new Set();
const schedule=(fn,ms)=>{const timer=setTimeout(()=>{timers.delete(timer);fn();},ms);timers.add(timer);};
try{
 const gamePort=await game.start();proxy=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise(r=>proxy.once('listening',r));let lag=125;
 proxy.on('connection',client=>{const upstream=new WebSocket('ws://127.0.0.1:'+gamePort+'/ws'),waiting=[];peers.add(client);peers.add(upstream);
  client.on('message',data=>{const text=String(data);schedule(()=>{if(upstream.readyState===1)upstream.send(text);else if(upstream.readyState===0)waiting.push(text);},lag);});
  upstream.on('open',()=>{for(const text of waiting)upstream.send(text);});
  upstream.on('message',data=>{const text=String(data);schedule(()=>{if(client.readyState===1)client.send(text);},lag);});
  client.on('close',()=>upstream.close());upstream.on('close',()=>{if(client.readyState<2)client.close();});upstream.on('error',()=>client.close());
 });
 const html=`<!doctype html><canvas id="keys" tabindex="0"></canvas><script type="module">
 import {Input} from '/src/game/input.ts';import {Predictor} from '/src/net/prediction.ts';import {NetClient} from '/src/net/NetClient.ts';import {BTN,DEFAULT_LOBBY_CONFIG} from '/@fs/${root}/shared/src/protocol.ts';
 const bridge={size:100,half:50,buildings:[],heightAt:x=>x<=2?2:-20,surfaceAt:x=>x<=2?2:-20};
 const input=new Input(document.querySelector('canvas')),net=new NetClient('ws://127.0.0.1:${proxy.address().port}',{id:'guest_'+Math.random().toString(36).slice(2).padEnd(16,'x'),callsign:'Drift Tester'});let pred,snapshot,ended=false,started=false,timer,previous=performance.now();
 const opts={ads:false,speedScale:1,canSprint:true};
 net.on('lobby',()=>{if(!started){started=true;net.send({t:'startLobby'});}});
 net.on('snapshot',msg=>{snapshot=msg.snap;if(!pred){pred=new Predictor(bridge,snapshot.self.move);pred.reset(snapshot.self.move,snapshot.self.ack);}else pred.reconcile(snapshot.self,opts);});
 net.on('matchEnd',()=>ended=true);await net.connect();net.send({t:'createLobby',config:{...DEFAULT_LOBBY_CONFIG,maxPlayers:10,visibility:'private'}});
 timer=setInterval(()=>{const now=performance.now(),dt=Math.min(.05,(now-previous)/1000);previous=now;if(pred){const buttons=(input.down('KeyD')?BTN.right:0)|(input.down('KeyW')?BTN.forward:0);const next=pred.createInput({dt,buttons,yaw:0,pitch:0,slot:0,viewTick:snapshot.tick},opts);net.send({t:'input',inputs:[next]});pred.update(dt);}input.endFrame();},1000/60);
 globalThis.__drift={get(){return pred?{position:{...pred.state},render:pred.renderPosition(),server:snapshot.self.move,ack:snapshot.self.ack,hp:snapshot.self.vitals.hp,ended,status:net.status,pending:pred.pendingCount}:null;},blur(){window.dispatchEvent(new Event('blur'));},close(){clearInterval(timer);net.close();input.dispose();}};
 </script>`;
 vite=await createServer({root:root+'/client',configFile:root+'/client/vite.config.ts',server:{host:'127.0.0.1',port:0},plugins:[{name:'lag-drift-harness',configureServer(server){server.middlewares.use('/__drift',(_req,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});}}]});await vite.listen();
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const results=[];
 for(const ms of [125,250,500]){
  lag=ms;const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+vite.httpServer.address().port+'/__drift');await page.waitForFunction(()=>globalThis.__drift?.get(),{timeout:20000});await page.locator('canvas').focus();
  await page.keyboard.down('KeyD');await page.waitForTimeout(150);await page.keyboard.up('KeyD');
  const stopped=await page.evaluate(()=>__drift.get());await page.waitForTimeout(ms*4+1100);const settled=await page.evaluate(()=>__drift.get());
  const drift=Math.abs(settled.render.x-stopped.render.x);
  assert(drift<.015,'no creeping after release: '+JSON.stringify({ms,stopped,settled}));assert(settled.position.x<2&&settled.position.y===2&&settled.position.grounded,'stays on bridge');assert(Math.abs(settled.server.x-settled.position.x)<.015,'authoritative server agrees');assert.equal(settled.hp,100);assert(!settled.ended);assert.deepEqual(errors,[]);
  // Window blur also clears held movement without relying on a later keyup.
  await page.keyboard.down('KeyW');await page.waitForTimeout(80);await page.evaluate(()=>__drift.blur());const blurred=await page.evaluate(()=>__drift.get());await page.waitForTimeout(ms*2+200);const afterBlur=await page.evaluate(()=>__drift.get());assert(Math.abs(afterBlur.render.z-blurred.render.z)<.015,'blur stops stale walking');await page.keyboard.up('KeyW');
  results.push({roundTripMs:ms*2,postReleaseDrift:drift,clientX:settled.position.x,serverX:settled.server.x,blurStopped:true});await page.evaluate(()=>__drift.close());await page.close();
 }
 console.log(JSON.stringify({authoritativeBridgeStops:results}));
}finally{for(const timer of timers)clearTimeout(timer);for(const peer of peers)peer.terminate();await browser?.close();await vite?.close();if(proxy)await new Promise(r=>proxy.close(r));await game.stop();}
