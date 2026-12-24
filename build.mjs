import {readFileSync,writeFileSync,mkdirSync,cpSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {buildSkywars} from './skywars/compile.mjs';
import {buildPvp} from './pvp/compile.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));process.chdir(root);
const assets={};
for(const [file,type]of [['index.html','text/html; charset=utf-8'],['style.css','text/css; charset=utf-8'],['world.js','text/javascript; charset=utf-8'],['game.js','text/javascript; charset=utf-8']]){
 let body=readFileSync(file,'utf8');if(file==='index.html')body=body.replace('<!-- SERVER_CONFIG -->','<script>window.VIBE_HOSTED=true;</script>');assets['/'+file]={body,type};
}
for(const [url,file,type]of [['/profile','profiles/profile.html','text/html; charset=utf-8'],['/profile-client.js','profiles/client.js','text/javascript; charset=utf-8'],['/profile-page.js','profiles/page.js','text/javascript; charset=utf-8']])assets[url]={body:readFileSync(file,'utf8'),type};
const worker=readFileSync('server/worker.js','utf8').replace(/^import .*\n/gm,'');
const skywars=await buildSkywars(),pvp=buildPvp();
mkdirSync('dist/server',{recursive:true});mkdirSync('dist/.openai',{recursive:true});
writeFileSync('dist/server/index.js',readFileSync('profiles/server.js','utf8').replace('export const','const')+'\n'+skywars+pvp+readFileSync('world.js','utf8')+'\nconst ASSETS='+JSON.stringify(assets)+';\nconst FALLBACK_CATALOG='+readFileSync('game-catalog.json','utf8')+';\n'+worker);
if(existsSync('.openai/hosting.json'))cpSync('.openai/hosting.json','dist/.openai/hosting.json');
else writeFileSync('dist/.openai/hosting.json',JSON.stringify({d1:'DB',r2:null}));cpSync('drizzle','dist/.openai/drizzle',{recursive:true});
console.log('Built the VibeGame hall, shared room server, catalog, assets and D1 migrations.');
