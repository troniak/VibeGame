// VibeGame lobby. Voxel renderer and pixel textures adapted from Maggie's Bedwars Recreation.
// No external dependencies: open index.html directly or serve this directory.
(() => {
'use strict';
const $=id=>document.getElementById(id);
const canvas=$('game');
const gl=canvas.getContext('webgl',{antialias:false,alpha:false});
if(!gl){$('error').hidden=false;return;}
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const TILE={stone:0,dirt:1,grass:2,grassSide:3,log:4,plank:5,endstone:6,obsidian:7,red:8,blue:9,green:10,yellow:11,bedRed:12,bedBlue:13,bedGreen:14,bedYellow:15,gold:16,iron:17,diamond:18,emerald:19,leaves:20,skin:21,dark:22,white:23,tnt:24,glass:25,logtop:26,brown:27};
const BLOCKS={0:{name:'Stone',tile:0,hard:2.1},1:{name:'Dirt',tile:1,hard:.65},2:{name:'Grass',tile:3,top:2,bottom:1,hard:.65},4:{name:'Oak log',tile:4,top:26,bottom:26,hard:2},5:{name:'Oak planks',tile:5,hard:1.5},6:{name:'End stone',tile:6,hard:3},7:{name:'Obsidian',tile:7,hard:8},8:{name:'Red wool',tile:8,hard:.55},9:{name:'Blue wool',tile:9,hard:.55},10:{name:'Green wool',tile:10,hard:.55},11:{name:'Yellow wool',tile:11,hard:.55},12:{name:'Red bed',tile:12,hard:.65},13:{name:'Blue bed',tile:13,hard:.65},14:{name:'Green bed',tile:14,hard:.65},15:{name:'Yellow bed',tile:15,hard:.65},16:{name:'Gold block',tile:16,hard:2},17:{name:'Iron block',tile:17,hard:2},18:{name:'Diamond block',tile:18,hard:3},19:{name:'Emerald block',tile:19,hard:3},20:{name:'Leaves',tile:20,hard:.3},22:{name:'Stone bricks',tile:22,hard:3},23:{name:'Quartz',tile:23,hard:2},24:{name:'TNT',tile:24,hard:.3},25:{name:'Glass',tile:25,hard:.3},28:{name:'Ender chest',tile:28,hard:999}};
const ITEMS={grass:{name:'Grass',block:2},stone:{name:'Stone',block:0},planks:{name:'Oak planks',block:5},bricks:{name:'Stone bricks',block:22},leaves:{name:'Leaves',block:20},glass:{name:'Glass',block:25},gold:{name:'Gold block',block:16},pick:{name:'Iron pickaxe',tool:'pick'},fireball:{name:'Firework wand'},compass:{name:'Lobby compass'}};
const SLOTS=Object.keys(ITEMS);
const HOSTED=Boolean(window.VIBE_HOSTED);
const online={session:null,connected:false,peers:new Map(),pending:[],nextAction:1,version:-1,busy:false,sharedEdits:{},teleport:null,lastError:0};
let lastPortalPosition=null,portalCooldown=2;
let catalog={"schema":1,"slots":[{"number":1,"id":"bedwars","name":"Bedwars Recreation","status":"ready","url":"https://bedwars-recreation-sky-lobby.hzhou8.chatgpt.site","description":"Step through to queue for 4v4v4v4 Bedwars. Every 16 players start a match immediately; after 30 seconds, bots fill empty spots. Private rooms stay together in their own queue. Match end returns you to the game hall."},{"number":2,"id":"hoodzone","name":"HoodZone","status":"ready","url":"https://vibegame-hoodzone.onrender.com","description":"Online battle royale on Kestrel Isle. Create a private HoodZone lobby and share its six-character code with your friend, or join Quick Play. Choose Duos to team up; bots fill the remaining spots."},{"number":3,"id":"skywars","name":"SkyWars","status":"ready","url":"https://vibegame-skygarden-lobby.hzhou8.chatgpt.site/skywars/","description":"Solo free-for-all SkyWars: 16 players, separate islands, loot chests and one life. Last player alive wins. Full groups start immediately; bots fill after 30 seconds. Overflow gets separate matches. Return to the hall at any time."},{"number":4,"id":"pvp","name":"Arena PvP","status":"ready","url":"https://vibegame-skygarden-lobby.hzhou8.chatgpt.site/pvp/","description":"Twenty-player PvP: Singles free-for-all or ten Duos. One life; last player or duo standing wins. Full groups start immediately, bots fill after 30 seconds, and overflow gets separate matches."},{"number":5,"id":"squat","name":"Squat Smash","status":"ready","url":"https://vibegame-squat.onrender.com","description":"Defeat blocky monsters with real squats, or teach the game your own moves. Your webcam checks depth, form and rhythm. Upload exercise videos to analyze them or train the model. Video stays on your device, and you can practice without a camera."}]};
let seed=2379; function rng(){seed=(Math.imul(seed,1664525)+1013904223)|0;return(seed>>>0)/4294967296;}
function textureAtlas(){let c=document.createElement('canvas');c.width=128;c.height=64;let p=c.getContext('2d');const base=['#8e9094','#84603d','#79ad45','#8b6842','#745436','#c09b60','#dacf93','#302440','#c84451','#427bd1','#59a449','#dac24d','#c73545','#356dd2','#4b9e41','#d4b33e','#e4b541','#d4dce2','#4dc9d3','#29b778','#4d853c','#b78059','#687684','#f1ede0','#d7523f','#b8e5ec','#b68a50','#54351f','#292944'];
for(let t=0;t<29;t++){let ox=t%8*16,oy=Math.floor(t/8)*16;p.fillStyle=base[t];p.fillRect(ox,oy,16,16);for(let y=0;y<16;y++)for(let x=0;x<16;x++){let n=rng();p.fillStyle=n<.5?'rgba(0,0,0,'+(n*.26)+')':'rgba(255,255,255,'+((n-.5)*.3)+')';p.fillRect(ox+x,oy+y,1,1);}
if(t===3){p.fillStyle='#69a33d';p.fillRect(ox,oy,16,4);for(let x=0;x<16;x+=2)p.fillRect(ox+x,oy+3,2,2+Math.floor(rng()*3));}
if(t===4){p.fillStyle='#48391e77';for(let x=1;x<16;x+=4)p.fillRect(ox+x,oy,2,16);}
if(t===5||t===22){p.fillStyle='#0004';for(let y=0;y<16;y+=4){p.fillRect(ox,oy+y,16,1);p.fillRect(ox+(y%8===0?4:11),oy+y,1,4);}}
if(t===26){p.strokeStyle='#704a2b';for(let v=2;v<8;v+=2)p.strokeRect(ox+v+.5,oy+v+.5,15-v*2,15-v*2);}
if(t>=12&&t<=15){p.fillStyle='#f5f0dd';p.fillRect(ox+1,oy+1,14,5);p.fillStyle='#ffffff66';p.fillRect(ox+2,oy+1,12,1);p.fillStyle='#6c472a';p.fillRect(ox,oy+13,16,3);}
if(t===16||t===17||t===18||t===19){p.strokeStyle='#ffffff77';p.strokeRect(ox+.5,oy+.5,15,15);p.fillStyle='#ffffff33';p.fillRect(ox+2,oy+2,11,2);}
if(t===24){p.fillStyle='#e9e3d4';p.fillRect(ox,oy+5,16,6);p.fillStyle='#352725';p.font='bold 6px monospace';p.fillText('TNT',ox+2,oy+10);}
if(t===28){p.fillStyle='#111622';p.fillRect(ox,oy+5,16,2);p.fillRect(ox,oy,2,16);p.fillRect(ox+14,oy,2,16);p.fillStyle='#7d459d';p.fillRect(ox+2,oy+2,12,2);p.fillStyle='#b8c16c';p.fillRect(ox+7,oy+5,3,5);p.fillStyle='#e1dc8c';p.fillRect(ox+8,oy+5,1,3);}
if(t===25){p.strokeStyle='#e6ffff';p.strokeRect(ox+.5,oy+.5,15,15);p.fillRect(ox+3,oy+3,2,5);}}
let tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,c);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);return c;}
const atlas=textureAtlas(),icons={};
function icon(id){if(icons[id])return icons[id];let c=document.createElement('canvas');c.width=c.height=32;let p=c.getContext('2d');p.imageSmoothingEnabled=false;let item=ITEMS[id]||{},col='#dce6e8';
function poly(points,color){p.fillStyle=color;p.beginPath();points.forEach((v,i)=>i?p.lineTo(...v):p.moveTo(...v));p.closePath();p.fill();}
if(item.block!==undefined){let tile=BLOCKS[item.block].tile;let tx=tile%8*16,ty=Math.floor(tile/8)*16;p.drawImage(atlas,tx,ty,16,16,4,5,24,24);p.fillStyle='#0003';p.fillRect(4,24,24,5);p.fillStyle='#ffffff33';p.fillRect(4,5,24,3);}
else if(item.sword){col=['','#9e7949','#a2a6b0','#dfebf2','#50d5d7'][item.sword];poly([[10,23],[8,20],[23,5],[28,4],[27,9],[13,24]],'#273744');poly([[11,21],[24,6],[26,6],[26,8],[13,22]],col);p.fillStyle='#e1b35c';p.fillRect(7,20,3,7);p.fillRect(7,24,7,3);p.fillStyle='#69462c';p.fillRect(4,27,5,4);}
else if(id==='pick'||id==='axe'){poly([[5,28],[8,30],[23,10],[20,8]],'#9c7040');poly(id==='pick'?[[10,7],[13,4],[25,7],[29,14],[26,16],[22,10],[15,9]]:[[15,5],[23,5],[28,11],[23,18],[17,16],[20,11]],'#c4e0ec');}
else if(id==='compass'){poly([[8,4],[24,4],[29,9],[29,24],[24,29],[8,29],[3,24],[3,9]],'#bcc9d5');poly([[9,7],[23,7],[26,10],[26,23],[23,26],[9,26],[6,23],[6,10]],'#263649');poly([[16,7],[20,19],[16,17],[12,19]],'#f26065');poly([[16,25],[12,14],[16,17],[20,14]],'#edf8ff');}
else if(id==='bow'){p.strokeStyle='#9b6d3d';p.lineWidth=4;p.beginPath();p.moveTo(11,3);p.quadraticCurveTo(34,16,11,29);p.stroke();p.strokeStyle='#eee';p.lineWidth=1;p.beginPath();p.moveTo(11,3);p.lineTo(11,29);p.stroke();}
else if(id==='arrow'){p.strokeStyle='#b7955f';p.lineWidth=3;p.beginPath();p.moveTo(6,27);p.lineTo(26,6);p.stroke();poly([[21,5],[28,4],[27,11]],'#dbe6ef');p.fillStyle='#eee';p.fillRect(5,23,4,5);}
else if(id==='apple'){poly([[8,9],[14,7],[17,9],[23,7],[28,12],[27,22],[22,28],[16,26],[11,28],[5,21],[5,13]],'#ffc74f');p.fillStyle='#ffe793';p.fillRect(8,12,4,8);p.fillStyle='#6d8c37';p.fillRect(16,3,9,3);p.fillStyle='#835c30';p.fillRect(15,3,3,7);}
else if(id==='fireball'){poly([[4,24],[6,13],[11,18],[13,5],[18,12],[23,3],[26,17],[29,23],[24,29],[10,29]],'#f17a35');poly([[10,24],[13,16],[16,21],[20,14],[24,24],[21,28],[14,28]],'#ffe77a');}
else if(id.includes('Armor')||id==='protection'){poly([[7,6],[12,4],[13,9],[19,9],[20,4],[25,6],[29,14],[24,17],[23,28],[9,28],[8,17],[3,14]],id==='diamondArmor'?'#66dbe2':'#ccdee9');p.fillStyle='#ffffff66';p.fillRect(11,12,3,11);}
else if(id==='sharp'){poly([[7,27],[9,23],[24,5],[28,4],[27,9],[12,26]],'#69dfe8');p.fillStyle='#f2ce65';p.fillRect(6,23,10,3);p.fillRect(6,26,3,5);}
else if(id==='forge'){p.drawImage(atlas,16,32,16,16,3,3,26,26);}
else if(id==='heal'){p.fillStyle='#ff7183';p.fillRect(12,5,8,23);p.fillRect(5,12,23,8);}
else {let colors={iron:'#d7e4ed',gold:'#ffcd5d',diamond:'#63dce8',emerald:'#54e69e'};col=colors[id]||'#fff';poly([[5,11],[12,5],[24,6],[29,13],[21,26],[11,26],[3,17]],col);poly([[6,11],[13,7],[23,8],[16,14]],'#fff7');}
icons[id]=c.toDataURL();return icons[id];}
const vert=`attribute vec3 aPos;attribute vec2 aUV;attribute float aShade;uniform mat4 uVP;uniform mat4 uModel;uniform vec3 uEye;varying vec2 vUV;varying float vShade;varying float vFog;void main(){vec4 w=uModel*vec4(aPos,1.0);gl_Position=uVP*w;vUV=aUV;vShade=aShade;vFog=clamp((distance(w.xyz,uEye)-55.0)/190.0,0.0,0.86);}`;
const frag=`precision mediump float;uniform sampler2D uTex;uniform vec3 uTint;uniform float uGlow;varying vec2 vUV;varying float vShade;varying float vFog;void main(){vec3 c=texture2D(uTex,vUV).rgb*mix(vShade,1.0,uGlow)*uTint;gl_FragColor=vec4(mix(c,vec3(0.58,0.77,0.94),vFog*(1.0-uGlow)),1.0);}`;
function shader(type,src){let s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;}
let program=gl.createProgram();gl.attachShader(program,shader(gl.VERTEX_SHADER,vert));gl.attachShader(program,shader(gl.FRAGMENT_SHADER,frag));gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));gl.useProgram(program);
const loc={};for(const n of ['aPos','aUV','aShade'])loc[n]=gl.getAttribLocation(program,n);for(const n of ['uVP','uModel','uEye','uTint','uGlow'])loc[n]=gl.getUniformLocation(program,n);
gl.enable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);gl.cullFace(gl.BACK);gl.clearColor(.58,.77,.94,1);
const ID=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
function multiply(a,b){let o=new Float32Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++)o[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3];return o;}
function model(x,y,z,sx=1,sy=1,sz=1,yaw=0){let c=Math.cos(yaw),s=Math.sin(yaw);return new Float32Array([c*sx,0,-s*sx,0,0,sy,0,0,s*sz,0,c*sz,0,x,y,z,1]);}
const FACES=[{d:[1,0,0],s:.82,v:[[1,0,1],[1,0,0],[1,1,0],[1,1,1]]},{d:[-1,0,0],s:.68,v:[[0,0,0],[0,0,1],[0,1,1],[0,1,0]]},{d:[0,1,0],s:1,v:[[0,1,1],[1,1,1],[1,1,0],[0,1,0]]},{d:[0,-1,0],s:.45,v:[[0,0,0],[1,0,0],[1,0,1],[0,0,1]]},{d:[0,0,1],s:.87,v:[[0,0,1],[1,0,1],[1,1,1],[0,1,1]]},{d:[0,0,-1],s:.73,v:[[1,0,0],[0,0,0],[0,1,0],[1,1,0]]}];
function faceVertices(out,x,y,z,f,tile,height=1){let u0=(tile%8*16+.1)/128,v0=(Math.floor(tile/8)*16+.1)/64,u1=u0+15.8/128,v1=v0+15.8/64;let uv=[[u0,v1],[u1,v1],[u1,v0],[u0,v0]];for(const i of [0,1,2,0,2,3]){let v=f.v[i];out.push(x+v[0],y+v[1]*height,z+v[2],uv[i][0],uv[i][1],f.s);}}
function bind(buffer){gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.enableVertexAttribArray(loc.aPos);gl.enableVertexAttribArray(loc.aUV);gl.enableVertexAttribArray(loc.aShade);gl.vertexAttribPointer(loc.aPos,3,gl.FLOAT,false,24,0);gl.vertexAttribPointer(loc.aUV,2,gl.FLOAT,false,24,12);gl.vertexAttribPointer(loc.aShade,1,gl.FLOAT,false,24,20);}
const cubes={};function drawBox(tile,x,y,z,sx=1,sy=1,sz=1,yaw=0,tint=[1,1,1]){if(!cubes[tile]){let a=[];for(let f of FACES)faceVertices(a,0,0,0,f,tile);let b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(a),gl.STATIC_DRAW);cubes[tile]=b;}bind(cubes[tile]);gl.uniformMatrix4fv(loc.uModel,false,model(x,y,z,sx,sy,sz,yaw));gl.uniform3fv(loc.uTint,tint);gl.drawArrays(gl.TRIANGLES,0,36);}

