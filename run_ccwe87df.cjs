'use strict';
const fs = require('node:fs');
const {parseArgs} = require('node:util');
const {setTimeout: delay} = require('node:timers/promises');
const WT = require('./src/engine.cjs');
const data = require('./src/ccwe87df-data.cjs');

const columns = [
  ['t','time_s'],['v','wind_ms'],['rpm','rotor_rpm'],['grpm','gen_rpm'],
  ['beta1','beta1_deg'],['beta2','beta2_deg'],['beta3','beta3_deg'],
  ['bref1','beta1_cmd_deg'],['bref2','beta2_cmd_deg'],['bref3','beta3_cmd_deg'],
  ['te','torque_kNm'],['tref','torque_cmd_kNm'],['tsr','tsr'],['cp','cp'],
  ['pa','aero_MW'],['ps','estimated_stator_MW'],['pc','estimated_branch_MW'],
  ['p','grid_MW'],['slip','slip'],['eshaft','shaft_energy_MJ'],
];

function distribution(values){
  if(!values.length)return {p50_ms:null,p99_ms:null,min_ms:null,mean_ms:null,max_ms:null};
  const sorted=[...values].sort((a,b)=>a-b);
  const q = p=>sorted[Math.max(0,Math.ceil(sorted.length*p)-1)];
  const mean=sorted.reduce((a,b)=>a+b,0)/sorted.length;
  return {p50_ms:q(.5),p99_ms:q(.99),min_ms:sorted[0],mean_ms:mean,max_ms:sorted.at(-1)};
}

async function main(){
  const {values:a}=parseArgs({options:{
    csv:{type:'string'}, seconds:{type:'string'}, output:{type:'string'},
    paced:{type:'boolean'}, solver:{type:'string',default:'ode3'}, 'step-ms':{type:'string',default:'10'},
    'rel-tol':{type:'string'}, 'abs-tol':{type:'string'},
    'sample-ms':{type:'string',default:'100'}, help:{type:'boolean'},
  }});
  if(a.help){
    console.log('node run_ccwe87df.cjs [--csv input.csv] [--seconds 200] [--output states.csv] [--paced] '+
      '[--solver ode1|ode2|ode3|ode4|ode45] [--step-ms 50|20|10|5|2|1] [--rel-tol 1e-4] [--abs-tol 1e-6] [--sample-ms 100]');
    return;
  }
  if(!Object.hasOwn(WT.solverInfo,a.solver))throw Error('求解器只支持 '+WT.solvers.join('、'));
  let config=WT.defaults('CCWE87DF');
  if(a.csv){
    const file=fs.statSync(a.csv);
    if(!file.isFile()||file.size>500000)throw Error('回放 CSV 需小于 500 kB');
    config.wind={...config.wind,mode:'csv',rows:WT.parseCsv(fs.readFileSync(a.csv,'utf8'))};
  }
  if(a.solver==='ode45'){
    config.numerics={solver:'ode45',step_s:'variable',initialization:config.numerics.initialization};
    if(a['rel-tol']!==undefined)config.numerics.rel_tol=Number(a['rel-tol']);
    if(a['abs-tol']!==undefined)config.numerics.abs_tol=Number(a['abs-tol']);
  }else{
    config.numerics={solver:a.solver,step_s:Number(a['step-ms'])/1000,initialization:config.numerics.initialization};
  }
  config=WT.validate(config);
  const frameMs=WT.frameOf(config)*1000;
  const duration=Number(a.seconds??(a.csv?config.wind.rows.at(-1)[0]:data.stop));
  const count=Math.round(duration/(frameMs/1000)),stride=Number(a['sample-ms'])/frameMs;
  if(!Number.isFinite(duration)||duration<frameMs/1000||duration>3600||!Number.isInteger(stride)||stride<1)
    throw Error('需要 '+frameMs+' ms 以上至 3600 秒、有效步长和帧时长整数倍采样间隔');
  const run=new WT.Run(config),rows=a.output?[run.read()]:null;
  const compute=[],release=[],finish=[];
  let misses=0,longest=0,streak=0;
  const begin=performance.now();
  for(let i=1;i<=count;i++){
    const scheduled=begin+i*frameMs;
    if(a.paced){
      while(performance.now()<scheduled)await delay(Math.max(1,scheduled-performance.now()));
    }
    const started=performance.now();
    run.step();
    // Include the externally visible state calculation in the timed output path.
    const state=run.read(),ended=performance.now();
    compute.push(ended-started);
    if(a.paced){
      release.push(started-scheduled);finish.push(ended-scheduled);
      if(ended>scheduled+frameMs){misses++;streak++;longest=Math.max(longest,streak)}
      else streak=0;
    }
    if(rows&&(i%stride===0||i===count))rows.push(state);
  }
  const elapsed=(performance.now()-begin)/1000,simS=run.read().t;
  if(rows){
    const csv=[columns.map(x=>x[1]).join(','),...rows.map(s=>columns.map(([key])=>s[key]).join(','))].join('\n');
    fs.writeFileSync(a.output,csv+'\n');
  }
  console.log(JSON.stringify({
    model:config.model,source:'WTG87MZ20150305.slx',input:config.wind.mode,platform:process.platform,
    solver:config.numerics.solver,variable:config.numerics.solver==='ode45',paced:!!a.paced,step_ms:frameMs,
    ...(config.numerics.solver==='ode45'?{rel_tol:config.numerics.rel_tol,abs_tol:config.numerics.abs_tol}:{}),
    steps:run.k,sim_s:simS,wall_s:elapsed,sim_to_wall_ratio:simS/elapsed,
    step_and_output:distribution(compute),
    ...(a.paced?{release_lateness:distribution(release),output_lateness:distribution(finish),
      deadline_misses:misses,longest_consecutive_misses:longest}:{}),
    final:run.read(),output:a.output??null,
  },null,2));
}
main().catch(e=>{console.error(e.message);process.exitCode=1});