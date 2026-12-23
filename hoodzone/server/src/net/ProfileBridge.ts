import {createHmac} from 'node:crypto';
import type {ProfileReceipt} from '../../../shared/src/protocol';
export class ProfileBridge {
 constructor(private readonly config:{secret?:string;hub?:string;fetch?:typeof fetch}={}){}
 async identify(token:string):Promise<{id:string;username:string}|null>{
  if(!/^[a-f0-9]{64}$/.test(token))return null;
  try{const r=await(this.config.fetch||fetch)((this.config.hub||'https://vibegame-skygarden-lobby.hzhou8.chatgpt.site')+'/api/profile/get',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{}',signal:AbortSignal.timeout(4000)});if(!r.ok)return null;const d=await r.json() as {profile:{id:string;username:string}};return{id:d.profile.id,username:d.profile.username};}catch{return null;}
 }
 receipt(profileId:string,matchId:string,outcome:'win'|'loss'|'draw',kills:number,ended:number):ProfileReceipt|null{
  if(!this.config.secret)return null;
  const payload=JSON.stringify({profileId,matchId,outcome,kills,ended,game:'hoodzone'});
  return{game:'hoodzone',payload,signature:createHmac('sha256',this.config.secret).update(payload).digest('hex')};
 }
 async publish(receipts:ProfileReceipt[]):Promise<void>{
  for(const receipt of receipts)for(let retry=0;retry<3;retry++)try{const r=await(this.config.fetch||fetch)((this.config.hub||'https://vibegame-skygarden-lobby.hzhou8.chatgpt.site')+'/api/profile/claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({receipt}),signal:AbortSignal.timeout(4000)});if(r.ok)break;}catch{/* The browser also stores and retries the same signed receipt. */}
 }
}