// ----- Lobby world and editable blocks -----
const world=new Map(),base=new Map(),edits=new Map();
const key=(x,y,z)=>`${x},${y},${z}`;
const at=(x,y,z)=>world.get(key(Math.floor(x),Math.floor(y),Math.floor(z)));
const STORAGE_KEY='vibegame.sky-lobby.v1';
const CHUNK=12,chunks=new Map(),dirtyChunks=new Set();
let meshCount=0,saveTimer,overlayKeys=new Set();
const chunkKey=(x,z)=>`${Math.floor(x/CHUNK)},${Math.floor(z/CHUNK)}`;
function chunkAt(x,z){const k=chunkKey(x,z);let c=chunks.get(k);if(!c){c={cells:new Map(),buffer:gl.createBuffer(),count:0,x:Math.floor(x/CHUNK)*CHUNK,z:Math.floor(z/CHUNK)*CHUNK,minY:0,maxY:1};chunks.set(k,c);}return c;}
function touchCell(x,z){for(const [a,b]of [[x,z],[x-1,z],[x+1,z],[x,z-1],[x,z+1]])dirtyChunks.add(chunkKey(a,b));}
function put(x,y,z,id,protectedBlock=false){const k=key(x,y,z),old=world.get(k);if(old?.id===id&&old.protected===protectedBlock)return;const b={x,y,z,id,protected:protectedBlock};world.set(k,b);chunkAt(x,z).cells.set(k,b);touchCell(x,z);}
function removeBlock(k){const b=world.get(k);if(!b)return;world.delete(k);chunks.get(chunkKey(b.x,b.z))?.cells.delete(k);touchCell(b.x,b.z);}
function generate(){for(const c of chunks.values())gl.deleteBuffer(c.buffer);chunks.clear();dirtyChunks.clear();meshCount=0;overlayKeys.clear();world.clear();base.clear();for(const [k,b]of VibeWorld.createWorld()){world.set(k,b);base.set(k,{...b});chunkAt(b.x,b.z).cells.set(k,b);dirtyChunks.add(chunkKey(b.x,b.z));}}
function setEdit(x,y,z,id){
 if(![x,y,z].every(Number.isInteger)||Math.abs(x)>VibeWorld.LIMIT||Math.abs(z)>VibeWorld.LIMIT||y<1||y>32)return false;
 const k=key(x,y,z),old=world.get(k);if(old?.protected||VibeWorld.reserved(x,y,z))return false;
 if(online.session&&!online.connected){toast('Reconnecting — building will resume when connected.');return false;}
 if(!edits.has(k)&&edits.size>=4000){toast('Build limit reached. Mine a few of your blocks first.');return false;}
 if(id===null)removeBlock(k);else if(BLOCKS[id])put(x,y,z,id);else return false;
 if((base.get(k)?.id??null)===id)edits.delete(k);else edits.set(k,id);
 overlayKeys.add(k);if(online.session)queueEdit(x,y,z,id);else{clearTimeout(saveTimer);saveTimer=setTimeout(save,300);}return true;
}
function save(){if(online.session)return;try{localStorage.setItem(STORAGE_KEY,JSON.stringify([...edits]));}catch{toast('Storage is full or unavailable. This session still works, but builds cannot save.');}}
function load(){
 try{const data=JSON.parse(localStorage.getItem(STORAGE_KEY)||'[]');if(!Array.isArray(data))return;
  for(const entry of data.slice(0,4000)){
   if(!Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string')continue;
   const [k,id]=entry,p=k.split(',').map(Number);
   if(p.length!==3||!p.every(Number.isInteger)||Math.abs(p[0])>VibeWorld.LIMIT||Math.abs(p[2])>VibeWorld.LIMIT||p[1]<1||p[1]>32||world.get(k)?.protected||(id!==null&&!BLOCKS[id]))continue;
   if(id===null)removeBlock(k);else put(...p,id);edits.set(k,id);overlayKeys.add(k);
  }
 }catch{/* Corrupt or blocked storage starts a clean, playable lobby. */}
}
function rebuild(){
 for(const k of dirtyChunks){
  const c=chunks.get(k);if(!c)continue;meshCount-=c.count;
  if(!c.cells.size){gl.deleteBuffer(c.buffer);chunks.delete(k);continue;}
  const vertices=[];c.minY=Infinity;c.maxY=-Infinity;
  for(const b of c.cells.values()){
   c.minY=Math.min(c.minY,b.y);c.maxY=Math.max(c.maxY,b.y+1);
   for(const f of FACES){
    if(at(b.x+f.d[0],b.y+f.d[1],b.z+f.d[2]))continue;
    const mat=BLOCKS[b.id],tile=f.d[1]===1?(mat.top??mat.tile):f.d[1]===-1?(mat.bottom??mat.tile):mat.tile;
    faceVertices(vertices,b.x,b.y,b.z,f,tile);
   }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER,c.buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(vertices),gl.STATIC_DRAW);c.count=vertices.length/6;meshCount+=c.count;
 }
 dirtyChunks.clear();
}
function drawChunks(vp){
 const planes=[];for(const axis of [0,1,2])for(const sign of [-1,1])planes.push([vp[3]+sign*vp[axis],vp[7]+sign*vp[4+axis],vp[11]+sign*vp[8+axis],vp[15]+sign*vp[12+axis]]);
 for(const c of chunks.values()){
  const x=c.x+CHUNK/2,y=(c.minY+c.maxY)/2,z=c.z+CHUNK/2,hy=(c.maxY-c.minY)/2;
  if(planes.some(p=>p[0]*x+p[1]*y+p[2]*z+p[3]+Math.abs(p[0])*CHUNK/2+Math.abs(p[1])*hy+Math.abs(p[2])*CHUNK/2<0))continue;
  bind(c.buffer);gl.drawArrays(gl.TRIANGLES,0,c.count);
 }
}

// ----- Player physics, collisions and exact voxel ray casting -----
const destinations=VibeWorld.destinations;
const player={x:.5,y:1.01,z:13.5,vy:0};
let yaw=0,pitch=-.12,grounded=false,selected=0,state='menu',started=false;
let keys={},buttons={},target=null,mining=0,miningKey='',cooldown=0,swing=0,toastUntil=0,lastTime=0,clock=0,jumpBuffer=0,sensitivity=.0022;
let pointerFallback=false,lastMouse=null,awaitingLock=false;
const particles=[];
const WIDTH=.29,HEIGHT=1.78;
function collides(x,y,z){
 for(let a=Math.floor(x-WIDTH);a<=Math.floor(x+WIDTH);a++)for(let b=Math.floor(y+.02);b<=Math.floor(y+HEIGHT-.02);b++)for(let c=Math.floor(z-WIDTH);c<=Math.floor(z+WIDTH);c++)if(at(a,b,c))return true;
 return false;
}
function overlapsPlayer(x,y,z){return x+1>player.x-WIDTH&&x<player.x+WIDTH&&y+1>player.y+.01&&y<player.y+HEIGHT&&z+1>player.z-WIDTH&&z<player.z+WIDTH;}
function supported(x,z){return !!at(x,player.y-.08,z);}
function moveAxis(axis,delta){
 const steps=Math.max(1,Math.ceil(Math.abs(delta)/.08)),step=delta/steps;
 for(let i=0;i<steps;i++){
  const x=player.x+(axis==='x'?step:0),z=player.z+(axis==='z'?step:0),y=player.y+(axis==='y'?step:0);
  if(collides(x,y,z)){
   if(axis==='y'){if(step<0)grounded=true;player.vy=0;}
   break;
  }
  player[axis]+=step;
 }
}
function move(dt){
 if(keys.KeyJ)yaw+=dt*1.8;if(keys.KeyL)yaw-=dt*1.8;
 if(keys.KeyU)pitch=clamp(pitch+dt*1.3,-1.5,1.5);if(keys.KeyO)pitch=clamp(pitch-dt*1.3,-1.5,1.5);
 let forward=(!!(keys.KeyW||keys.ArrowUp))-(!!(keys.KeyS||keys.ArrowDown));
 let side=(!!(keys.KeyD||keys.ArrowRight))-(!!(keys.KeyA||keys.ArrowLeft));
 const sneak=keys.ControlLeft||keys.ControlRight,speed=sneak?1.65:keys.ShiftLeft||keys.ShiftRight?7:4.6;
 const len=Math.hypot(forward,side)||1;forward/=len;side/=len;
 let dx=(-Math.sin(yaw)*forward+Math.cos(yaw)*side)*speed*dt;
 let dz=(-Math.cos(yaw)*forward-Math.sin(yaw)*side)*speed*dt;
 if(sneak&&grounded){if(!supported(player.x+dx,player.z))dx=0;if(!supported(player.x,player.z+dz))dz=0;}
 moveAxis('x',dx);moveAxis('z',dz);
 jumpBuffer=Math.max(0,jumpBuffer-dt);
 if(jumpBuffer>0&&grounded){player.vy=8.4;grounded=false;jumpBuffer=0;}
 player.vy=Math.max(-26,player.vy-23*dt);grounded=false;moveAxis('y',player.vy*dt);
 // Keep ground contact stable even on a final fractional physics step.
 if(player.vy<=0&&!grounded&&collides(player.x,player.y-.025,player.z)){grounded=true;player.vy=0;}
 if(player.y< -16){teleport('spawn');toast('Back on the island! Your builds are safe.');}
}
function eye(){return {x:player.x,y:player.y+((keys.ControlLeft||keys.ControlRight)?1.38:1.61),z:player.z};}
function direction(){return [-Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch)];}
function raycast(reach=6){
 const e=eye(),o=[e.x,e.y,e.z],d=direction(),cell=o.map(Math.floor),step=d.map(v=>v>=0?1:-1);
 const delta=d.map(v=>v===0?Infinity:Math.abs(1/v));
 const next=d.map((v,i)=>v===0?Infinity:((cell[i]+(step[i]>0?1:0))-o[i])/v);
 let normal=[0,0,0],distance=0;
 for(let n=0;n<128&&distance<=reach;n++){
  const b=at(...cell);if(b)return {block:b,normal,distance};
  const a=next[0]<next[1]?(next[0]<next[2]?0:2):(next[1]<next[2]?1:2);
  distance=next[a];cell[a]+=step[a];next[a]+=delta[a];normal=[0,0,0];normal[a]=-step[a];
 }
 return null;
}
function teleport(name){
 if(online.session)online.teleport=name;
 const p=destinations[name];if(!p)return;
 // Find clear headroom in case a saved build covers a teleport destination.
 Object.assign(player,{x:p.x,y:p.y,z:p.z,vy:0});
 for(let i=0;i<36&&collides(player.x,player.y,player.z);i++)player.y+=1;
 yaw=p.yaw;pitch=p.pitch;grounded=false;mining=0;miningKey='';
}

