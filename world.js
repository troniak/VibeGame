// Shared, dependency-free geometry used by browser and server.
(function(root){
const key=(x,y,z)=>`${x},${y},${z}`;
const HALL={x:0,z:48,radius:23};
const slots=[...Array.from({length:12},(_,i)=>{const angle=-Math.PI/2+i*Math.PI/6;return {number:i+1,x:Math.round(Math.cos(angle)*17),z:48+Math.round(Math.sin(angle)*17),angle,ring:'outer'};}),...Array.from({length:12},(_,i)=>{const angle=-Math.PI/2+i*Math.PI/6;return {number:i+13,x:Math.round(Math.cos(angle)*8),z:48+Math.round(Math.sin(angle)*8),angle,ring:'inner'};})].map(s=>{
 const acrossX=Math.abs(Math.sin(s.angle))>=Math.abs(Math.cos(s.angle)),sign=s.ring==='inner'?1:-1;
 return {...s,acrossX,normalX:acrossX?0:Math.sign(Math.cos(s.angle))*sign,normalZ:acrossX?Math.sign(Math.sin(s.angle))*sign:0,halfWidth:s.ring==='inner'?.5:1.5};
});
const destinations={spawn:{x:.5,y:1.01,z:13.5,yaw:0,pitch:-.12},build:{x:28.5,y:1.01,z:.5,yaw:-Math.PI/2,pitch:-.15},lookout:{x:-2.5,y:5.01,z:-30.5,yaw:Math.PI,pitch:-.2},hall:{x:.5,y:1.01,z:44.5,yaw:0,pitch:-.08}};
function reserved(x,y,z){return Math.hypot(x-HALL.x,z-HALL.z)<=HALL.radius+1||Math.abs(x)<=4&&z>=19&&z<=27;}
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
 buildHall();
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
root.VibeWorld={createWorld,key,HALL,slots,destinations,reserved,raycast};
})(globalThis);
