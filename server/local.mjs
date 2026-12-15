import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdirSync} from 'node:fs';
import worker from '../dist/server/index.js';
import {d1Adapter} from './sqlite-adapter.mjs';
mkdirSync('.local',{recursive:true});const sqlite=new DatabaseSync('.local/vibegame.sqlite');
if(!sqlite.prepare("SELECT name FROM sqlite_master WHERE name='vibe_rooms'").get())sqlite.exec(readFileSync('drizzle/0000_shared_hall.sql','utf8').replaceAll('--> statement-breakpoint',''));
const port=Number(process.env.PORT||8791),env={DB:d1Adapter(sqlite),LOCAL_ONLY:true};
http.createServer(async(req,res)=>{try{let body='';for await(const part of req){body+=part;if(body.length>12000){res.writeHead(413);res.end();return;}}const r=await worker.fetch(new Request('http://127.0.0.1:'+port+req.url,{method:req.method,headers:req.headers,...(!['GET','HEAD'].includes(req.method)?{body}:{})}),env);res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));}catch(e){console.error(e);res.writeHead(500);res.end('Server error');}}).listen(port,'127.0.0.1',()=>console.log('VibeGame Online: http://127.0.0.1:'+port));