// ----- Items, building, mining and UI -----
function toast(message){$('toast').textContent=message;$('toast').classList.add('visible');toastUntil=performance.now()+3000;}
function animateHand(){swing=.18;$('hand').classList.add('swing');}
function select(index){selected=(index+10)%10;mining=0;miningKey='';renderHotbar();}
function renderHotbar(){
 $('hotbar').replaceChildren();
 SLOTS.forEach((id,i)=>{
  const b=document.createElement('button');b.className='slot'+(i===selected?' selected':'');b.title=`${i===9?0:i+1}: ${ITEMS[id].name}`;
  b.setAttribute('aria-label',b.title);b.setAttribute('aria-pressed',String(i===selected));
  b.innerHTML=`<span class="number">${i===9?0:i+1}</span><img alt="" src="${icon(id)}">${ITEMS[id].block!==undefined?'<span class="infinite">∞</span>':''}`;
  b.onclick=()=>{select(i);if(state==='playing')canvas.focus();};$('hotbar').append(b);
 });
 const item=ITEMS[SLOTS[selected]];$('selected-name').textContent=item.name;$('held-icon').src=icon(SLOTS[selected]);
}
function placeBlock(){
 if(cooldown>0)return;target=raycast();const item=ITEMS[SLOTS[selected]];
 if(item.block===undefined){toast('Select a block in slots 1–7 to build.');return;}
 if(!target){toast('Aim at a nearby block face to place.');return;}
 const b=target.block,n=target.normal,x=b.x+n[0],y=b.y+n[1],z=b.z+n[2];
 if(!n.some(Boolean)||at(x,y,z)||overlapsPlayer(x,y,z)){toast('Leave a little room for yourself.');return;}
 if(setEdit(x,y,z,item.block)){cooldown=.19;animateHand();}
 else if(y<1)toast('Build above the island foundation.');else if(y>32||Math.abs(x)>VibeWorld.LIMIT||Math.abs(z)>VibeWorld.LIMIT)toast('You reached the edge of the building area.');
}
function mineBlock(dt){
 target=raycast();if(!target){mining=0;miningKey='';if(swing<=0)animateHand();return;}
 const b=target.block,k=key(b.x,b.y,b.z);
 if(b.protected){mining=0;return;}
 if(k!==miningKey){mining=0;miningKey=k;}
 mining+=dt;const duration=SLOTS[selected]==='pick'?.2:.55;
 if(swing<=0)animateHand();
 if(mining>=duration){if(setEdit(b.x,b.y,b.z,null))burst(b.x+.5,b.y+.5,b.z+.5,10,b.id);mining=0;miningKey='';}
}
function useItem(){
 if(state!=='playing'||cooldown>0)return;
 const gate=nearbyGate();if(gate){openGameSlot(gate.number);return;}
 const id=SLOTS[selected];
 if(ITEMS[id].block!==undefined){placeBlock();return;}
 if(id==='pick'){animateHand();mineBlock(.21);cooldown=.2;return;}
 if(id==='fireball'){
  const d=direction(),e=eye();burst(e.x+d[0]*3,e.y+d[1]*3+.8,e.z+d[2]*3,42,18);cooldown=.55;animateHand();toast('A little sky magic!');return;
 }
 if(id==='compass')openModal('travel');
}
function burst(x,y,z,n,id){for(let i=0;i<n;i++)particles.push({x,y,z,vx:(Math.random()-.5)*5,vy:Math.random()*5,vz:(Math.random()-.5)*5,life:.7+Math.random()*.5,id:i%3===0?16:id});}
function clearInput(){keys={};buttons={};lastMouse=null;jumpBuffer=0;mining=0;miningKey='';}
function releasePointer(){awaitingLock=false;if(document.pointerLockElement===canvas)document.exitPointerLock?.();}
function pause(){if(state==='menu')return;state='menu';clearInput();releasePointer();$('menu').hidden=false;$('travel').hidden=true;$('inventory').hidden=true;$('game-slot').hidden=true;$('online-join').hidden=true;document.body.classList.add('menu-open');$('play').textContent='Return to lobby';}
function openModal(id){state=id;clearInput();releasePointer();$(id).hidden=false;}
function play(){
 if(HOSTED&&!online.session){openModal('online-join');return;}
 $('menu').hidden=true;$('travel').hidden=true;$('inventory').hidden=true;$('game-slot').hidden=true;$('online-join').hidden=true;document.body.classList.remove('menu-open');state='playing';clearInput();
 if(!started){started=true;if(!online.session)teleport('spawn');toast('Welcome! E places blocks. Hold Q to mine. 0 selects your compass.');}
 canvas.focus();capture();
}
function capture(){
 pointerFallback=false;$('fallback').hidden=true;
 if(!canvas.requestPointerLock){fallback();return;}
 awaitingLock=true;
 try{const promise=canvas.requestPointerLock();if(promise?.catch)promise.catch(()=>{if(state==='playing')fallback();});}
 catch{fallback();}
}
function fallback(){awaitingLock=false;pointerFallback=true;lastMouse=null;$('fallback').hidden=false;}
function inventory(){
 const list=$('inventory-items');list.replaceChildren();
 SLOTS.forEach((id,i)=>{const b=document.createElement('button');b.className='inventory-item';b.innerHTML=`<img alt="" src="${icon(id)}"><span>${ITEMS[id].name}</span><kbd>${(i+1)%10}</kbd>`;b.onclick=()=>{select(i);play();};list.append(b);});openModal('inventory');
}
$('play').onclick=play;$('help').onclick=pause;$('travel-close').onclick=play;$('inventory-close').onclick=play;
for(const i of VibeWorld.ISLANDS.filter(i=>!['arrival','build','lookout'].includes(i.id))){const b=document.createElement('button');b.dataset.travel=i.id;b.textContent=i.name;const small=document.createElement('small');small.textContent=i.outer?'Small outer island':'Connected by sky bridges';b.append(small);$('travel-close').before(b);}
for(const b of document.querySelectorAll('[data-travel]'))b.onclick=()=>{teleport(b.dataset.travel);play();toast('Welcome to '+b.firstChild.textContent.trim()+'.');};
$('sensitivity').oninput=e=>{sensitivity=.0007+Number(e.target.value)*.00038;};
$('reset').onclick=()=>{$('reset-confirm').hidden=false;};$('cancel-reset').onclick=()=>{$('reset-confirm').hidden=true;};
$('confirm-reset').onclick=()=>{if(online.session){toast('Shared builds stay saved. Create a new room for a fresh island.');$('reset-confirm').hidden=true;return;}clearTimeout(saveTimer);edits.clear();generate();save();teleport('spawn');$('reset-confirm').hidden=true;toast('Your builds have been reset. Fresh island, fresh ideas.');};
const gameKeys=new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','ShiftLeft','ShiftRight','ControlLeft','ControlRight','KeyE','KeyQ','KeyI','Tab','KeyJ','KeyL','KeyU','KeyO']);
window.addEventListener('keydown',e=>{
 if(e.target instanceof HTMLInputElement){if(e.code==='Enter'&&state==='online-join'){e.preventDefault();joinRoom(false);}return;}
 if(e.code==='Escape'){e.preventDefault();if(state==='playing')pause();else if(['travel','inventory','game-slot','online-join'].includes(state)){if(online.session||!HOSTED)play();else pause();}return;}
 if(state==='menu'){if(e.code==='Enter'){e.preventDefault();play();}return;}
 if((e.code==='KeyI'||e.code==='Tab')&&!e.repeat){e.preventDefault();state==='inventory'?play():state==='playing'?inventory():null;return;}
 if(state!=='playing')return;
 if(gameKeys.has(e.code)||e.code.startsWith('Digit'))e.preventDefault();
 if(e.repeat)return;keys[e.code]=true;
 if(e.code.startsWith('Digit')){const n=Number(e.code.slice(5));if(Number.isInteger(n)&&n>=0&&n<=9)select(n===0?9:n-1);}
 if(e.code==='Space')jumpBuffer=.16;if(e.code==='KeyE')useItem();
});
window.addEventListener('keyup',e=>{delete keys[e.code];});
canvas.addEventListener('contextmenu',e=>e.preventDefault());
canvas.addEventListener('mousedown',e=>{
 if(state!=='playing')return;e.preventDefault();canvas.focus();buttons[e.button]=true;
 if(e.button===2)useItem();
});
window.addEventListener('mouseup',e=>{delete buttons[e.button];});
canvas.addEventListener('click',()=>{if(state==='playing'&&pointerFallback)capture();});
window.addEventListener('mousemove',e=>{
 if(state!=='playing')return;let dx=0,dy=0;
 if(document.pointerLockElement===canvas){dx=e.movementX;dy=e.movementY;}
 else if(pointerFallback&&e.target===canvas){if(lastMouse){dx=e.clientX-lastMouse.x;dy=e.clientY-lastMouse.y;}lastMouse={x:e.clientX,y:e.clientY};}
 else return;
 yaw-=clamp(dx,-250,250)*sensitivity;pitch=clamp(pitch-clamp(dy,-250,250)*sensitivity,-1.5,1.5);
});
canvas.addEventListener('mouseleave',()=>{lastMouse=null;});
canvas.addEventListener('wheel',e=>{if(state==='playing'){e.preventDefault();select(selected+(e.deltaY>0?1:-1));}},{passive:false});
document.addEventListener('pointerlockchange',()=>{
 if(document.pointerLockElement===canvas){awaitingLock=false;pointerFallback=false;$('fallback').hidden=true;}
 else if(state==='playing'&&!awaitingLock&&!pointerFallback)pause();
});
document.addEventListener('pointerlockerror',()=>{if(state==='playing')fallback();});
window.addEventListener('blur',()=>{if(state==='playing')pause();else clearInput();save();});
document.addEventListener('visibilitychange',()=>{if(document.hidden){if(state==='playing')pause();save();}});
window.addEventListener('pagehide',save);

