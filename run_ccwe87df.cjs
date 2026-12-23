'use strict';
const fs = require('node:fs');
const {parseArgs} = require('node:util');
const {setTimeout: delay} = require('node:timers/promises');
const WT = require('./src/engine.cjs');
const data = require('./src/ccwe87df-data.cjs');
const stepMs = WT.dt * 1000;

const columns = [
  ['t','time_s'],['v','wind_ms'],['rpm','rotor_rpm'],['grpm','gen_rpm'],
  ['beta1','beta1_deg'],['beta2','beta2_deg'],['beta3','beta3_deg'],
  ['bref1','beta1_cmd_deg'],['bref2','beta2_cmd_deg'],['bref3','beta3_cmd_deg'],
  ['te','torque_kNm'],['tref','torque_cmd_kNm'],['tsr','tsr'],['cp','cp'],
  ['pa','aero_MW'],['ps','estimated_stator_MW'],['pc','estimated_branch_MW'],
  ['p','grid_MW'],['slip','slip'],['eshaft','shaft_energy_MJ'],
];

function distribution(values){
  values.sort((a,b)=>a-b);
  const q = p=>values[Math.max(0,Math.ceil(values.length*p)-1)];
  return {p50_ms:q(.5),p99_ms:q(.99),max_ms:values.at(-1)};
}

async function main(){
  const {values:a}=parseArgs({options:{
    csv:{type:'string'}, seconds:{type:'string'}, output:{type:'string'},
    paced:{type:'boolean'}, substeps:{type:'string',default:'1'},
    'sample-ms':{type:'string',default:'100'}, help:{type:'boolean'},
  }});
  if(a.help){
    console.log('node run_ccwe87df.cjs [--csv input.csv] [--seconds 200] [--output states.csv] [--paced] [--substeps 1|2|4|8] [--sample-ms 100]');
    return;
  }
  const config=WT.defaults('CCWE87DF');
  if(a.csv){
    const file=fs.statSync(a.csv);
    if(!file.isFile()||file.size>500000)throw Error('回放 CSV 需小于 500 kB');
    config.wind={...config.wind,mode:'csv',rows:WT.parseCsv(fs.readFileSync(a.csv,'utf8'))};
  }
  WT.validate(config);
  const duration=Number(a.seconds??(a.csv?config.wind.rows.at(-1)[0]:data.stop));
  const count=Math.round(duration/WT.dt),stride=Number(a['sample-ms'])/stepMs,sub=Number(a.substeps);
  if(!Number.isFinite(duration)||duration<WT.dt||duration>3600||!Number.isInteger(stride)||stride<1||
      ![1,2,4,8].includes(sub))throw Error('需要 0.01～3600 秒、有效子步数和 10 ms 整数倍采样间隔');
  const run=new WT.Run(config,sub),rows=a.output?[run.read()]:null;
  const compute=[],release=[],finish=[];
  let misses=0,longest=0,streak=0;
  const begin=performance.now();
  for(let i=1;i<=count;i++){
    const scheduled=begin+i*stepMs;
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
      if(ended>scheduled+stepMs){misses++;streak++;longest=Math.max(longest,streak)}
      else streak=0;
    }
    if(rows&&(i%stride===0||i===count))rows.push(state);
  }
  const elapsed=(performance.now()-begin)/1000;
  if(rows){
    const csv=[columns.map(x=>x[1]).join(','),...rows.map(s=>columns.map(([key])=>s[key]).join(','))].join('\n');
    fs.writeFileSync(a.output,csv+'\n');
  }
  console.log(JSON.stringify({
    model:config.model,source:'WTG87MZ20150305.slx',input:config.wind.mode,platform:process.platform,
    solver:'ode3',paced:!!a.paced,step_ms:stepMs,integration_step_ms:stepMs/sub,
    steps:run.k,sim_s:run.k*WT.dt,wall_s:elapsed,sim_to_wall_ratio:(run.k*WT.dt)/elapsed,
    step_and_output:distribution(compute),
    ...(a.paced?{release_lateness:distribution(release),output_lateness:distribution(finish),
      deadline_misses:misses,longest_consecutive_misses:longest}:{}),
    final:run.read(),output:a.output??null,
  },null,2));
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
