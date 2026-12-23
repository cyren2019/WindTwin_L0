'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const WT=require('../src/engine.cjs');
const {parseArgs}=require('node:util');

function read(filename){
  if(fs.statSync(filename).size>2097152)throw Error('模型文件需小于 2 MiB');
  return fs.readFileSync(filename,'utf8').replace(/^\uFEFF/,'');
}
function readModel(ref){
  if(Object.hasOwn(WT.models,ref))return WT.defaults(ref);
  return JSON.parse(read(ref));
}
function write(data,output){
  const body=JSON.stringify(data,null,2)+'\n';
  if(output)fs.writeFileSync(output,body);
  else process.stdout.write(body);
}
function cpCsv(filename){
  const [head,...lines]=read(filename).trim().split(/\r?\n/);
  if(head.split(',').map(x=>x.trim()).join(',')!=='tsr,pitch_deg,cp')throw Error('Cp CSV 表头应为 tsr,pitch_deg,cp');
  const points=new Map(),l=new Set(),a=new Set();
  for(const s of lines){
    const cols=s.split(',');
    const [tsr,beta,cp]=cols.map(x=>x.trim()?Number(x):NaN);
    if(cols.length!==3||![tsr,beta,cp].every(Number.isFinite))throw Error('Cp 表包含缺数或无效值');
    const key=tsr+'|'+beta;
    if(points.has(key))throw Error('Cp 表包含重复坐标 '+key);
    points.set(key,cp);l.add(tsr);a.add(beta);
  }
  const tsr=[...l].sort((a,b)=>a-b),bladeDeg=[...a].sort((a,b)=>a-b);
  if(tsr.length>256||bladeDeg.length>121||tsr.length*bladeDeg.length!==points.size)throw Error('Cp 数据应形成不超限的完整矩形网格');
  return {tsr,bladeDeg,cp:tsr.map(l=>bladeDeg.map(a=>points.get(l+'|'+a)))};
}
function fileEvidence(file){
  return path.basename(file)+' SHA-256 '+crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function withEvidence(base,sources,assumptions){
  return {...base,sources:[...new Set([...base.sources,...sources])],
    assumptions:[...new Set([...base.assumptions,...assumptions])]};
}
function convert(ref,config){
  const raw=readModel(ref);
  const origin=raw.provenance,allSources=[],allNotes=[];
  if(config.cp){
    if(raw.version!==2)throw Error('Cp CSV 只可与明确的 v2 整机或气动部件描述一起导入');
    const aero=raw.kind==='component'&&raw.slot==='aero'?raw.component:raw.components?.aero;
    if(!aero)throw Error('需要气动模块');
    aero.data=cpCsv(config.cp);
    const sources=[fileEvidence(config.cp)];
    const notes=[`Cp 长表仅重排坐标与网格，${aero.data.tsr.length} 行 TSR × ${aero.data.bladeDeg.length} 列桨距角（度）。`];
    if(raw.kind==='component')raw.provenance=withEvidence(origin,sources,notes);
    else aero.provenance=withEvidence(aero.provenance??origin,sources,notes);
    allSources.push(...sources);allNotes.push(...notes);
  }
  if(config['shaft-si']){
    if(raw.version!==2||raw.kind!=='turbine')throw Error('--shaft-si 需要 v2 整机');
    const v=JSON.parse(read(config['shaft-si']));
    const allowed=['rotor_kg_m2','generator_kg_m2','low_shaft_stiffness_nm_rad','low_shaft_damping_nms_rad','initial_speed_pu'];
    if(Object.keys(v).length!==allowed.length||!allowed.every(k=>Number.isFinite(v[k])&&(k==='low_shaft_damping_nms_rad'?v[k]>=0:v[k]>0))){
      throw Error('需要完整低速轴 SI 轴系参数：'+allowed.join(', '));
    }
    const gear=raw.components.gear.params,p=raw.components.ctrl.params.rated*1e6;
    const rw=gear.rotorRpm*Math.PI/30,gw=gear.genRpm*Math.PI/30;
    const shaft=raw.components.shaft;
    shaft.params={Jtwtg:v.rotor_kg_m2*rw**2/p,Jtgen:v.generator_kg_m2*gw**2/p,
      Ksh:v.low_shaft_stiffness_nm_rad*rw**2/p,Dsh:v.low_shaft_damping_nms_rad*rw**2/p,Winit:v.initial_speed_pu};
    const sources=[fileEvidence(config['shaft-si'])];
    const notes=[`SI→标幺依据：功率基准 ${p} W，低速轴 ${gear.rotorRpm} rpm，机侧 ${gear.genRpm} rpm。惯量用各自轴，刚度和阻尼用低速轴的角速度基准平方除以功率基准。`];
    shaft.provenance=withEvidence(shaft.provenance??origin,sources,notes);
    allSources.push(...sources);allNotes.push(...notes);
  }
  if((config.cp||config['shaft-si'])&&raw.kind==='turbine')raw.provenance=withEvidence(origin,allSources,allNotes);
  return raw.kind==='component'?WT.checkPart(raw):WT.validate(raw);
}
function probe(c,seconds){
  if(c.kind==='component')throw Error('请先用 assemble 将部件装配至适配整机，再作探测');
  if(!Number.isFinite(seconds)||seconds<.01||seconds>200)throw Error('探测时间需 0.01～200 秒');
  if(c.wind.mode==='live')throw Error('实时算例需外部数据。用回放或确定性风况验证离线求解。');
  const reference=structuredClone(c);
  reference.numerics={solver:'ode45',step_s:'variable',initialization:c.numerics.initialization,
    rel_tol:1e-5,abs_tol:1e-7};
  WT.validate(reference);
  const baseFrame=Math.round(WT.frameOf(c)*1000),refFrame=Math.round(WT.frameOf(reference)*1000);
  const gcd=(a,b)=>(b?gcd(b,a%b):a),lcmMs=baseFrame/gcd(baseFrame,refFrame)*refFrame;
  const durationMs=Math.max(lcmMs,Math.round(seconds*1000/lcmMs)*lcmMs);
  const base=new WT.Run(c),ref=new WT.Run(reference);
  const keys=['rpm','grpm','beta1','beta2','beta3','te','p'];
  const difference=Object.fromEntries(keys.map(k=>[k,0]));
  const basePer=lcmMs/baseFrame,refPer=lcmMs/refFrame,blocks=durationMs/lcmMs;
  const start=performance.now();
  for(let b=0;b<blocks;b++){
    for(let i=0;i<basePer;i++)base.step();
    for(let i=0;i<refPer;i++)ref.step();
    const a=base.read(),r=ref.read();
    for(const k of keys){
      if(!Number.isFinite(a[k])||!Number.isFinite(r[k]))throw Error('失效输出 '+k);
      difference[k]=Math.max(difference[k],Math.abs(a[k]-r[k]));
    }
  }
  const output=base.read();
  return {model:c.model,source_kind:c.provenance.kind,
    base:{solver:c.numerics.solver,step_s:c.numerics.step_s,...(c.numerics.rel_tol!==undefined?{rel_tol:c.numerics.rel_tol,abs_tol:c.numerics.abs_tol}:{})},
    reference:{solver:'ode45',step_s:'variable',rel_tol:reference.numerics.rel_tol,abs_tol:reference.numerics.abs_tol},
    frames:base.k,sim_s:output.t,wall_ms:performance.now()-start,
    max_abs_vs_reference:difference,final:output};
}
const usage=`node tools/model-tool.cjs <command> [arguments] [--output path]
  list
  schema
  describe <model-id-or-file>
  convert <model-id-or-file> [--cp table.csv] [--shaft-si shaft.json]
  component <model-id-or-file> <slot>
  assemble <model-id-or-file> <component.json> [<component.json> ...]
  probe <model-id-or-file> [--seconds 20]
Slots: ${Object.keys(WT.names).join(', ')}`;
try{
  const {values,positionals:[cmd,ref,...rest]}=parseArgs({
    allowPositionals:true,options:{output:{type:'string'},cp:{type:'string'},'shaft-si':{type:'string'},
      seconds:{type:'string',default:'20'},help:{type:'boolean'}},
  });
  if(values.help||!cmd)console.log(usage);
  else if(cmd==='list')write(WT.models,values.output);
  else if(cmd==='schema')write(WT.jsonSchema(),values.output);
  else{
    const model=convert(ref,values);
    if(cmd==='convert')write(model,values.output);
    else if(cmd==='component')write(WT.exportPart(model,rest[0]),values.output);
    else if(cmd==='assemble'){
      if(!rest.length)throw Error('assemble 需要至少一个部件');
      write(rest.reduce((result,part)=>WT.replacePart(result,convert(part,{})),model),values.output);
    }else if(cmd==='probe')write(probe(model,Number(values.seconds)),values.output);
    else if(cmd==='describe'){
      const part=model.kind==='component';
      write({id:part?model.id:model.model,name:model.name,kind:model.kind,version:2,provenance:model.provenance,
        ...(part?{slot:model.slot,kernel:model.component.kernel,ports:WT.ports[model.slot]}:
          {type:model.type,numerics:model.numerics,components:Object.fromEntries(Object.entries(model.components)
            .map(([k,c])=>[k,{kernel:c.kernel,ports:WT.ports[k],params:c.params}]))})},values.output);
    }else throw Error('未知命令 '+cmd);
  }
}catch(error){console.error(error.message);process.exitCode=1}
