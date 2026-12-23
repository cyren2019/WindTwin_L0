'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const WT=require('../src/engine.cjs'),LabClock=require('../src/session.cjs');
const root=path.resolve(__dirname,'..');
const near=(a,b,tol,msg)=>assert.ok(Math.abs(a-b)<=tol,(msg||'')+' '+a+' / '+b);

// 1) Defaults remain ode3 + 10 ms and the default trajectory is bit-identical.
for(const id of Object.keys(WT.models)){
  const m=WT.defaults(id);
  assert.equal(m.numerics.solver,'ode3');assert.equal(m.numerics.step_s,.01);
}
{
  const r=new WT.Run(WT.defaults('CCWE87DF'));
  for(let k=0;k<6000;k++)r.step();
  const s=r.read();
  assert.equal(s.t,60);assert.equal(s.grpm,1818.702451604871);assert.equal(s.p,1.5402197081096731);
  assert.equal(s.rpm,17.57126565045723);
}

// 2) Solver and step-size validation, normalization and schema coverage.
{
  const l0=WT.applyLevel(WT.defaults('MS'),'L0');
  for(const solver of WT.fixedSolvers)for(const step_s of WT.stepOptions){
    const c=structuredClone(l0);c.numerics={solver,step_s,initialization:c.numerics.initialization};
    assert.equal(WT.validate(c).numerics.solver,solver);
  }
  const base=WT.defaults('MS');
  assert.throws(()=>WT.validate({...base,numerics:{solver:'ode9',step_s:.01,initialization:'fixed-pu'}}),/求解器/);
  assert.throws(()=>WT.validate({...base,numerics:{solver:'ode3',step_s:.0125,initialization:'fixed-pu'}}),/步长/);
  assert.throws(()=>WT.validate({...base,numerics:{solver:'ode3',step_s:.01,initialization:'fixed-pu',rel_tol:1e-4}}));
  assert.throws(()=>WT.validate({...base,numerics:{solver:'ode45',step_s:.01,initialization:'fixed-pu'}}),/ode45/);
  assert.throws(()=>WT.validate({...base,numerics:{solver:'ode45',step_s:'variable',initialization:'fixed-pu',rel_tol:1e-12}}),/rel_tol/);
  assert.throws(()=>WT.validate({...base,numerics:{solver:'ode45',step_s:'variable',initialization:'fixed-pu',abs_tol:0}}),/abs_tol/);
  const variable=structuredClone(base);
  variable.numerics={solver:'ode45',step_s:'variable',initialization:variable.numerics.initialization};
  const normalized=WT.validate(variable);
  assert.deepEqual(normalized.numerics,{solver:'ode45',step_s:'variable',initialization:'equilibrium',rel_tol:1e-4,abs_tol:1e-6});
  const plant=WT.jsonSchema().oneOf.find(x=>x.properties?.kind?.const==='turbine');
  const numerics=plant.properties.numerics;
  const fixed=numerics.oneOf.find(x=>x.properties.solver?.enum);
  const adaptive=numerics.oneOf.find(x=>x.properties.solver?.const==='ode45');
  assert.deepEqual(fixed.properties.solver.enum,WT.fixedSolvers);
  assert.deepEqual(fixed.properties.step_s.enum,WT.stepOptions);
  assert.equal(adaptive.properties.step_s.const,'variable');
  assert.deepEqual(adaptive.required,['solver','step_s','initialization']);
}

