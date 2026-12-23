'use strict';
const WT=require('../src/engine.cjs'), assert=require('node:assert/strict');
const near=(a,b,tol=1e-8)=>assert.ok(Math.abs(a-b)<tol,'mismatch '+a+' / '+b);
const cases=[];
let maxPowerBalance=0,maxSpeedDiff=0,maxPowerDiff=0,seen=0;
for(const id of Object.keys(WT.models))for(const mode of ['steady','step','gust','ramp','noise','csv']){
  const c=WT.defaults(id);
  c.wind={mode,lo:8,hi:14,seed:42};
  if(mode==='csv')c.wind.rows=[[0,8],[5,9],[17,15],[28,10],[42,8]];
  const p=WT.parameters(c);
  const ref=structuredClone(c);
  ref.numerics={solver:'ode45',step_s:'variable',initialization:c.numerics.initialization,rel_tol:1e-4,abs_tol:1e-6};
  const r=new WT.Run(c),q=new WT.Run(ref);
  assert.equal(r.config.format,WT.format);
  let maxSpeed=0,dSpeed=0,dPower=0;
  for(let k=0;k<=6000;k++){
    const s=r.read(),t=q.read();
    for(const v of Object.values(s))if(typeof v==='number')assert.ok(Number.isFinite(v));
    const residual=s.pa-s.p-s.de-((s.gearLoss??0)+(s.genLoss??0)+(s.convLoss??0)+s.shaftDamping)/1000;
    maxPowerBalance=Math.max(maxPowerBalance,Math.abs(residual));seen++;
    near(residual,0);near(s.pc+s.ps,s.p);
    near(s.beta1,s.beta2);near(s.beta2,s.beta3);
    assert.ok(s.rpm>0&&s.grpm>0&&s.eshaft>=0&&s.ekin>0);
    if(c.type!=='DF'){assert.equal(s.slip,null);near(s.ps,0)}
    maxSpeed=Math.max(maxSpeed,s.rpm);
    dSpeed=Math.max(dSpeed,Math.abs(s.rpm-t.rpm));dPower=Math.max(dPower,Math.abs(s.p-t.p));
    r.step();q.step();
  }
  maxSpeedDiff=Math.max(maxSpeedDiff,dSpeed);maxPowerDiff=Math.max(maxPowerDiff,dPower);
  assert.ok(dSpeed<.2&&dPower<.1,`${id} ${mode} ${dSpeed} ${dPower}`);
  const end=r.read();
  if(mode==='step'&&id!=='CCWE87DF'){near(end.p,p.rated,.03);near(end.rpm,p.rotorRpm,.03)}
  cases.push({id,mode,maxSpeed,dSpeed,dPower});
}
const bad=WT.defaults('DD');bad.components.gear.params.genRpm*=2;assert.throws(()=>WT.validate(bad));
const old={version:1,type:'DF',p:{tauB:.25},wind:{mode:'csv',lo:8,hi:14,seed:42,rows:[[0,8],[1,9]]}};
assert.equal(WT.validate(old).kind,'turbine');
const c=WT.defaults('DF');c.wind.mode='noise';
const r1=new WT.Run(c),r2=new WT.Run(c);
for(let k=0;k<1000;k++){r1.step();r2.step()}
assert.deepEqual(r1.read(),r2.read());
console.log(JSON.stringify({summary:{cases:cases.length,seen,maxPowerBalance,maxSpeedDiff,maxPowerDiff},cases},null,2));
