import {describe,it,expect} from 'vitest';
import {WebSocket} from 'ws';
import {createHmac} from 'node:crypto';
import {GameServer} from '../server/src/net/GameServer';
import {ProfileBridge} from '../server/src/net/ProfileBridge';
import {DEFAULT_LOBBY_CONFIG,PROTOCOL_VERSION,type MatchStart,type ProfileReceipt} from '../shared/src/protocol';
import type {MatchApi,MatchOptions} from '../server/src/contracts';
class Client {
 ws:WebSocket;messages:any[]=[];waiters:{t:string;resolve:(m:any)=>void}[]=[];
 constructor(port:number){this.ws=new WebSocket('ws://127.0.0.1:'+port+'/ws');this.ws.on('message',data=>{const m=JSON.parse(String(data)),i=this.waiters.findIndex(w=>w.t===m.t);if(i<0)this.messages.push(m);else this.waiters.splice(i,1)[0].resolve(m);});}
 async ready(){await new Promise<void>((r,j)=>{this.ws.once('open',r);this.ws.once('error',j);});}
 send(m:unknown){this.ws.send(JSON.stringify(m));}
 next(t:string):Promise<any>{const i=this.messages.findIndex(m=>m.t===t);if(i>=0)return Promise.resolve(this.messages.splice(i,1)[0]);return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('No '+t)),4000);this.waiters.push({t,resolve:m=>{clearTimeout(timer);resolve(m);}});});}
}
describe('shared player profiles',()=>{
 for(const aborted of [false,true])it(aborted?'ignores aborted matches':'reports authoritative results for linked profiles only',async()=>{
  const claims:ProfileReceipt[]=[],secret='profile-test-service-only';let end=false;
  const bridge=new ProfileBridge({secret,fetch:async(_url,init)=>{if(String(_url).endsWith('/get')){const token=new Headers(init?.headers).get('Authorization')?.slice(7);return Response.json({profile:{id:token==='a'.repeat(64)?'profile-a':'profile-b',username:token==='a'.repeat(64)?'Profile Alice':'Profile Bob'}});}claims.push(JSON.parse(String(init?.body)).receipt);return Response.json({saved:true});}});
  const server=new GameServer({port:0,profileBridge:bridge,botFactory:id=>({id,think:()=>({seq:0,dt:0,buttons:0,yaw:0,pitch:0,slot:0,viewTick:0})}),matchFactory:(opts:MatchOptions)=>({id:opts.matchId,get finished(){return end;},tick:0,startFor:id=>({matchId:opts.matchId,selfId:id} as MatchStart),pushInputs(){},spectate(){},moveSpectator(){},disconnect(){},step(){if(!end)return{snapshots:[],results:null};if(aborted)throw Error('test abort');return{snapshots:[],results:opts.players.filter(p=>!p.bot).map((p,i)=>({playerId:p.id,result:{placement:i+1,kills:i?1:4,winners:[opts.players[0].id],winnerNames:['Winner'],damageDealt:10,survivalSeconds:20}}))};}} as MatchApi)});
  let a:Client|undefined,b:Client|undefined;
  try{
   const port=await server.start();a=new Client(port);b=new Client(port);await Promise.all([a.ready(),b.ready()]);
   a.send({t:'hello',v:PROTOCOL_VERSION,id:'A'.repeat(24),name:'Player A'});b.send({t:'hello',v:PROTOCOL_VERSION,id:'B'.repeat(24),name:'Player B'});await Promise.all([a.next('welcome'),b.next('welcome')]);
   a.send({t:'setProfile',token:'a'.repeat(64)});b.send({t:'setProfile',token:'b'.repeat(64)});expect((await a.next('profileStatus')).linked).toBe(true);expect((await b.next('profileStatus')).linked).toBe(true);expect((await a.next('callsign')).name).toBe('Profile Alice');expect((await b.next('callsign')).name).toBe('Profile Bob');
   a.send({t:'createLobby',config:{...DEFAULT_LOBBY_CONFIG,mode:'solo',maxPlayers:10,visibility:'private'}});const lobby=(await a.next('lobby')).lobby;b.send({t:'joinLobby',code:lobby.code});await b.next('lobby');a.send({t:'startLobby'});await Promise.all([a.next('matchStart'),b.next('matchStart')]);end=true;await Promise.all([a.next('matchEnd'),b.next('matchEnd')]);
   if(aborted){await new Promise(r=>setTimeout(r,40));expect(claims).toEqual([]);}else{const receipts=(await a.next('profileReceipts')).receipts as ProfileReceipt[];expect(receipts).toHaveLength(2);for(const r of receipts)expect(r.signature).toBe(createHmac('sha256',secret).update(r.payload).digest('hex'));expect(receipts.map(r=>JSON.parse(r.payload).outcome)).toEqual(['win','loss']);expect(receipts.map(r=>JSON.parse(r.payload).profileId)).toEqual(['profile-a','profile-b']);await new Promise(r=>setTimeout(r,40));expect(claims).toHaveLength(2);}
  }finally{a?.ws.terminate();b?.ws.terminate();await server.stop();}
 });
});