window.addEventListener('vibegame-profile',e=>{if(online.session&&e.detail.profile)online.session.name=e.detail.profile.username;});
// ----- Circular game hall and shared online rooms -----
function portalURL(game){
 const url=new URL(game.url),local=/^(localhost|127\.0\.0\.1)$/.test(location.hostname),back=new URL(local?location.origin+location.pathname:'https://vibegame-skygarden-lobby.hzhou8.chatgpt.site/');
 back.searchParams.set('room',online.session?.room||'PUBLIC');back.searchParams.set('resume','1');url.searchParams.set('return',back.href);
 if(game.id==='bedwars'||game.id==='skywars'||game.id==='pvp'||url.hostname==='bedwars-recreation-sky-lobby.hzhou8.chatgpt.site'){
  url.searchParams.set('online','1');if(game.id!=='pvp')url.searchParams.set('autojoin','1');url.searchParams.set('room',online.session?.room||'PUBLIC');url.searchParams.set('name',online.session?.name||'Player');
 }
 return url.href;
}
function portalColor(game,number){
 if(game.id==='bedwars')return [1.25,.28,1.9];
 if(game.id==='hoodzone')return [.12,1.45,1.75];
 if(game.id==='skywars')return [1.8,1.05,.16];
 if(game.id==='pvp')return [1.65,.25,.8];
 return [[1.4,.3,1.8],[.2,1.5,1.1],[1.7,.55,.2],[.3,.8,1.8]][number%4];
}
function renderPortals(){
 gl.uniform1f(loc.uGlow,1);
 for(const s of VibeWorld.slots){
  const game=gameFor(s.number),active=game.status==='ready',x=s.x+.5,z=s.z+.5,width=s.halfWidth*2-.05;
  if(Math.hypot(player.x-x,player.z-z)>85)continue;
  const color=active?portalColor(game,s.number):[.32,.3,.4];
  const panel=(lateral,y,w,h,depth,tint,forward=0,tile=active?23:7)=>{
   const cx=x+s.normalZ*lateral+s.normalX*forward,cz=z-s.normalX*lateral+s.normalZ*forward;
   drawBox(tile,cx-(s.acrossX?w:depth)/2,y,cz-(s.acrossX?depth:w)/2,s.acrossX?w:depth,h,s.acrossX?depth:w,0,tint);
  };
  const pulse=.55+.08*Math.sin(clock*3+s.number);
  panel(0,1.02,width,3.95,.12,color.map(c=>c*pulse));
  if(!active)continue;
  // Ready frames use ordinary lit voxel blocks in a contrasting palette.
  const frameTile=game.id==='bedwars'?10:game.id==='hoodzone'?8:game.id==='skywars'?9:game.id==='pvp'?11:[10,8,9,11][s.number%4],radius=s.halfWidth+.5;
  gl.uniform1f(loc.uGlow,0);
  for(const side of [-1,1])for(let level=1;level<=4;level++)panel(side*radius,level-.025,1.05,1.05,1.05,[1,1,1],0,frameTile);
  for(let lateral=-radius;lateral<=radius;lateral++)panel(lateral,4.975,1.05,1.05,1.05,[1,1,1],0,frameTile);
  gl.uniform1f(loc.uGlow,1);
  panel(-width/2-.16,.86,.22,4.4,.24,color);panel(width/2+.16,.86,.22,4.4,.24,color);panel(0,5.03,width+.5,.22,.24,color);
  for(let i=0;i<3;i++){
   const y=1.1+((clock*.65+i*1.3)%3.8),wide=width*(.56+.36*Math.sin(clock*1.8+i));
   for(const face of [-1,1])panel(Math.sin(clock*2+i)*.22,y,Math.abs(wide),.08,.025,color.map(c=>c*1.6),face*.08);
  }
  for(let i=0;i<10;i++){
   const phase=clock*(.65+i*.035)+i*2.39+s.number,lat=Math.sin(phase)*width*.67,y=1+((clock*(.8+i*.05)+i*.43)%4.65),forward=Math.cos(phase*1.7)*.42;
   panel(lat,y,.06+(i%3)*.018,.07,.07,i%3?color:[1.7,1.8,2],forward);
  }
 }
 gl.uniform1f(loc.uGlow,0);
}
function departForGame(){online.departing=true;if(online.session)fetch('/api/leave',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+online.session.token},body:'{}',keepalive:true}).catch(()=>{});}
async function launchPortal(game){if(online.departing)return;const url=portalURL(game);departForGame();let linked=url;try{if(window.VibeProfile){await VibeProfile.ready;linked=await VibeProfile.portal(game.id,url);}}catch{toast('Profile could not link. Open Profile in the game to try again.');}location.assign(linked);}
function checkPortals(dt){
 portalCooldown=Math.max(0,portalCooldown-dt);const current={x:player.x,y:player.y,z:player.z},previous=lastPortalPosition;lastPortalPosition=current;
 if(!previous||portalCooldown>0||Math.hypot(current.x-previous.x,current.z-previous.z)>2)return;
 for(const s of VibeWorld.slots){if(gameFor(s.number).status!=='ready')continue;
  const cx=s.x+.5,cz=s.z+.5,before=(previous.x-cx)*s.normalX+(previous.z-cz)*s.normalZ,after=(current.x-cx)*s.normalX+(current.z-cz)*s.normalZ;
  if(before>0&&after<=0){const t=before/(before-after),x=previous.x+(current.x-previous.x)*t,z=previous.z+(current.z-previous.z)*t;
   const lateral=Math.abs((x-cx)*s.normalZ-(z-cz)*s.normalX);
   if(lateral<s.halfWidth-.15&&current.y<4.8&&current.y+1.7>1){portalCooldown=4;clearInput();releasePointer();void launchPortal(gameFor(s.number));return;}
  }
 }
}

