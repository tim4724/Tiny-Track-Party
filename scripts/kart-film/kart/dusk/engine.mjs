import path from 'node:path';
// the film engine (dusk/build.sh): the game's own, plus a golden hour and clean plates; day shots without fx run on the shipped one
export async function engine(p,{dusk=false,fx=0}={}){if(!dusk&&!fx)return;await p.addInitScript(([d,f])=>{globalThis.__dusk=d;globalThis.__fx=f},[dusk?1:0,fx]);
 for(const [e,t] of [['mjs','text/javascript'],['wasm','application/wasm']])await p.route('**/ttp_runtime.'+e+'*',r=>r.fulfill({path:path.resolve('scratch/kart/dusk/engine/ttp_runtime.'+e),contentType:t}))}
