// Shared, dependency-free geometry used by browser and server.
(function(root){
const key=(x,y,z)=>`${x},${y},${z}`;
const HALL={x:0,z:48,radius:23};
const LIMIT=176;
const ISLANDS=[
 {id:'arrival',name:'Arrival garden',x:0,z:0,radius:19,y:0},
 {id:'build',name:'Builder’s terrace',x:30,z:0,radius:10,y:0},
 {id:'lookout',name:'Cloud lookout',x:-3,z:-32,radius:8,y:4},
 {id:'grove',name:'East oak grove',x:58,z:48,radius:16,y:0},
 {id:'workshop',name:'West workshop',x:-58,z:48,radius:16,y:0},
 {id:'meadow',name:'South meadow',x:0,z:108,radius:18,y:0},
 {id:'orchard',name:'Sunrise orchard',x:42,z:90,radius:13,y:0},
 {id:'garden',name:'Sunset garden',x:-42,z:90,radius:13,y:0},
 {id:'pines',name:'Northwest grove',x:-42,z:6,radius:13,y:0},
 {id:'cloudletN',name:'North cloudlet',x:-20,z:-68,radius:7,y:4,outer:true},
 {id:'cloudletNE',name:'Northeast cloudlet',x:70,z:-20,radius:7,y:0,outer:true},
 {id:'cloudletE',name:'East cloudlet',x:96,z:48,radius:7,y:0,outer:true},
 {id:'cloudletSE',name:'Southeast cloudlet',x:72,z:120,radius:7,y:0,outer:true},
 {id:'cloudletS',name:'South cloudlet',x:0,z:148,radius:7,y:0,outer:true},
 {id:'cloudletSW',name:'Southwest cloudlet',x:-72,z:120,radius:7,y:0,outer:true},
 {id:'cloudletW',name:'West cloudlet',x:-98,z:48,radius:7,y:0,outer:true},
 {id:'cloudletNW',name:'Northwest cloudlet',x:-72,z:-24,radius:7,y:0,outer:true}
];
const BRIDGES=[
 [7,26,7,14,0],[22,55,44,55,0],[-22,55,-44,55,0],[7,70,7,93,0],
 [19,66,33,82,0],[-19,66,-33,82,0],[-19,30,-33,14,0],
 [54,62,47,79,0],[31,97,16,104,0],[-31,97,-16,104,0],[-54,62,-47,79,0],
 [73,48,90,48,0],[-73,48,-92,48,0],[0,125,0,142,0],
 [50,98,68,116,0],[-50,98,-68,116,0],[-50,-2,-68,-20,0],
 [37,-3,64,-17,0],[-7,-36,-17,-62,4]
];
function bridgeDistance(x,z,b){const dx=b[2]-b[0],dz=b[3]-b[1],t=Math.max(0,Math.min(1,((x-b[0])*dx+(z-b[1])*dz)/(dx*dx+dz*dz)));return Math.hypot(x-b[0]-t*dx,z-b[1]-t*dz);}
function areaAt(x,y,z){if(Math.hypot(x-HALL.x,z-HALL.z)<=HALL.radius+1)return 'Central game hall';const island=ISLANDS.find(i=>Math.hypot(x-i.x,z-i.z)<=i.radius+1);return island?island.name:'Sky bridges';}
const slots=[...Array.from({length:12},(_,i)=>{const angle=-Math.PI/2+i*Math.PI/6;return {number:i+1,x:Math.round(Math.cos(angle)*17),z:48+Math.round(Math.sin(angle)*17),angle,ring:'outer'};}),...Array.from({length:12},(_,i)=>{const angle=-Math.PI/2+i*Math.PI/6;return {number:i+13,x:Math.round(Math.cos(angle)*8),z:48+Math.round(Math.sin(angle)*8),angle,ring:'inner'};})].map(s=>{
 const acrossX=Math.abs(Math.sin(s.angle))>=Math.abs(Math.cos(s.angle)),sign=s.ring==='inner'?1:-1;
 return {...s,acrossX,normalX:acrossX?0:Math.sign(Math.cos(s.angle))*sign,normalZ:acrossX?Math.sign(Math.sin(s.angle))*sign:0,halfWidth:s.ring==='inner'?.5:1.5};
});
const destinations={spawn:{x:.5,y:1.01,z:13.5,yaw:0,pitch:-.12},build:{x:28.5,y:1.01,z:.5,yaw:-Math.PI/2,pitch:-.15},lookout:{x:-2.5,y:5.01,z:-30.5,yaw:Math.PI,pitch:-.2},hall:{x:.5,y:1.01,z:44.5,yaw:0,pitch:-.08}};
function reserved(x,y,z){return Math.hypot(x-HALL.x,z-HALL.z)<=HALL.radius+1||Math.abs(x)<=4&&z>=19&&z<=27||BRIDGES.some(b=>bridgeDistance(x,z,b)<=3.7&&y>=b[4]);}
function createWorld(){
const world=new Map();
const at=(x,y,z)=>world.get(key(Math.floor(x),Math.floor(y),Math.floor(z)));
function put(x,y,z,id,protectedBlock=false){world.set(key(x,y,z),{x,y,z,id,protected:protectedBlock});}
function island(cx,cz,r,top=0){
 for(let x=cx-r;x<=cx+r;x++)for(let z=cz-r;z<=cz+r;z++){
  const d=Math.hypot((x-cx)/r,(z-cz)/r);
  if(d>1)continue;
  for(let y=top-Math.floor((1-d)*5)-2;y<=top;y++)put(x,y,z,y===top?2:y>=top-2?1:0,true);
 }
}
function box(x,y,z,sx,sy,sz,id,protect=false){for(let a=x;a<x+sx;a++)for(let b=y;b<y+sy;b++)for(let c=z;c<z+sz;c++)put(a,b,c,id,protect);}
function tree(x,z){box(x,1,z,1,5,1,4);for(let y=4;y<=7;y++){let r=y===7?1:2;for(let a=-r;a<=r;a++)for(let b=-r;b<=r;b++)if(Math.abs(a)+Math.abs(b)<r*2+1&&!(a===0&&b===0&&y<6))put(x+a,y,z+b,20);}}
function lamp(x,z){box(x,1,z,1,3,1,4);put(x,4,z,16);put(x,5,z,5);}
function generate(){
 world.clear();island(0,0,19);island(30,0,10);island(-3,-32,8,4);
 // The familiar Bedwars stone paths, oak bridges, wool and ore palette.
 for(let x=-18;x<=18;x++)for(let z=-18;z<=18;z++)if(at(x,0,z)){
  if(Math.abs(x)<=2||Math.abs(z)<=2||Math.abs(Math.hypot(x,z)-9)<1)put(x,0,z,22,true);
 }
 box(17,0,-2,5,1,5,5,true);
 box(22,0,-2,1,1,5,4,true);box(23,0,-2,2,1,5,5,true);
 for(let x=18;x<25;x++){put(x,1,-3,4);put(x,1,3,4);}
 for(let x=23;x<=37;x++)for(let z=-7;z<=7;z++)if(at(x,0,z))put(x,0,z,(x+z)%2===0?5:22,true);
 // Small editable starter builds on the builder's terrace.
 box(32,1,-4,3,1,3,0);box(33,2,-3,1,2,1,18);
 box(27,1,4,4,1,1,5);box(27,2,4,1,1,1,16);box(30,2,4,1,1,1,16);
 // Arrival arch. Its open center is a walkable gateway, not an unconnected game portal.
 for(const x of [-5,4]){box(x,1,-10,2,5,2,22);box(x-1,6,-10,4,1,2,23);}
 box(-5,7,-10,11,1,2,23);box(-3,8,-10,7,1,2,5);box(-1,9,-10,3,1,2,16);
 box(-6,3,-8,1,3,1,8);box(6,3,-8,1,3,1,9);
 // Central decorative fountain and benches.
 box(-2,1,-2,5,1,5,22);box(-1,2,-1,3,1,3,25);put(0,3,0,18);put(0,4,0,16);
 for(const x of [-8,7]){box(x,1,5,2,1,4,5);box(x+(x<0?0:1),2,5,1,1,4,4);}
 for(const [x,z] of [[-12,-5],[12,-5],[-12,10],[12,10],[-7,-14],[9,-14]])tree(x,z);
 for(const [x,z] of [[-4,12],[4,12],[-4,-5],[4,-5],[25,-5],[35,5]])lamp(x,z);
 // Jumpable stairs to the upper lookout; the compass is a quicker route.
 for(let n=0;n<4;n++)box(-5,n+1,-20-n*2,5,1,2,22,true);
 box(-5,4,-26,5,1,3,5,true);
 for(let x=-8;x<=2;x++)for(let z=-36;z<=-29;z++)if(at(x,4,z))put(x,4,z,23,true);
 box(-6,5,-34,7,1,1,5);lamp(-9,-32);
 for(const [x,z,id] of [[-8,2,8],[-9,3,11],[10,6,9],[10,7,11],[-14,-1,8],[14,2,9]]){put(x,1,z,id);}
 // Distant sky islands make a Bedwars-style horizon.
 for(const [x,z,r] of [[-40,-18,6],[36,-36,7],[-37,26,8],[36,30,6]])island(x,z,r,-3);
 buildHall();expandArchipelago();
}

function buildHall(){
 island(HALL.x,HALL.z,HALL.radius);
 for(let x=-23;x<=23;x++)for(let z=25;z<=71;z++)if(at(x,0,z)){
  const d=Math.hypot(x,z-48);let id=d>21?16:d>19?23:Math.abs(d-12)<.9?5:22;
  if(Math.abs(x)<2||Math.abs(z-48)<2)id=23;
  put(x,0,z,id,true);
 }
 box(-3,0,18,7,1,10,5,true);
 for(let z=19;z<=26;z++){put(-4,1,z,4,true);put(4,1,z,4,true);}
 for(const slot of slots){
  const acrossX=slot.acrossX,r=slot.ring==='inner'?1:2,color=slot.number===1?8:slot.ring==='inner'?7:22;
  for(const sign of [-1,1])box(slot.x+(acrossX?sign*r:0),1,slot.z+(acrossX?0:sign*r),1,4,1,color,true);
  if(acrossX)box(slot.x-r,5,slot.z,r*2+1,1,1,slot.number===1?16:23,true);
  else box(slot.x,5,slot.z-r,1,1,r*2+1,slot.number===1?16:23,true);
  // Portal openings stay clear: decorative beds never block the walk-through path.
  put(slot.x,0,slot.z,slot.number===1?8:slot.ring==='inner'?7:22,true);
  if(slot.ring==='outer'){
   const px=Math.round(Math.cos(slot.angle)*22),pz=48+Math.round(Math.sin(slot.angle)*22);
   box(px,1,pz,1,7,1,23,true);put(px,8,pz,16,true);
  }
 }
 // An open circular roof ring, with the sky visible through its middle.
 for(let x=-23;x<=23;x++)for(let z=25;z<=71;z++){const d=Math.hypot(x,z-48);if(d>=21&&d<=23)put(x,9,z,23,true);}
 box(-1,1,47,3,1,3,19,true);put(0,2,48,18,true);
}

function expandArchipelago(){
 for(const info of ISLANDS.slice(3)){
  island(info.x,info.z,info.radius,info.y);
  for(let x=info.x-info.radius;x<=info.x+info.radius;x++)for(let z=info.z-info.radius;z<=info.z+info.radius;z++){
   if(at(x,info.y,z)&&(Math.abs(x-info.x)<=1||Math.abs(z-info.z)<=1))put(x,info.y,z,info.outer?5:22,true);
  }
  if(!info.outer){tree(info.x-5,info.z-5);tree(info.x+5,info.z+5);lamp(info.x-4,info.z+4);box(info.x+3,1,info.z-5,4,1,1,5);}
  else{put(info.x+3,info.y+1,info.z+2,16);put(info.x+3,info.y+2,info.z+2,25);}
 }
 for(const b of BRIDGES){
  const dx=b[2]-b[0],dz=b[3]-b[1],steps=Math.max(Math.abs(dx),Math.abs(dz));
  for(let i=0;i<=steps;i++){
   const x=Math.round(b[0]+dx*i/steps),z=Math.round(b[1]+dz*i/steps),y=b[4];
   for(let a=-2;a<=2;a++)for(let c=-2;c<=2;c++)put(x+a,y,z+c,5,true);
   const offsets=Math.abs(dx)>=Math.abs(dz)?[[0,-3],[0,3]]:[[-3,0],[3,0]];
   for(const [a,c]of offsets){put(x+a,y+1,z+c,4,true);if(i%5===0){put(x+a,y+2,z+c,4,true);put(x+a,y+3,z+c,16,true);}}
  }
 }
}
generate();return world;
}
function raycast(getBlock,position,yaw,pitch,reach=6){
 const o=[position.x,position.y+(position.sneak?1.38:1.61),position.z],d=[-Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch)];
 const cell=o.map(Math.floor),step=d.map(v=>v>=0?1:-1),delta=d.map(v=>v===0?Infinity:Math.abs(1/v));
 const next=d.map((v,i)=>v===0?Infinity:((cell[i]+(step[i]>0?1:0))-o[i])/v);
 let normal=[0,0,0],distance=0;
 for(let n=0;n<128&&distance<=reach;n++){
  const id=getBlock(...cell);if(id!==null&&id!==undefined)return {x:cell[0],y:cell[1],z:cell[2],id,normal,distance};
  const a=next[0]<next[1]?(next[0]<next[2]?0:2):(next[1]<next[2]?1:2);
  distance=next[a];cell[a]+=step[a];next[a]+=delta[a];normal=[0,0,0];normal[a]=-step[a];
 }
 return null;
}
for(const i of ISLANDS)if(!destinations[i.id])destinations[i.id]={x:i.x+.5,y:i.y+1.01,z:i.z+.5,yaw:Math.atan2(i.x,i.z-HALL.z),pitch:-.12};
root.VibeWorld={createWorld,key,HALL,LIMIT,ISLANDS,BRIDGES,areaAt,slots,destinations,reserved,raycast};
})(globalThis);