function gameFor(number){return catalog.slots.find(s=>s.number===number)||{number,name:'Future game',status:'future',description:'This space is reserved for a game we have not built yet.'};}
function nearbyGate(){if(player.y>5)return null;return VibeWorld.slots.find(s=>Math.hypot(player.x-(s.x+.5),player.z-(s.z+.5))<3.8)||null;}
function openGameSlot(number){
 const game=gameFor(number);$('slot-title').textContent=game.name;$('slot-number').textContent=`GAME HALL · SLOT ${number} OF 24`;
 $('slot-description').textContent=game.description||'A new adventure is coming to this slot.';
 $('launch-game').hidden=game.status!=='ready';$('future-game').hidden=game.status==='ready';
 if(game.status==='ready'){$('launch-game').href=portalURL(game);$('launch-game').textContent='Play '+game.name;}
 openModal('game-slot');
}
function queueEdit(x,y,z,id){online.pending.push({id:online.nextAction++,type:id===null?'mine':'place',x,y,z,...(id===null?{}:{block:id})});}
function applySharedEdits(edits){
 // Restore only changed cells, then retain unacknowledged optimistic edits.
 const next=new Map(Object.entries(edits));for(const a of online.pending)next.set(key(a.x,a.y,a.z),a.type==='mine'?null:a.block);
 for(const k of new Set([...overlayKeys,...next.keys()])){
  const coords=k.split(',').map(Number),original=base.get(k);
  const id=original?.protected||VibeWorld.reserved(...coords)?original?.id:next.has(k)?next.get(k):original?.id;
  if(id==null)removeBlock(k);else put(...coords,id,original?.protected||false);
 }
 overlayKeys=new Set(next.keys());
}
function applySnapshot(data){
 if(Number.isInteger(data.ack)){online.pending=online.pending.filter(a=>a.id>data.ack);online.nextAction=Math.max(online.nextAction,data.ack+1);}
 if(data.edits){edits.clear();for(const [k,id]of Object.entries(data.edits))edits.set(k,id);online.sharedEdits=data.edits;online.version=data.version;applySharedEdits(data.edits);}
 const ids=new Set();
 for(const p of data.players||[]){if(p.id===online.session?.id)continue;ids.add(p.id);const old=online.peers.get(p.id);if(old)Object.assign(old,p);else online.peers.set(p.id,{...p,drawx:p.x,drawy:p.y,drawz:p.z});}
 for(const id of online.peers.keys())if(!ids.has(id))online.peers.delete(id);
 if(data.you&&(!started||data.corrected)&&Math.hypot(player.x-data.you.x,player.y-data.you.y,player.z-data.you.z)>2.5&&!online.teleport){Object.assign(player,{x:data.you.x,y:data.you.y,z:data.you.z,vy:0});}
 if(data.messages?.length)toast(data.messages[0]);
 const publicRoom=online.session.room==='PUBLIC';$('room-label').textContent=publicRoom?'PUBLIC LOBBY':'PRIVATE ROOM';$('room-code').textContent=publicRoom?'':online.session.room;$('player-count').textContent=`${(data.players||[]).length}${publicRoom?'':' / 16'} players`;$('copy-room').textContent=publicRoom?'Copy public link':'Copy invite link';$('return-public').hidden=publicRoom;
}
async function post(path,body,token=online.session?.token){
 const response=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
 let data;try{data=await response.json();}catch{throw Error('The game server is unavailable. Please try again.');}
 if(!response.ok){const error=Error(data.error||'Could not reach this room.');error.status=response.status;throw error;}return data;
}
async function joinRoom(create,publicRoom=false){
 if(online.joining)return;online.joining=true;online.busy=true;$('join-status').textContent=create?'Creating your room…':'Joining the shared lobby…';
 const resumeJoin=new URLSearchParams(location.search).get('resume')==='1';
 try{
  const data=await post('join',{create,public:publicRoom,room:$('join-code').value,name:$('join-name').value},null);
  const previous=online.session;if(previous)fetch('/api/leave',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+previous.token},body:'{}',keepalive:true}).catch(()=>{});
  online.session=data.session;online.connected=true;online.pending=[];online.nextAction=1;online.version=-1;edits.clear();
  try{sessionStorage.setItem('vibegame.session',JSON.stringify(data.session));}catch{}
  history.replaceState(null,'','?room='+data.session.room);$('online-join').hidden=true;$('room-panel').hidden=false;$('room-menu').hidden=false;
  Object.assign(player,{...destinations.spawn,vy:0});applySnapshot(data);started=true;if(resumeJoin)teleport('hall');play();
  $('reset').hidden=true;$('join-status').textContent='';toast(data.session.room==='PUBLIC'?'Welcome to the public lobby! Everyone choosing public play meets here.':'Private room '+data.session.room+' is ready. Share its invite code!');
 }catch(e){$('join-status').textContent=e.message;}finally{online.joining=false;online.busy=false;}
}
async function syncRoom(){
 if(!online.session||online.busy||online.joining||online.departing)return;online.busy=true;
 const teleport=online.teleport,session=online.session;
 try{
  const data=await post('sync',{version:online.version,pose:{x:player.x,y:player.y,z:player.z,yaw,pitch,selected,sneak:!!(keys.ControlLeft||keys.ControlRight)},actions:online.pending.slice(0,8),...(teleport?{teleport}:{})},session.token);
  if(online.session!==session)return;
  if(online.teleport===teleport)online.teleport=null;online.connected=true;$('connection').textContent='ONLINE';applySnapshot(data);
 }catch(e){if(online.session!==session)return;online.connected=false;$('connection').textContent='RECONNECTING';if(e.status===401){online.session=null;online.pending=[];online.peers.clear();try{sessionStorage.removeItem('vibegame.session');}catch{}pause();openModal('online-join');$('join-status').textContent=e.message;}}
 finally{online.busy=false;}
}
function renderPeers(){
 for(const p of online.peers.values()){
  const x=p.drawx,y=p.drawy,z=p.drawz,a=p.yaw||0,tile=8+(p.id.charCodeAt(0)%4);
  function part(t,dx,dy,dz,sx,sy,sz){const c=Math.cos(a),s=Math.sin(a);drawBox(t,x+c*dx+s*dz,y+dy,z-s*dx+c*dz,sx,sy,sz,a);}
  part(tile,-.25,.65,-.15,.5,.66,.3);part(21,-.25,1.31,-.25,.5,.5,.5);
  part(22,-.23,0,-.13,.2,.65,.26);part(22,.03,0,-.13,.2,.65,.26);
  part(tile,-.43,.67,-.13,.18,.61,.26);part(tile,.25,.67,-.13,.18,.61,.26);
  // Pixel eyes on the face that looks along the player's camera direction.
  part(22,-.15,1.6,-.258,.07,.065,.02);part(22,.08,1.6,-.258,.07,.065,.02);
 }
}
const labelNodes=new Map();
function renderWorldLabels(vp,e){
 const layer=$('world-labels');const labels=[];
 const project=(x,y,z)=>{const w=vp[3]*x+vp[7]*y+vp[11]*z+vp[15];if(w<=0)return null;const nx=(vp[0]*x+vp[4]*y+vp[8]*z+vp[12])/w,ny=(vp[1]*x+vp[5]*y+vp[9]*z+vp[13])/w;if(Math.abs(nx)>1.15||Math.abs(ny)>1.15)return null;return {x:(nx+1)*innerWidth/2,y:(1-ny)*innerHeight/2};};
 for(const s of VibeWorld.slots){const cx=s.x+.5,cz=s.z+.5,distance=Math.hypot(e.x-cx,e.z-cz);
  if(distance>42||(e.x-cx)*s.normalX+(e.z-cz)*s.normalZ<=0)continue;
  // Show only the portal's front label, and hide labels behind another portal.
  const dx=cx-e.x,dy=6.4-e.y,dz=cz-e.z,obscured=VibeWorld.slots.some(o=>{
   if(o===s)return false;const ox=o.x+.5,oz=o.z+.5,den=dx*o.normalX+dz*o.normalZ;if(Math.abs(den)<.00001)return false;
   const t=-((e.x-ox)*o.normalX+(e.z-oz)*o.normalZ)/den;if(t<=0||t>=1)return false;
   const y=e.y+dy*t,lateral=Math.abs((e.x+dx*t-ox)*o.normalZ-(e.z+dz*t-oz)*o.normalX);
   return y>1&&y<5&&lateral<o.halfWidth;
  });if(obscured)continue;const p=project(cx,6.4,cz);if(p)labels.push({key:'game-'+s.number,...p,text:`${s.number===1?'★ ':''}${gameFor(s.number).name}`,sub:gameFor(s.number).status==='ready'?'WALK THROUGH TO PLAY':'SLOT '+s.number+' · COMING SOON',ready:gameFor(s.number).status==='ready'});}
 for(const peer of online.peers.values()){const p=project(peer.drawx,peer.drawy+2.2,peer.drawz);if(p)labels.push({key:peer.id,...p,text:peer.name,sub:'',ready:false});}
 const keep=new Set();for(const l of labels){keep.add(l.key);let node=labelNodes.get(l.key);if(!node){node=document.createElement('div');node.append(document.createElement('b'),document.createElement('small'));labelNodes.set(l.key,node);layer.append(node);}const cls='world-label'+(l.ready?' ready':'');if(node.className!==cls)node.className=cls;node.style.transform=`translate(${l.x}px,${l.y}px) translate(-50%,-100%)`;if(node.firstElementChild.textContent!==l.text)node.firstElementChild.textContent=l.text;if(node.lastElementChild.textContent!==l.sub)node.lastElementChild.textContent=l.sub;}
 for(const [k,node]of labelNodes)if(!keep.has(k)){node.remove();labelNodes.delete(k);}
}
async function refreshCatalog(){try{const r=await fetch(HOSTED?'/api/catalog':'game-catalog.json',{cache:'no-cache'});if(r.ok){const c=await r.json();if(c.schema===1&&Array.isArray(c.slots))catalog=c;}}catch{/* The bundled Bedwars doorway stays available. */}}
function leaveRoom(){
 if(online.session){fetch('/api/leave',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+online.session.token},body:'{}',keepalive:true}).catch(()=>{});}
 online.session=null;online.connected=false;online.pending=[];online.peers.clear();online.teleport=null;try{sessionStorage.removeItem('vibegame.session');}catch{}
 $('room-panel').hidden=true;$('room-menu').hidden=true;pause();$('reset').hidden=false;edits.clear();generate();started=false;$('play').textContent='Join online lobby';
}
function initOnline(){
 $('launch-game').onclick=e=>{e.preventDefault();const game=catalog.slots.find(g=>g.url&&new URL(g.url).origin+new URL(g.url).pathname===new URL($('launch-game').href).origin+new URL($('launch-game').href).pathname);if(game)void launchPortal(game);};$('change-room').onclick=()=>openModal('online-join');$('slot-close').onclick=play;$('join-public').onclick=()=>joinRoom(false,true);$('return-public').onclick=()=>joinRoom(false,true);$('join-create').onclick=()=>joinRoom(true);$('join-existing').onclick=()=>joinRoom(false);$('join-cancel').onclick=pause;
 $('hall-button').onclick=()=>{if(HOSTED&&!online.session){openModal('online-join');return;}if(!started){started=true;}teleport('hall');play();};
 $('leave-room').onclick=leaveRoom;
 $('copy-room').onclick=async()=>{const value=location.origin+location.pathname+'?room='+online.session.room;try{await navigator.clipboard.writeText(value);toast('Invite link copied. Room code: '+online.session.room);}catch{$('invite-url').value=value;$('invite-url').hidden=false;$('invite-url').focus();$('invite-url').select();toast('Copy the selected invite link, or share the room code.');}};
 const params=new URLSearchParams(location.search),resume=params.get('resume')==='1';const code=params.get('room');if(code)$('join-code').value=code.toUpperCase().slice(0,6);
 if(HOSTED){$('play').textContent='Join online lobby';$('offline-note').textContent='Enter the public lobby to meet everyone, or host a private room and invite friends.';
  try{const saved=JSON.parse(sessionStorage.getItem('vibegame.session')||'null');if(saved?.token&&saved?.room&&(!code||saved.room===code)){online.session=saved;$('room-panel').hidden=false;$('room-menu').hidden=false;$('reset').hidden=true;online.connected=false;syncRoom().then(()=>{if(online.connected){started=true;toast('Reconnected to room '+saved.room+'. Click Return to lobby to play.');$('play').textContent='Return to lobby';if(resume){teleport('hall');play();toast('Welcome back to the game hall!');}}});}}catch{}
  if(resume&&!online.session){$('join-code').value=code||'PUBLIC';joinRoom(false,!code||code==='PUBLIC');}
 }
 window.addEventListener('pageshow',()=>{online.departing=false;if(online.session)syncRoom();});
 refreshCatalog();setInterval(refreshCatalog,60000);setInterval(syncRoom,200);
}