// 3) Solver-specific stability bounds reject unstable combinations and presets preserve numerics.
{
  const df=WT.defaults('DF');
  assert.throws(()=>WT.validate({...df,numerics:{solver:'ode1',step_s:.05,initialization:df.numerics.initialization}}),/参数过快/);
  for(const solver of ['ode2','ode3','ode4']){
    assert.equal(WT.validate({...df,numerics:{solver,step_s:.05,initialization:df.numerics.initialization}}).numerics.solver,solver);
  }
  assert.throws(()=>WT.applyLevel(WT.defaults('DF'),'L2'),/参数过快/);
  const ode45=structuredClone(df);
  ode45.numerics={solver:'ode45',step_s:'variable',initialization:df.numerics.initialization,rel_tol:1e-4,abs_tol:1e-6};
  const dfL2=WT.applyLevel(ode45,'L2');
  assert.deepEqual(dfL2.numerics,ode45.numerics);
  assert.throws(()=>WT.validate({...dfL2,numerics:{solver:'ode3',step_s:.01,initialization:dfL2.numerics.initialization}}),/参数过快/);
  assert.equal(WT.validate({...dfL2,numerics:{solver:'ode3',step_s:.002,initialization:dfL2.numerics.initialization}}).numerics.solver,'ode3');
  assert.equal(WT.validate({...dfL2,numerics:{solver:'ode2',step_s:.001,initialization:dfL2.numerics.initialization}}).numerics.solver,'ode2');
  assert.throws(()=>WT.validate({...dfL2,numerics:{solver:'ode1',step_s:.001,initialization:dfL2.numerics.initialization}}),/参数过快/);
  for(const [solver,step_s] of [['ode3',.002],['ode2',.001]]){
    const run=new WT.Run(WT.validate({...dfL2,numerics:{solver,step_s,initialization:dfL2.numerics.initialization}}));
    for(let k=0;k<50;k++)run.step();
    assert.ok(Number.isFinite(run.read().p),solver+' accepted L2 step runs');
  }
  const msL2=WT.applyLevel(WT.defaults('MS'),'L2');
  assert.equal(WT.validate({...msL2,numerics:{solver:'ode3',step_s:.01,initialization:msL2.numerics.initialization}}).numerics.solver,'ode3');
  assert.throws(()=>WT.validate({...msL2,numerics:{solver:'ode1',step_s:.01,initialization:msL2.numerics.initialization}}),/参数过快/);
  const fixed=structuredClone(df);
  fixed.numerics={solver:'ode4',step_s:.002,initialization:df.numerics.initialization};
  assert.deepEqual(WT.setKernel(fixed,'shaft','one-mass').numerics,fixed.numerics);
}

// 4) Fixed solvers converge toward a tight ode45 reference and advance by their own step.
const convergenceErrors={};
{
  const base=WT.defaults('DF'),p=WT.parameters(base),torque=p.rated*1e6/(p.genRpm*Math.PI/30);
  base.wind={mode:'csv',lo:10,hi:10,seed:42,rows:[[0,10,0,0,0,torque],[20,10,0,0,0,torque]]};
  const runTo=(c,seconds)=>{
    const r=new WT.Run(c),n=Math.round(seconds/WT.frameOf(c));
    for(let k=0;k<n;k++)r.step();
    return r.read();
  };
  const refC=structuredClone(base);
  refC.numerics={solver:'ode45',step_s:'variable',initialization:base.numerics.initialization,rel_tol:1e-9,abs_tol:1e-11};
  const ref=runTo(refC,10);
  for(const solver of WT.fixedSolvers){
    const at={};
    for(const ms of [20,10,5]){
      const c=structuredClone(base);
      c.numerics={solver,step_s:ms/1000,initialization:base.numerics.initialization};
      at[ms]=Math.abs(runTo(c,10).grpm-ref.grpm);
    }
    convergenceErrors[solver]=at;
    assert.ok(at[20]>at[5]*3,solver+' coarse/fine convergence');
    const limit={ode1:3e-2,ode2:1e-5,ode3:1e-6,ode4:1e-6}[solver];
    assert.ok(at[5]<limit,solver+' 5ms error '+at[5]);
  }
  for(const [rel_tol,abs_tol] of [[1e-3,1e-5],[1e-4,1e-6],[1e-5,1e-7]]){
    const c=structuredClone(base);
    c.numerics={solver:'ode45',step_s:'variable',initialization:base.numerics.initialization,rel_tol,abs_tol};
    assert.ok(Math.abs(runTo(c,10).grpm-ref.grpm)<1e-2,'ode45 accuracy '+rel_tol);
  }
  const c50=structuredClone(base);
  c50.numerics={solver:'ode3',step_s:.05,initialization:base.numerics.initialization};
  const r50=new WT.Run(c50);r50.step();near(r50.read().t,.05,1e-12,'50 ms step advances 50 ms');
  const rv=new WT.Run({...structuredClone(base),numerics:{solver:'ode45',step_s:'variable',
    initialization:base.numerics.initialization,rel_tol:1e-4,abs_tol:1e-6}});
  for(let k=0;k<100;k++)rv.step();
  near(rv.read().t,1,1e-12,'ode45 keeps 10 ms frame');
}

