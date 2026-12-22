const noop=()=>{};
const fakeGL=new Proxy({getShaderParameter:()=>true,getProgramParameter:()=>true,createBuffer:()=>({}),createShader:()=>({}),createProgram:()=>({}),createTexture:()=>({}),getUniformLocation:()=>({}),getAttribLocation:()=>0},{get:(o,k)=>k in o?o[k]:noop});
const ctx2d=new Proxy({},{get:()=>noop,set:()=>true});
class Element{constructor(){this.style={setProperty:noop};this.children=[];this.classList={add:noop,remove:noop,toggle:noop};this.textContent='';this.value='normal';this.firstElementChild={style:{}};}set innerHTML(v){this._html=v;this.children=[];}get innerHTML(){return this._html||'';}append(...v){this.children.push(...v);}get firstChild(){return {remove:()=>this.children.shift()};}remove(){}setAttribute(){}addEventListener(){}focus(){}querySelector(){return new Element();}getContext(k){return k==='webgl'?fakeGL:ctx2d;}toDataURL(){return 'data:image/png;base64,';}}
const els={};const document={getElementById:id=>els[id]??=new Element(),createElement:()=>new Element(),addEventListener:noop,exitPointerLock:noop};
const window={addEventListener:noop},requestAnimationFrame=noop,setTimeout=noop,Image=class{},innerWidth=1280,innerHeight=800,devicePixelRatio=1;
const Math=Object.create(globalThis.Math);Math.random=()=>{randomState=(Math.imul(randomState,1664525)+1013904223)|0;return(randomState>>>0)/4294967296;};
