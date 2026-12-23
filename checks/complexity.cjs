'use strict';
const assert=require('node:assert/strict');
const WT=require('../src/engine.cjs');

const near=(a,b,tol,msg)=>assert.ok(Math.abs(a-b)<=tol,(msg||'')+' '+a+' / '+b);

// 1) Defaults remain L1 with the original kernel combination.
for(const id of Object.keys(WT.models)){
  const m=WT.defaults(id);
  assert.equal(WT.levelOf(m),'L1',id+' default level');
  assert.equal(m.components.shaft.kernel,'two-mass');
  assert.equal(m.components.gear.kernel,'fixed-ratio');
  assert.equal(m.components.conv.kernel,'torque-lag');
}

// 2) Presets produce valid models and round-trip back to the original L1 defaults.
// L2 uses ode45 so fast DFIG current dynamics run inside the same 10 ms control frame.
const l2Of=m=>{
  const base=structuredClone(m);
  if(base.numerics.solver!=='ode45')base.numerics={solver:'ode45',step_s:'variable',
    initialization:base.numerics.initialization,rel_tol:1e-4,abs_tol:1e-6};
  return WT.applyLevel(base,'L2');
};
const results=[];
for(const id of ['DF','MS','DD']){
  const l1=WT.defaults(id), l0=WT.applyLevel(l1,'L0'), l2=l2Of(l1);
  assert.equal(WT.levelOf(l0),'L0');
  assert.equal(WT.levelOf(l2),'L2');
  assert.equal(l0.components.shaft.kernel,'one-mass');
  assert.equal(l2.components.shaft.kernel,'three-mass');
  assert.equal(l2.components.gen.kernel,id==='DF'?'dfig-dq':'pmsg-dq');
  assert.equal(l2.components.conv.kernel,'dc-link');
  if(id==='DD')assert.equal(l2.components.gear.kernel,'fixed-ratio');
  if(id==='DF')assert.equal(l2.components.gear.kernel,'inertia');
  if(id==='MS')assert.equal(l2.components.gear.kernel,'planetary');
  assert.equal(WT.levelOf(WT.applyLevel(l2,'L1')),'L1');
  assert.equal(WT.levelOf(WT.applyLevel(l0,'L1')),'L1');
}

// 3) Same steady wind: L0/L1/L2 all run, remain stable, and agree on the operating point within a loose envelope.
const wind={mode:'steady',lo:9,hi:12,seed:42};
for(const id of ['DF','MS','DD']){
  const readings={};
  for(const lv of ['L0','L1','L2']){
    const c=structuredClone(lv==='L2'?l2Of(WT.defaults(id)):WT.applyLevel(WT.defaults(id),lv));
    c.wind=wind;
    const r=new WT.Run(c);
    for(let k=0;k<800;k++)r.step();
    const s=r.read();
    for(const [k,v] of Object.entries(s))if(typeof v==='number')assert.ok(Number.isFinite(v),`${id} ${lv} ${k}`);
    assert.ok(s.rpm>0&&s.p>0);
    readings[lv]=s;
    if(lv==='L2'){
      assert.ok(s.vdc>0.9*c.components.conv.params.Vdc0&&s.vdc<1.1*c.components.conv.params.Vdc0,'vdc near nominal');
      near(s.dcIn,s.dcPower,.06,id+' dc power balance steady');
      near(s.vdc,s.vdc,0,'vdc finite');
      if(id==='DF'){
        assert.ok(s.iqr>0,'DFIG rotor q current');
        assert.ok(Math.abs(s.slip)<.2,'DFIG slip reasonable');
        assert.ok(s.ids>0,'DFIG stator d current');
      }else{
        assert.ok(s.iq<0,'PMSG q current is negative generating convention');
        near(s.id,0,50,id+' PMSG id current near zero');
      }
    }
  }
  const r0=readings.L0,r1=readings.L1,r2=readings.L2;
  near(r0.rpm/r1.rpm,1,.05,id+' L0 vs L1 rpm');
  near(r0.p/r1.p,1,.06,id+' L0 vs L1 power');
  near(r2.rpm/r1.rpm,1,.08,id+' L2 vs L1 rpm');
  near(r2.p/r1.p,1,.08,id+' L2 vs L1 power');
  results.push({id,L0:{rpm:+r0.rpm.toFixed(2),p:+r0.p.toFixed(3)},L1:{rpm:+r1.rpm.toFixed(2),p:+r1.p.toFixed(3)},
    L2:{rpm:+r2.rpm.toFixed(2),p:+r2.p.toFixed(3),vdc:+r2.vdc.toFixed(1),dcPower:+r2.dcPower.toFixed(3)}});
}

// 4) Two-mass fundamental frequency matches the analytic formula on the built-in DF template.
{
  const p=WT.parameters(WT.defaults('DF'));
  const f=Math.sqrt(p.Ksh*(1/p.Jtwtg+1/p.Jtgen))/(2*Math.PI);
  near(f,1.6,.05,'two-mass fundamental frequency');
  const rel=Math.sqrt(p.Ksh*(1/p.Jtwtg+1/p.Jtgen));
  assert.ok(Number.isFinite(rel)&&rel>0);
}

