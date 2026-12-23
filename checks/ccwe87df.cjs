'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const WT = require('../src/engine.cjs');
const model = require('../src/ccwe87df.cjs');
const input = model.data;
const near = (a,b,tol=1e-10)=>assert.ok(Math.abs(a-b)<=tol,`${a} vs ${b}`);

for(const [file,hash] of Object.entries(input.source)){
  const src=path.join(__dirname,'..','..','CCWE87DF',file);
  if(fs.existsSync(src))assert.equal(crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex'),hash);
}
assert.equal(input.lambda.length,181);
assert.equal(input.beta.length,61);
assert.equal(input.wind.length,9000);
assert.equal(input.step,.01);
for(let i=0;i<input.lambda.length;i++)for(let j=0;j<input.beta.length;j++){
  near(model.lookupCp(input.lambda[i],input.beta[j]),input.cp[i][j]);
}
const i=26,j=11;
near(model.lookupCp((input.lambda[i]+input.lambda[i+1])/2,(input.beta[j]+input.beta[j+1])/2),
  (input.cp[i][j]+input.cp[i][j+1]+input.cp[i+1][j]+input.cp[i+1][j+1])/4);

const config=WT.defaults('CCWE87DF'),r=new WT.Run(config);
const ref=structuredClone(config);
ref.numerics={solver:'ode45',step_s:'variable',initialization:config.numerics.initialization,rel_tol:1e-4,abs_tol:1e-6};
const q=new WT.Run(ref);
const trace=[r.read()],maxAbs={rotor_rpm:0,gen_rpm:0,pitch_deg:0,power_MW:0};
let minBranch=0,maxBranch=0,minGrid=Infinity,maxGrid=-Infinity;
for(let k=1;k<=Math.round(input.stop/WT.dt);k++){
  r.step();q.step();
  const s=r.read(),t=q.read();
  for(const key of ['rpm','grpm','p','beta','beta1','cp','te','ps','pc','de','eshaft']){
    assert.ok(Number.isFinite(s[key]),key);
  }
  near(s.ps+s.pc,s.p);
  near(s.pa-s.p-s.shaftDamping/1000,s.de);
  assert.equal(s.beta1,s.beta2);
  maxAbs.rotor_rpm=Math.max(maxAbs.rotor_rpm,Math.abs(s.rpm-t.rpm));
  maxAbs.gen_rpm=Math.max(maxAbs.gen_rpm,Math.abs(s.grpm-t.grpm));
  maxAbs.pitch_deg=Math.max(maxAbs.pitch_deg,Math.abs(s.beta-t.beta));
  maxAbs.power_MW=Math.max(maxAbs.power_MW,Math.abs(s.p-t.p));
  minBranch=Math.min(minBranch,s.pc);maxBranch=Math.max(maxBranch,s.pc);
  minGrid=Math.min(minGrid,s.p);maxGrid=Math.max(maxGrid,s.p);
  if(k%100===0)trace.push(s);
}
assert.ok(minBranch<0&&maxBranch>0);
assert.ok(maxAbs.rotor_rpm<.02&&maxAbs.gen_rpm<2&&maxAbs.pitch_deg<.1&&maxAbs.power_MW<.01);
near(r.read().v,input.wind.at(-1)[1]);

const file=path.join(__dirname,'../examples/CCWE87DF-commands.csv');
const external=WT.defaults('CCWE87DF');
external.wind.mode='csv';external.wind.rows=WT.parseCsv(fs.readFileSync(file,'utf8'));
const x=new WT.Run(external);
for(let k=0;k<700;k++)x.step();
assert.ok(x.read().beta1>x.read().beta2&&x.read().beta2>x.read().beta3);
assert.equal(x.read().tref,5.5);
assert.throws(()=>WT.validate({...external,wind:{...external.wind,rows:[[0,12,0,0,0,5500],[1,12]]}}));

// Evaluate the actual self-contained browser bundle and compare every state at 1 s intervals.
const bundle=fs.readFileSync(path.join(__dirname,'../WindTwin_L0.html'),'utf8');
const script=bundle.match(/<script>([\s\S]*?)<\/script>/)[1];
const ctx=vm.createContext({structuredClone,performance});
vm.runInContext(script,ctx);
const browserTrace=vm.runInContext(`
  const r=new WT.Run(WT.defaults('CCWE87DF'));
  const trace=[r.read()];
  for(let i=1;i<=20000;i++){r.step();if(i%100===0)trace.push(r.read())}
  JSON.stringify(trace)
`,ctx);
assert.equal(browserTrace,JSON.stringify(trace));
const cli=spawnSync(process.execPath,[path.join(__dirname,'../run_ccwe87df.cjs'),'--csv',file,'--seconds','7'],{encoding:'utf8'});
assert.equal(cli.status,0,cli.stderr);
assert.deepStrictEqual(JSON.parse(cli.stdout).final,x.read());
console.log(JSON.stringify({model:config.model,duration_s:r.read().t,steps:r.k,cp_nodes:input.lambda.length*input.beta.length,
  source_wind_records:input.wind.length,max_abs_10_vs_ode45:maxAbs,min_grid_MW:minGrid,max_grid_MW:maxGrid,
  min_est_branch_MW:minBranch,max_est_branch_MW:maxBranch,reference_final_rpm:q.read().rpm,
  checks:['source hashes','Cp table and interpolation','ode45 reference comparison','signed branch balance','3-blade CSV','browser bundle parity','offline CLI parity']},null,2));