// ----- Drawing -----
const outline=gl.createBuffer();
function drawOutline(b){
 const v=[],s=1.006,lo=-.003,hi=1.003;
 const points=[[lo,lo,lo],[hi,lo,lo],[hi,hi,lo],[lo,hi,lo],[lo,lo,hi],[hi,lo,hi],[hi,hi,hi],[lo,hi,hi]];
 for(const [a,c] of [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]])for(const i of [a,c])v.push(...points[i],.875,.875,1);
 gl.bindBuffer(gl.ARRAY_BUFFER,outline);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(v),gl.DYNAMIC_DRAW);bind(outline);
 gl.uniformMatrix4fv(loc.uModel,false,model(b.x,b.y,b.z));gl.uniform3f(loc.uTint,.12,.18,.23);gl.drawArrays(gl.LINES,0,v.length/6);gl.uniform3f(loc.uTint,1,1,1);
}
function render(){
 const w=Math.floor(innerWidth*Math.min(devicePixelRatio||1,1.5)),h=Math.floor(innerHeight*Math.min(devicePixelRatio||1,1.5));
 if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;gl.viewport(0,0,w,h);}
 gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.useProgram(program);
 let e,ya,pi;
 if(!started){e={x:65,y:38,z:111};ya=.8;pi=-.38;}
 else{e=eye();ya=yaw;pi=pitch;}
 const cy=Math.cos(ya),sy=Math.sin(ya),cp=Math.cos(pi),sp=Math.sin(pi);
 const view=new Float32Array([cy,sy*sp,sy*cp,0,0,cp,-sp,0,-sy,cy*sp,cy*cp,0,-cy*e.x+sy*e.z,-sy*sp*e.x-cp*e.y-cy*sp*e.z,-sy*cp*e.x+sp*e.y-cy*cp*e.z,1]);
 const f=1/Math.tan((keys.ShiftLeft||keys.ShiftRight?79:73)*Math.PI/360),near=.06,far=300;
 const proj=new Float32Array([f/(w/h),0,0,0,0,f,0,0,0,0,(far+near)/(near-far),-1,0,0,2*far*near/(near-far),0]);
 const vp=multiply(proj,view);gl.uniformMatrix4fv(loc.uVP,false,vp);gl.uniform3f(loc.uEye,e.x,e.y,e.z);gl.uniformMatrix4fv(loc.uModel,false,ID);gl.uniform3f(loc.uTint,1,1,1);
 if(dirtyChunks.size)rebuild();drawChunks(vp);
 // Chunky clouds use the same cube renderer as the island blocks.
 for(const [x,y,z] of [[-30,19,-35],[12,24,-50],[34,21,15],[-28,23,27]]){
  drawBox(23,x+Math.sin(clock*.015)*2,y,z,13,1.5,5);drawBox(23,x+3,y+1.5,z+1,6,1,3);
 }
 renderPortals();renderPeers();renderWorldLabels(vp,e);
 for(const p of particles)drawBox(BLOCKS[p.id]?.tile??18,p.x,p.y,p.z,.13,.13,.13);
 if(state==='playing'&&target)drawOutline(target.block);
}
function update(dt){
 clock+=dt;for(const p of online.peers.values()){const t=Math.min(1,dt*14);for(const axis of ['x','y','z'])p['draw'+axis]+=(p[axis]-p['draw'+axis])*t;}cooldown=Math.max(0,cooldown-dt);swing=Math.max(0,swing-dt);if(swing===0)$('hand').classList.remove('swing');
 if(state==='playing'){
  move(dt);checkPortals(dt);target=raycast();
  if(keys.KeyQ||buttons[0])mineBlock(dt);else{mining=0;miningKey='';}
  if((keys.KeyE||buttons[2])&&ITEMS[SLOTS[selected]].block!==undefined&&cooldown===0)placeBlock();

 }
 for(let i=particles.length-1;i>=0;i--){const p=particles[i];p.life-=dt;if(p.life<=0){particles.splice(i,1);continue;}p.vy-=dt*7;p.x+=p.vx*dt;p.y+=p.vy*dt;p.z+=p.vz*dt;}
 if(performance.now()>toastUntil)$('toast').classList.remove('visible');
}
let hudPaintAt=0;
function paintGameHUD(){
 if(state!=='playing')return;
  const b=target?.block,gate=nearbyGate();$('target').textContent=gate?`${gameFor(gate.number).name} · E to view`:b?`${BLOCKS[b.id].name}${b.protected?' · protected foundation':' · Q to mine'}`:'';
  $('mine-track').style.display=mining>0?'block':'none';$('mine-track').firstElementChild.style.width=`${clamp(mining/(SLOTS[selected]==='pick'?.2:.55)*100,0,100)}%`;
  $('area').textContent=VibeWorld.areaAt(player.x,player.y,player.z);
  $('coords').textContent=`X ${Math.floor(player.x)}  Y ${Math.floor(player.y)}  Z ${Math.floor(player.z)}`;
}
function frame(now){
 const dt=Math.min(.05,(now-lastTime)/1000||.016);lastTime=now;
 // Small physics steps prevent tunneling through walls on slow frames.
 const steps=Math.ceil(dt*120);for(let i=0;i<steps;i++)update(dt/steps);
 if(now>=hudPaintAt){paintGameHUD();hudPaintAt=now+50;}render();requestAnimationFrame(frame);
}
canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();pause();$('error-message').textContent='Graphics were interrupted. Reload the page to continue; your saved builds will return.';$('error').hidden=false;});
generate();if(!HOSTED)load();renderHotbar();document.body.classList.add('menu-open');
initOnline();
// TEST_HOOK
requestAnimationFrame(frame);
})();