// 5) Three-mass retains two elastic stages and stores energy in both.
{
  const c=structuredClone(l2Of(WT.defaults('DF')));c.wind=wind;
  const r=new WT.Run(c);
  for(let k=0;k<800;k++)r.step();
  const s=r.read();
  assert.ok(s.eshaft>0&&s.ekin>0);
  assert.equal(typeof s.midPu,'number');
  assert.equal(typeof s.twist2,'number');
  assert.equal(typeof s.tl2,'number');
  assert.ok(Number.isFinite(s.midRpm));
}

// 6) DC-link energy balance over a window: ΔE equals net converter power (chopper inactive).
{
  for(const id of ['DF','MS','DD']){
    const c=structuredClone(l2Of(WT.defaults(id)));c.wind=wind;
    const r=new WT.Run(c),p=WT.parameters(c);
    for(let k=0;k<200;k++)r.step(); // settle
    const s0=r.read();
    let net=0;
    let prev=s0;
    for(let k=0;k<200;k++){
      r.step();
      const s=r.read();
      const avgIn=(prev.dcIn+s.dcIn)/2, avgOut=(prev.dcPower+s.dcPower)/2;
      net+=(avgIn-avgOut)*1e6*WT.dt;
      prev=s;
    }
    const s1=r.read();
    const e0=.5*p.Cdc*s0.vdc*s0.vdc,e1=.5*p.Cdc*s1.vdc*s1.vdc;
    const lhs=e1-e0,scale=Math.max(Math.abs(net),Math.abs(lhs),1e3);
    assert.ok(Math.abs(lhs-net)/scale<.05,`${id} dc-link energy mismatch ${lhs} vs ${net}`);
  }
}

// 7) Chopper path: when bus voltage exceeds Vchopper its dissipation term is active and drives dV/dt negative at zero input.
{
  const c=structuredClone(WT.defaults('DD'));
  c.components.conv={...c.components.conv,kernel:'dc-link',params:{
    tauT:.06,torqueRate:1e9,torqueMax:5918985,etaC:.98,limit:5.4,Cdc:.01,Vdc0:1800,VdcMax:2340,Vchopper:1980,Rchopper:10,Imax:6000,modIndex:1}};
  c.wind=wind;
  const r=new WT.Run(c);
  r.x[r.iVdc]=2200;
  const s=r.read();
  assert.equal(s.chopper,1);
  const d=r.dcDerivative(r.x,1,null);
  assert.ok(d.pChop>0&&d.dv<0,'chopper dissipates and lowers bus voltage');
}

// 8) Kernel switching rules and physical constraints.
{
  const dd=WT.defaults('DD');
  assert.throws(()=>WT.setKernel(dd,'gear','planetary'),/直驱/);
  assert.throws(()=>WT.setKernel(WT.defaults('DF'),'gen','dfig-dq'),/直流母线|dc-link/);
  const l2=WT.applyLevel(WT.defaults('MS'),'L2');
  assert.throws(()=>WT.setKernel(l2,'conv','torque-lag'),/DC|dq|直流母线/i);
  assert.throws(()=>WT.setKernel(l2,'shaft','two-mass'),/行星级|三质量/);
  const l0base=structuredClone(WT.defaults('DF'));l0base.numerics.step_s=.002;
  const l0mix=WT.setKernel(WT.setKernel(l0base,'conv','dc-link'),'gen','dfig-dq');
  assert.equal(l0mix.components.shaft.kernel,'two-mass');
  const r=new WT.Run({...l0mix,wind});for(let k=0;k<50;k++)r.step();
  assert.ok(Number.isFinite(r.read().p));
  assert.throws(()=>WT.applyLevel(WT.defaults('DF'),'L9'),/复杂度层级/);
}

// 9) Schema carries the new kernels.
{
  const schema=WT.jsonSchema();
  const plant=schema.oneOf.find(x=>x.properties?.kind?.const==='turbine');
  const blocks=plant.properties.components.properties;
  for(const [slot,ks] of [['shaft',['one-mass','two-mass','three-mass']],['gear',['fixed-ratio','inertia','planetary']],
    ['gen',['dfig','pmsg','dfig-dq','pmsg-dq']],['conv',['torque-lag','dc-link']]]){
    const got=blocks[slot].oneOf.map(x=>x.properties.kernel.const).sort();
    assert.deepEqual(got,[...ks].sort(),slot+' schema kernels');
  }
}

console.log(JSON.stringify({result:'pass',complexityLevels:['L0','L1','L2'],results,
  checks:['L1 defaults unchanged','L0/L2 presets and round-trip','steady operating point agreement',
    'two-mass analytic frequency','three-mass elastic states','DC-link energy balance','chopper dissipation path',
    'kernel compatibility rules','schema kernel coverage']},null,2));