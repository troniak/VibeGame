// Uses the real TensorFlow library from its CDN. Only body detection is simulated: the grey level of the
// picture stands for knee bend, so uploads, seeking, labels, training and play are all exercised.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'../squat'),artifacts=path.resolve(__dirname,'../test-results/squat');fs.mkdirSync(artifacts,{recursive:true});
const TYPES={'.html':'text/html','.js':'text/javascript','.css':'text/css'};
const server=http.createServer((req,res)=>{let f=new URL(req.url,'http://x').pathname;if(f.endsWith('/'))f+='index.html';const file=path.join(root,f);
 if(!file.startsWith(root)||!fs.existsSync(file)){res.writeHead(404);return res.end();}res.writeHead(200,{'Content-Type':TYPES[path.extname(file)]||'application/octet-stream'});res.end(fs.readFileSync(file));});
function fakeBodies(){
 window.addEventListener('DOMContentLoaded',()=>{
  if(!window.tmPose)return;
  tmPose.CustomPoseNet.prototype.estimatePose=async canvas=>{
   if(window.__nobody)return {pose:undefined,posenetOutput:new Float32Array(60)};
   const v=canvas.getContext('2d').getImageData(128,128,1,1).data[0],knee=window.__knee??(v>170?172:v>85?125:88),r=Math.PI/180;
   const k={x:128,y:170},a={x:128,y:230},h={x:128-60*Math.sin(knee*r),y:170+60*Math.cos(knee*r)},s={x:h.x+20,y:h.y-70};
   const seen={leftShoulder:s,leftHip:h,leftKnee:k,leftAnkle:a,leftElbow:s,leftWrist:s},parts=['nose',...['Eye','Ear','Shoulder','Elbow','Wrist','Hip','Knee','Ankle'].flatMap(p=>['left'+p,'right'+p])];
   const keypoints=parts.map(part=>({part,position:seen[part]||{x:0,y:0},score:seen[part]?.9:0}));
   const n=knee>150?0:knee>105?1:window.__lunge?3:2;return {pose:{score:.9,keypoints},posenetOutput:Float32Array.from({length:60},(_,i)=>(i%4===n?1:0)+Math.random()*.1)};
  };
  tmPose.createTeachable=async()=>new tmPose.CustomPoseNet({},{}, {tfjsVersion:'1.3.1',packageVersion:'0.8.6',packageName:'@teachablemachine/pose',labels:[]});
 });
}
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}/`;let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const context=await browser.newContext({viewport:{width:1120,height:800}}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(fakeBodies);
  const back=origin+'?room=ABC234&resume=1';await page.goto(origin+'?return='+encodeURIComponent(back));
  assert.equal(await page.getAttribute('.hall','href'),back);await page.screenshot({path:path.join(artifacts,'menu.png')});

  // Practice without a camera: one full squat, then one shallow squat.
  await page.click('#demo');await page.waitForFunction(()=>document.querySelector('#message').textContent==='Squat!');
  await page.keyboard.down('Space');await page.waitForTimeout(1100);await page.screenshot({path:path.join(artifacts,'battle.png')});await page.keyboard.up('Space');
  await page.waitForFunction(()=>Number(document.querySelector('#score').textContent)>=200);assert.equal(await page.textContent('#combo'),'1');
  await page.waitForTimeout(700);await page.click('#quit');await page.waitForSelector('#results:not([hidden])');assert.match(await page.textContent('#stats'),/1 of 1/);await page.screenshot({path:path.join(artifacts,'results.png')});

  // Record a clip with two full squats and one half squat, then upload it.
  const bytes=await page.evaluate(async()=>{
   const c=document.createElement('canvas');c.width=320;c.height=240;const g=c.getContext('2d'),rec=new MediaRecorder(c.captureStream(30),{mimeType:'video/webm;codecs=vp8'}),parts=[];rec.ondataavailable=e=>parts.push(e.data);
   const plan=[[230,1.2],[30,1.2],[230,1.2],[128,1.2],[230,1.2],[30,1.2],[230,1.2]],total=plan.reduce((n,p)=>n+p[1],0);rec.start();const t0=performance.now();
   await new Promise(done=>{const id=setInterval(()=>{let t=(performance.now()-t0)/1000;if(t>=total){clearInterval(id);return done();}for(const [v,d]of plan){if(t<d){g.fillStyle=`rgb(${v},${v},${v})`;g.fillRect(0,0,320,240);break;}t-=d;}},15);});
   await new Promise(r=>{rec.onstop=r;rec.stop();});return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
  });
  await page.click('#back');await page.click('#studio');await page.waitForSelector('#file');
  await page.setInputFiles('#file',{name:'bad.mp4',mimeType:'video/mp4',buffer:Buffer.from('not a video')});await page.waitForFunction(()=>/not supported/.test(document.querySelector('#status').textContent));assert(await page.isDisabled('#analyze'));
  await page.setInputFiles('#file',{name:'squats.webm',mimeType:'video/webm',buffer:Buffer.from(bytes)});await page.waitForFunction(()=>document.querySelector('#status').textContent==='Ready to analyze.');
  await page.click('#analyze');await page.waitForFunction(()=>document.querySelector('#status').textContent==='Analysis complete.',null,{timeout:90000});
  const reps=await page.locator('#reps button').allTextContents();assert.deepEqual(reps.map(r=>r.split(': ')[1].split(',')[0]),['Good squat','Half squat','Good squat']);
  await page.screenshot({path:path.join(artifacts,'studio.png'),fullPage:true});

  // Save as the expert, then compare a second clip. The same video is never scored against itself.
  await page.click('#expert');assert.match(await page.textContent('#expert-status'),/Saved 2 expert/);assert.match(await page.textContent('#experts'),/Good squat \(2\)/);assert(!/match/.test(await page.textContent('#reps')));
  await page.setInputFiles('#file',{name:'student.webm',mimeType:'video/webm',buffer:Buffer.from(bytes)});await page.waitForFunction(()=>document.querySelector('#status').textContent==='Ready to analyze.');
  await page.click('#analyze');await page.waitForFunction(()=>document.querySelector('#status').textContent==='Analysis complete.',null,{timeout:90000});
  const scores=(await page.locator('#reps button').allTextContents()).map(r=>Number(/(\d+)% match/.exec(r)[1]));assert(scores[0]>=90&&scores[2]>=90&&scores[1]<scores[0]-10,scores.join());assert.match(await page.textContent('#stats'),/Expert match/);

  // Correct one label, undo it, and train. Fine-tuning needs a real model.
  const first=page.locator('#segments select').nth(1);await first.selectOption('half');assert.match((await page.locator('#reps button').allTextContents())[0],/Half squat/);await page.locator('#segments select').nth(1).selectOption('good');
  await page.click('#train');await page.waitForFunction(()=>/Add a labeled video/.test(document.querySelector('#result').textContent));
  for(let i=0;i<2;i++){await page.click('#add');await page.waitForFunction(n=>document.querySelector('#set').textContent.startsWith(n+' training'),i+1,{timeout:60000});}
  await page.selectOption('#base','current');await page.click('#train');await page.waitForFunction(()=>/not a trainable/.test(document.querySelector('#result').textContent));
  await page.selectOption('#base','new');await page.click('#train');await page.waitForFunction(()=>/^Trained/.test(document.querySelector('#result').textContent),null,{timeout:120000});
  const result=await page.textContent('#result');assert(Number(/(\d+)%/.exec(result)[1])>=90,result);assert.equal(await page.inputValue('#source'),'trained');
  // Samples and the trained model survive a reload; the model analyzes video and can be fine-tuned.
  await page.reload();await page.waitForFunction(()=>document.querySelector('#set').textContent.startsWith('2 training'));assert.equal(await page.inputValue('#source'),'trained');
  await page.setInputFiles('#file',{name:'squats.webm',mimeType:'video/webm',buffer:Buffer.from(bytes)});await page.waitForFunction(()=>document.querySelector('#status').textContent==='Ready to analyze.');
  await page.click('#analyze');await page.waitForFunction(()=>document.querySelector('#status').textContent==='Analysis complete.',null,{timeout:90000});
  assert.equal(await page.locator('#reps button').count(),3,(await page.locator('#reps button').allTextContents()).join());
  await page.selectOption('#base','current');await page.click('#train');await page.waitForFunction(()=>/^Trained/.test(document.querySelector('#result').textContent),null,{timeout:120000});
  const files=[];page.on('download',d=>files.push(d.suggestedFilename()));await page.click('#download');for(let i=0;i<50&&files.length<3;i++)await page.waitForTimeout(100);assert.deepEqual(files.sort(),['metadata.json','model.json','model.weights.bin']);

  // Teach a move of our own: the dark frames become Lunge, are added to the existing model, then recognised.
  await page.selectOption('#source','blank');await page.click('#analyze');await page.waitForFunction(()=>/Analyzing/.test(document.querySelector('#status').textContent));await page.waitForFunction(()=>document.querySelector('#status').textContent==='Analysis complete.',null,{timeout:90000});
  assert.equal(await page.locator('#reps button').count(),0);await page.fill('#move-name','Lunge');await page.click('#new-move button');assert.equal(await page.inputValue('#range-pose'),'~Lunge');
  const mark=async(id,t)=>{await page.evaluate(t=>new Promise(r=>{const v=document.querySelector('#video');v.addEventListener('seeked',r,{once:true});v.currentTime=t;}),t);await page.click(id);};
  for(const [a,b]of [[1.5,2.2],[6.4,7]]){await page.selectOption('#range-pose','~Lunge');await mark('#from',a);await mark('#to',b);await page.click('#apply');}assert.match((await page.locator('#reps button').allTextContents()).join(),/^1: Lunge/);
  await page.evaluate(()=>{window.__lunge=true;});await page.click('#add');await page.waitForFunction(()=>document.querySelector('#set').textContent.startsWith('3 '));await page.click('#add');await page.waitForFunction(()=>/4 training.*Lunge \d/.test(document.querySelector('#set').textContent));
  await page.selectOption('#source','trained');await page.selectOption('#base','current');await page.click('#train');await page.waitForFunction(()=>/^Preparing|^Training/.test(document.querySelector('#result').textContent));await page.waitForFunction(()=>/^Trained/.test(document.querySelector('#result').textContent),null,{timeout:120000});
  await page.click('#analyze');await page.waitForFunction(()=>/Analyzing/.test(document.querySelector('#status').textContent));await page.waitForFunction(()=>document.querySelector('#status').textContent==='Analysis complete.',null,{timeout:90000});
  const learned=await page.locator('#reps button').allTextContents();assert.equal(learned.filter(r=>/Lunge/.test(r)).length,2,learned.join());await page.screenshot({path:path.join(artifacts,'moves.png'),fullPage:true});

  // Camera play with the trained model.
  await page.click('#game');await page.evaluate(()=>{window.__knee=172;window.__nobody=true;});assert.equal(await page.inputValue('#source'),'trained');await page.click('#play');
  await page.waitForSelector('#camera:not([hidden])');await page.waitForTimeout(1500);assert.equal(await page.textContent('#error'),'');await page.evaluate(()=>{window.__nobody=false;});
  await page.waitForFunction(()=>document.querySelector('#message').textContent==='Squat or Lunge!',null,{timeout:60000});await page.evaluate(()=>{window.__knee=88;});await page.waitForFunction(()=>document.querySelector('#pose').textContent==='Good squat');await page.waitForTimeout(1000);
  await page.evaluate(()=>{window.__knee=172;});await page.waitForFunction(()=>Number(document.querySelector('#score').textContent)>=100);assert.match(await page.textContent('#message'),/% match/);const before=Number(await page.textContent('#score'));
  await page.evaluate(()=>{window.__knee=88;window.__lunge=true;});await page.waitForFunction(()=>document.querySelector('#pose').textContent==='Lunge');await page.waitForTimeout(900);await page.evaluate(()=>{window.__knee=172;});await page.waitForFunction(n=>Number(document.querySelector('#score').textContent)>=n+120,before);await page.screenshot({path:path.join(artifacts,'camera.png')});
  await page.setViewportSize({width:390,height:720});await page.waitForTimeout(200);await page.screenshot({path:path.join(artifacts,'mobile.png')});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.click('#quit');await page.waitForSelector('#results:not([hidden])');
  assert.deepEqual(errors,[]);console.log('PASS Squat Smash browser: practice, upload, analysis, corrections, expert match, training, fine-tuning, a new move, export, camera play and mobile layout.');
 }finally{await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
