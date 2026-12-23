'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const WT=require('../src/engine.cjs');
const root=path.resolve(__dirname,'..'),example='examples/import/Example-22MS';
const read=f=>JSON.parse(fs.readFileSync(path.join(root,f),'utf8').replace(/^\uFEFF/,''));
function tool(...args){
  const r=spawnSync(process.execPath,['tools/model-tool.cjs',...args],{cwd:root,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  return JSON.parse(r.stdout);
}
const sample=tool('convert',example+'.source.json','--cp',example+'.cp.csv','--shaft-si',example+'.shaft-si.json');
assert.deepEqual(sample,read(example+'.json'));
assert.equal(sample.components.aero.data.cp.length,9);
const part=tool('component',example+'.json','aero');
assert.deepEqual(part,read(example+'-aero.json'));
const hybrid=WT.replacePart(WT.defaults('MS'),part);
assert.equal(hybrid.components.aero.params.R,50);
assert.equal(hybrid.components.ctrl.params.rated,5);
assert.throws(()=>WT.replacePart(WT.defaults('DD'),WT.exportPart(WT.defaults('DF'),'gen')),/拓扑/);
const shaftAsset=WT.exportPart(sample,'shaft');
assert.equal(sample.provenance.kind,'engineering-template');
assert.ok(shaftAsset.provenance.sources.some(s=>s.includes('.shaft-si.json SHA-256 ')));
assert.ok(shaftAsset.provenance.sources.every(s=>!s.includes('.cp.csv')));
assert.ok(shaftAsset.provenance.assumptions.some(s=>s.includes('2200000 W')));
assert.throws(()=>WT.replacePart(WT.defaults('DD'),shaftAsset),/步长/);
const withShaft=WT.replacePart(WT.defaults('MS'),shaftAsset);
const J=(m,k,s)=>m.components.shaft.params[k]*m.components.ctrl.params.rated*1e6/
  (m.components.gear.params[s]*Math.PI/30)**2;
assert.ok(Math.abs(J(sample,'Jtwtg','rotorRpm')-J(withShaft,'Jtwtg','rotorRpm'))<1e-6);
assert.ok(Math.abs(J(sample,'Jtgen','genRpm')-J(withShaft,'Jtgen','genRpm'))<1e-7);
assert.throws(()=>{const b={...shaftAsset};delete b.base;WT.checkPart(b)},/轴系部件/);
const invalid=structuredClone(sample);invalid.components.aero.data.cp[0].pop();
assert.throws(()=>WT.validate(invalid),/Cp/);
const old=read('checks/fixtures/DF-v1.json');
assert.equal(WT.validate(old).format,WT.format);
const runReport=tool('probe',example+'.json','--seconds','60');
assert.equal(runReport.sim_s,60);
assert.equal(runReport.base.solver,'ode3');
assert.equal(runReport.reference.solver,'ode45');
assert.ok(runReport.final.p>0&&runReport.final.p<2.5);
const ctl=structuredClone(sample);ctl.wind={mode:'csv',lo:9,hi:13,seed:42,rows:[[0,9,0,0,0,13000],[.2,9,3,6,9,21000],[4,9,3,6,9,21000]]};
const run=new WT.Run(ctl);
for(let i=0;i<200;i++)run.step();
const s=run.read();
assert.ok(s.beta1<s.beta2&&s.beta2<s.beta3);
assert.equal(s.tref,21);
assert.deepEqual(WT.jsonSchema(),read('schemas/windtwin-model-v2.schema.json'));
console.log(JSON.stringify({imported:sample.model,seconds:runReport.sim_s,final_MW:runReport.final.p,
  max_abs_vs_reference:runReport.max_abs_vs_reference,verified:['Cp CSV conversion','SI shaft conversion',
  'whole model import','component assembly','cross-base physical inertia','v1 conversion','external three-blade case','schema parity']},null,2));