// 5) Cumulative real-time metrics, reset, and frame-aware scheduling.
{
  const clock=new LabClock(performance.now(),'CCWE87DF');
  clock.apply({op:'pause'});
  clock.advance(performance.now()-20);
  let pack=clock.packet();
  assert.equal(pack.late,1);assert.equal(pack.endFrames,1);assert.equal(pack.jitter,0);
  assert.ok(pack.min<=pack.mean&&pack.mean<=pack.peak);
  assert.equal(pack.endMin,pack.endMax);
  clock.advance(performance.now());
  pack=clock.packet();
  assert.equal(pack.endFrames,2);assert.equal(pack.late,1);
  assert.ok(pack.jitter>0&&pack.endMin<pack.endMax);
  clock.apply({op:'reset'});
  pack=clock.packet();
  assert.equal(pack.late,0);assert.equal(pack.endFrames,0);assert.equal(pack.mean,0);
  assert.equal(pack.peak,0);assert.equal(pack.min,0);assert.equal(pack.jitter,0);
  const ms50=structuredClone(WT.defaults('DF'));
  ms50.numerics={solver:'ode3',step_s:.05,initialization:ms50.numerics.initialization};
  clock.apply({op:'load',config:ms50},performance.now());
  assert.equal(clock.frameMs(),50);assert.equal(clock.packet().stepMs,50);
  const t0=clock.epoch;clock.tick(t0+120);
  assert.equal(clock.r.k,2);near(clock.r.read().t,.1,1e-12,'scheduler uses 50 ms frames');
  const vo=structuredClone(WT.defaults('DF'));
  vo.numerics={solver:'ode45',step_s:'variable',initialization:vo.numerics.initialization};
  clock.apply({op:'load',config:vo},performance.now());
  pack=clock.packet();
  assert.equal(clock.frameMs(),10);assert.equal(pack.stepMs,10);assert.equal(pack.variable,true);
}

// 6) CLI solver/step options and cumulative compute distribution.
{
  const run=args=>{
    const r=spawnSync(process.execPath,['run_ccwe87df.cjs',...args],{cwd:root,encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout);
  };
  const rep=run(['--seconds','0.2','--solver','ode4','--step-ms','5']);
  assert.equal(rep.solver,'ode4');assert.equal(rep.step_ms,5);assert.equal(rep.variable,false);
  assert.equal(rep.steps,40);near(rep.sim_s,.2,1e-9);
  assert.ok(rep.step_and_output.min_ms<=rep.step_and_output.mean_ms&&rep.step_and_output.mean_ms<=rep.step_and_output.max_ms);
  const rep45=run(['--seconds','0.2','--solver','ode45','--rel-tol','1e-5','--abs-tol','1e-7']);
  assert.equal(rep45.solver,'ode45');assert.equal(rep45.variable,true);assert.equal(rep45.step_ms,10);
  assert.equal(rep45.steps,20);assert.equal(rep45.rel_tol,1e-5);assert.equal(rep45.abs_tol,1e-7);
  near(rep45.sim_s,.2,1e-9);
}

// 7) Built page exposes solver, step, tolerance and metric UI.
{
  const bundle=fs.readFileSync(path.join(root,'WindTwin_L0.html'),'utf8');
  for(const marker of ['id="solver-select"','id="step-select"','id="solver-choice"','id="rel-tol"','id="abs-tol"',
    'function renderSolverControls','solverInfo']){
    assert.ok(bundle.includes(marker),'missing '+marker);
  }
}

console.log(JSON.stringify({result:'pass',solvers:WT.solvers,stepOptions:WT.stepOptions.map(x=>x*1000),
  convergence_errors_grpm:convergenceErrors,
  checks:['default ode3 10 ms bit-identical','numerics validation and schema','stability bound rejection and preset preservation',
    'fixed solver convergence and step timing','ode45 tolerance and 10 ms frame','cumulative metrics reset and frame-aware scheduling',
    'CLI solver and step options','built page solver controls']},null,2));