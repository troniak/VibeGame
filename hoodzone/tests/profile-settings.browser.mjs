import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { GameServer } from '../server/src/net/GameServer.ts';

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
const {createServer}=await import(pathToFileURL(root+'/node_modules/vite/dist/node/index.js').href);
let clock=1000;
const game=new GameServer({port:0,clock:{now:()=>clock}});
const port=await game.start();
let browser,vite,debugPage;
const debugErrors=[];
try{
 vite=await createServer({root:root+'/client',configFile:root+'/client/vite.config.ts',server:{host:'127.0.0.1',port:0,proxy:{'/ws':{target:'ws://127.0.0.1:'+port,ws:true}}},plugins:[{
  name:'test-only-inspection',enforce:'pre',transform(code,id){
   if(id===root+'/client/src/main.ts')return code.replace('  const timer = new THREE.Timer();',`  globalThis.__profileSettings={read(){return{settings:{...settings},cameraFov:camera.fov,audioVolume:audio.volume,pixelRatio:renderer.getPixelRatio(),antialias:renderer.getContext().getContextAttributes().antialias,name:net?.welcome?.name,id:net?.welcome?.id,status:net?.status,queue:lobby.lobby};}};\n  const timer = new THREE.Timer();`);
  }
 }]});
 await vite.listen();
 const origin='http://127.0.0.1:'+vite.httpServer.address().port;
 const entry=origin+'/?server='+encodeURIComponent('ws://127.0.0.1:'+port+'/ws');
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const context=await browser.newContext({viewport:{width:1000,height:750}}),page=await context.newPage(),errors=[];
 debugPage=page;page.on('pageerror',e=>{errors.push(e.message);debugErrors.push(e.message);});page.on('console',m=>{if(m.type()==='error')debugErrors.push(m.text().slice(0,400));});
 const ready=async p=>{await p.waitForFunction(()=>globalThis.__profileSettings?.read().status==='online',{timeout:30000});};
 await page.goto(entry);await ready(page);
 const initialId=await page.evaluate(()=>__profileSettings.read().id);
 await page.getByRole('textbox',{name:'Player name',exact:true}).fill('Classmate One');
 await page.getByRole('textbox',{name:'Player name',exact:true}).press('Enter');
 await page.waitForFunction(()=>__profileSettings.read().name==='Classmate One');
 await page.getByRole('button',{name:'Settings',exact:true}).click();
 assert(await page.getByRole('slider',{name:'Volume',exact:true}).isEnabled());
 const sliders={Volume:'0.24','Field of view':'92',Sensitivity:'1.65','ADS sensitivity':'0.55'};
 for(const [name,value]of Object.entries(sliders))await page.getByRole('slider',{name,exact:true}).evaluate((input,value)=>{input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));},value);
 await page.getByRole('checkbox',{name:'Invert Y',exact:true}).check();
 await page.getByRole('checkbox',{name:'Show FPS',exact:true}).check();
 await page.getByRole('button',{name:'low',exact:true}).click();
 const live=await page.evaluate(()=>__profileSettings.read());
 assert.equal(live.settings.volume,.24);assert.equal(live.audioVolume,.24);assert.equal(live.cameraFov,92);assert.equal(live.settings.sensitivity,1.65);assert.equal(live.settings.adsSensitivity,.55);assert.equal(live.settings.quality,'low');assert(live.settings.invertY&&live.settings.showFps);assert.equal(live.pixelRatio,1);
 assert.equal(await page.getByRole('status').last().textContent(),'Saved automatically.');
 await page.getByRole('button',{name:'Back to lobby',exact:true}).click();
 await page.reload();await ready(page);
 const restored=await page.evaluate(()=>__profileSettings.read());
 assert.deepEqual(restored.settings,live.settings);assert.equal(restored.id,initialId);assert.equal(restored.name,'Classmate One');assert.equal(restored.antialias,false);assert.equal(restored.audioVolume,.24);assert.equal(restored.cameraFov,92);
 await page.getByRole('button',{name:'Settings',exact:true}).click();
 for(const [name,value]of Object.entries(sliders))assert.equal(await page.getByRole('slider',{name,exact:true}).inputValue(),value);
 await page.getByRole('button',{name:'Back to lobby',exact:true}).click();
 const hall=entry+'&return='+encodeURIComponent('https://vibegame-skygarden-lobby.hzhou8.chatgpt.site/?room=ABC234&resume=1');
 await page.goto(hall);await ready(page);await page.waitForFunction(()=>__profileSettings.read().queue?.hallRoom==='ABC234');
 const peerContext=await browser.newContext({viewport:{width:850,height:700}});
 await peerContext.addInitScript(()=>localStorage.setItem('hoodzone.settings',JSON.stringify({quality:'low'})));
 const peer=await peerContext.newPage();peer.on('pageerror',e=>errors.push(e.message));await peer.goto(hall);await ready(peer);
 await page.waitForFunction(()=>__profileSettings.read().queue?.members.length===2);
 const before=await page.evaluate(()=>__profileSettings.read());
 const name=page.getByRole('textbox',{name:'Player name',exact:true});await name.fill('Name in progress');
 clock+=1000;await page.waitForTimeout(1200);
 assert.equal(await name.inputValue(),'Name in progress');assert(await name.evaluate(input=>input===document.activeElement));
 await name.fill('Classmate Nova');await name.press('Enter');
 await page.waitForFunction(()=>__profileSettings.read().name==='Classmate Nova');
 await peer.waitForFunction(()=>__profileSettings.read().queue?.members.some(p=>p.name==='Classmate Nova'));
 const after=await page.evaluate(()=>__profileSettings.read());
 assert.equal(after.id,before.id);assert.equal(after.queue.id,before.queue.id);assert.equal(after.queue.members.length,2);assert.equal(after.queue.config.maxPlayers,25);assert(after.queue.countdown<=before.queue.countdown);
 await peerContext.close();
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({customNameSavedAndReloaded:true,queueRenameVisibleToFriend:true,queueSeatAndCountdownPreserved:true,typingSurvivesCountdownRefresh:true,settingsAppliedImmediately:true,settingsSurviveReload:true,volumeEnabled:true,liveAudioAndFovApplied:true,qualityAppliedAfterReload:true}));
}catch(error){console.log(JSON.stringify({errors:debugErrors,page:debugPage?await debugPage.evaluate(()=>({body:document.body.innerText.slice(0,1000),hook:typeof globalThis.__profileSettings,state:globalThis.__profileSettings?.read()})).catch(()=>null):null}));throw error;}finally{await browser?.close();await game.stop();await vite?.close();}
