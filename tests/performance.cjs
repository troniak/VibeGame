const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..');
const hook=`globalThis.__meshTest={run(){
 rebuild();const baseline=meshCount;
 const reference=()=>{let n=0;for(const b of world.values())for(const f of FACES)if(!at(b.x+f.d[0],b.y+f.d[1],b.z+f.d[2]))n+=6;return n;};
 const results={world:world.size,initialMatches:baseline===reference()};
 setEdit(59,20,0,2);setEdit(60,20,0,2);rebuild();results.seam=meshCount-baseline;
 setEdit(59,20,0,null);rebuild();results.exposed=meshCount-baseline;
 applySharedEdits({});rebuild();results.rollback=meshCount===baseline;
 applySharedEdits({'59,20,0':2});rebuild();applySharedEdits({'59,20,0':2});results.unchanged=dirtyChunks.size===0;
 online.pending=[{type:'place',x:60,y:20,z:0,block:2}];applySharedEdits({});results.pending=at(60,20,0)?.id===2;
 online.pending=[];applySharedEdits({});rebuild();results.pendingRollback=meshCount===baseline;
 const samples=[];let maxCells=0,maxChunks=0;
 for(let i=0;i<20;i++){setEdit(1,8,12,i%2?2:0);maxChunks=Math.max(maxChunks,[...dirtyChunks].filter(k=>chunks.has(k)).length);maxCells=Math.max(maxCells,[...dirtyChunks].reduce((n,k)=>n+(chunks.get(k)?.cells.size||0),0));let t=performance.now();rebuild();samples.push(performance.now()-t);}
 results.rebuildMs=samples;results.maxCells=maxCells;results.maxChunks=maxChunks;
 applySharedEdits({});rebuild();results.finalMatches=meshCount===reference();
 const draw=gl.drawArrays.bind(gl);let calls=0;gl.drawArrays=(...args)=>{calls++;draw(...args);};drawChunks(ID);gl.drawArrays=draw;
 results.visibleChunks=calls;results.totalChunks=chunks.size;return results;
}};`;
(async()=>{
 const server=http.createServer((req,res)=>{const f=req.url==='/'?'index.html':req.url.slice(1).split('?')[0];if(!['index.html','style.css','game.js','world.js','game-catalog.json'].includes(f)){res.writeHead(404);res.end();return;}let body=fs.readFileSync(path.join(root,f),'utf8');if(f==='game.js')body=body.replace('// TEST_HOOK',hook);res.setHeader('Content-Type',f.endsWith('.js')?'text/javascript':f.endsWith('.css')?'text/css':f.endsWith('.json')?'application/json':'text/html');res.end(body);});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
 try{
  browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),args:['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>globalThis.__meshTest);
  const r=await page.evaluate(()=>__meshTest.run());assert(r.initialMatches&&r.finalMatches,'chunk meshes match all exposed world faces');assert.equal(r.seam,60,'adjacent cubes across chunk border hide their shared face');assert.equal(r.exposed,36,'mining reveals the neighboring face');assert(r.rollback&&r.unchanged&&r.pending&&r.pendingRollback,'server snapshots preserve pending edits and roll back rejected edits without rebuilding unchanged cells');assert(r.maxCells<r.world/8,'one edit visits a small part of the map');assert(r.maxChunks<=4,'only adjacent chunks rebuild');assert(r.visibleChunks>0&&r.visibleChunks<r.totalChunks,'offscreen chunks are culled');assert.deepEqual(errors,[]);
  console.log('PASS incremental meshes, chunk seams, mining, authoritative rollback, pending edits, unchanged snapshots and frustum culling.');
  console.log(JSON.stringify(r));
 }finally{await browser?.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
