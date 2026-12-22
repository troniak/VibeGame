// Preserve identity, circular references, Maps, Sets and non-finite numbers.
export function encodeGraph(value){
 const refs=new Map(),nodes=[];
 function visit(v){if(v===undefined)return{u:1};if(typeof v==='number'&&!Number.isFinite(v))return{n:String(v)};if(v===null||typeof v!=='object')return v;if(refs.has(v))return{r:refs.get(v)};let i=nodes.length;refs.set(v,i);nodes.push(null);let node=v instanceof Map?['M',[...v].map(([k,x])=>[visit(k),visit(x)])]:v instanceof Set?['S',[...v].map(visit)]:Array.isArray(v)?['A',v.map(visit)]:['O',Object.fromEntries(Object.entries(v).filter(([k,x])=>typeof x!=='function').map(([k,x])=>[k,visit(x)]))];nodes[i]=node;return{r:i};}
 return JSON.stringify({root:visit(value),nodes});
}
export function decodeGraph(encoded){let {root,nodes}=JSON.parse(encoded),values=nodes.map(([t])=>t==='M'?new Map():t==='S'?new Set():t==='A'?[]:{});function read(v){if(v&&typeof v==='object'){if('r'in v)return values[v.r];if('u'in v)return undefined;if('n'in v)return Number(v.n);}return v;}nodes.forEach(([t,data],i)=>{let o=values[i];if(t==='M')data.forEach(([k,v])=>o.set(read(k),read(v)));else if(t==='S')data.forEach(v=>o.add(read(v)));else if(t==='A')data.forEach(v=>o.push(read(v)));else Object.entries(data).forEach(([k,v])=>{if(!['__proto__','constructor','prototype'].includes(k))o[k]=read(v);});});return read(root);}
export const cloneGraph=value=>decodeGraph(encodeGraph(value));
