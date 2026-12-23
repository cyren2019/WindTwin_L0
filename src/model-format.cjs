'use strict';
const WindTwinFormat = (basis => {
  const format='windtwin.plant';
  const componentFormat='windtwin.component';
  const dt=.01, rad=Math.PI/30;
  const types={DF:'高速双馈',DD:'永磁直驱',MS:'永磁半直驱'};
  const slots={aero:'风轮气动',pitch:'变桨执行器',shaft:'传动链',gear:'速比/齿轮箱',gen:'发电机',conv:'变流器',ctrl:'主控策略'};
  const tags={
    aero:['cp-table'],pitch:['three-pitch-lag'],shaft:['two-mass'],gear:['fixed-ratio'],
    gen:['dfig','pmsg'],conv:['torque-lag'],ctrl:['ccwe87df-control','speed-pi'],
  };
  const baseFields={
    aero:{R:['风轮半径','m',1,250], rho:['空气密度','kg/m³',.5,2]},
    pitch:{tauB:['变桨执行时间常数','s',.02,10],rate:['内置指令限速','°/s',.1,50]},
    shaft:{Jtwtg:['风轮惯量系数','s',.00001,200],Jtgen:['发电机惯量系数','s',.00001,200],
      Dsh:['轴系阻尼系数','pu',0,2000],Ksh:['轴系刚度系数','pu/s',.01,100000],Winit:['初始转速','pu',.06,2]},
    gear:{rotorRpm:['风轮转速基准','rpm',.1,200],genRpm:['发电机转速基准','rpm',.1,10000],etaB:['传动效率','',.5,1]},
    gen:{etaG:['发电机效率','',.5,1],genRadPerRpm:['机侧转速换算系数','rad/s/rpm',.1,.11]},
    conv:{tauT:['转矩响应时间','s',.02,10],torqueRate:['内置转矩指令限速','N·m/s',1,1e9],
      torqueMax:['机侧转矩上限','N·m',1,1e9],etaC:['变流器效率','',.5,1],limit:['支路容量（0 代表未给定）','MW',0,30]},
  };
  const controls={
    'ccwe87df-control':{rated:['功率基准','MW',.01,50],lowRpm:['低速给定','rpm',1,10000],
      highRpm:['高速给定','rpm',1,10000],kopt:['最优转矩系数','N·m/(rad/s)²',0,1e7],
      minPitch:['恒功率切换桨距','°',-10,20],kp:['变桨 P 增益','°/rpm',0,10],
      ki:['变桨 I 增益','°/(rpm·s)',0,10],kd:['滤波 D 增益','',0,50]},
    'speed-pi':{rated:['功率基准','MW',.01,50],kp:['变桨 P 增益','°/pu',0,500],
      ki:['变桨 I 增益','°/(pu·s)',0,100],optimalCp:['最佳功率系数','',.01,.75],
      optimalTsr:['最佳叶尖速比','',.1,30]},
  };
  const inputNames=['time_s','wind_ms','beta1_deg','beta2_deg','beta3_deg','torque_nm'];
  const ports={
    aero:{input:['wind_ms','rotor_rpm','beta1_deg','beta2_deg','beta3_deg'],output:['cp','tsr','aero_power_w']},
    pitch:{input:['beta1_cmd_deg','beta2_cmd_deg','beta3_cmd_deg'],output:['beta1_deg','beta2_deg','beta3_deg']},
    shaft:{input:['aero_power_w','torque_nm'],output:['rotor_rpm','gen_rpm','shaft_torque_nm']},
    gear:{input:['rotor_speed_pu','gen_speed_pu'],output:['rotor_rpm','gen_rpm']},
    gen:{input:['gen_rpm','torque_nm'],output:['stator_power_w','branch_input_w','slip']},
    conv:{input:['torque_cmd_nm','branch_input_w'],output:['torque_nm','branch_grid_w']},
    ctrl:{input:['rotor_rpm','gen_rpm','beta1_deg','beta2_deg','beta3_deg'],output:['beta1_cmd_deg','beta2_cmd_deg','beta3_cmd_deg','torque_cmd_nm']},
  };
  const assert=(test,msg)=>{if(!test)throw Error(msg)};
  const record=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
  const inRange=(x,a,b)=>typeof x==='number'&&Number.isFinite(x)&&x>=a&&x<=b;
  const ordered=(arr,lo,hi,a,b)=>Array.isArray(arr)&&arr.length>=lo&&arr.length<=hi&&
    arr.every((x,i)=>inRange(x,a,b)&&(i===0||x>arr[i-1]));
  const label=(x,len)=>typeof x==='string'&&x.trim().length>0&&x.length<=len;
  const idOk=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(x);
  const exact=(obj,required,allowed=required)=>record(obj)&&required.every(k=>Object.hasOwn(obj,k))&&
    Object.keys(obj).every(k=>allowed.includes(k));
  const clone=structuredClone;
  const slotFields=(slot,component)=>slot==='ctrl'?controls[component.kernel]:
    slot==='gen'&&component.kernel==='dfig'?{...baseFields.gen,syncRpm:['发电机同步转速','rpm',1,10000]}:baseFields[slot];
  const fieldsFor=model=>Object.fromEntries(Object.keys(slots).map(k=>[k,slotFields(k,model.components[k])]));
  const flatten=model=>Object.assign({},...Object.values(model.components).map(c=>c.params));
  const versionOf=c=>c?.format===format&&c?.version===2;
  const source=(kind,sources,assumptions=[])=>({kind,sources,assumptions});
  const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
  const controlDefaults=()=>({source:'builtin',modbus:{host:'127.0.0.1',port:1502,unitId:1,staleMs:1000}});
  const dedicatedInput=w=>w.mode==='live'||(w.mode==='csv'&&w.rows?.[0]?.length===6);
  const ipv4=x=>typeof x==='string'&&x.split('.').length===4&&x.split('.').every(part=>
    /^\d{1,3}$/.test(part)&&Number(part)<=255&&(part==='0'||!part.startsWith('0')));
  function normalizeControl(value) {
    const c=value===undefined?controlDefaults():clone(value);
    assert(exact(c,['source','modbus']),'control 需要 source 和 modbus');
    assert(['builtin','modbus'].includes(c.source),'control.source 只支持 builtin 或 modbus');
    assert(exact(c.modbus,['host','port','unitId','staleMs']),'control.modbus 参数字段不完整');
    assert(c.modbus.host==='localhost'||ipv4(c.modbus.host),'Modbus 监听地址需为 IPv4 或 localhost');
    assert(Number.isInteger(c.modbus.port)&&c.modbus.port>=1&&c.modbus.port<=65535,'Modbus 端口需为 1～65535');
    assert(Number.isInteger(c.modbus.unitId)&&c.modbus.unitId>=1&&c.modbus.unitId<=255,'Modbus Unit ID 需为 1～255');
    assert(Number.isInteger(c.modbus.staleMs)&&c.modbus.staleMs>=50&&c.modbus.staleMs<=60000,
      'Modbus 超时需为 50～60000 ms 的整数');
    return c;
  }
  function withControl(m,value) {
    const c=normalizeControl(value);
    assert(!(c.source==='modbus'&&dedicatedInput(m.wind)),
      '外部 Modbus 只能搭配普通风况、原始风序列或两列 CSV');
    return checkModel({...m,control:c});
  }

  function provenance(p,path) {
    assert(exact(p,['kind','sources','assumptions'])&&['source-derived','engineering-template','user-supplied'].includes(p.kind)&&
      ['sources','assumptions'].every(k=>Array.isArray(p[k])&&p[k].length<=24&&p[k].every(x=>label(x,280)))&&p.sources.length>0&&
      (p.kind!=='engineering-template'||p.assumptions.length>0),path+' 需要来源和假设记录');
  }
  function component(slot,c) {
    assert(Object.hasOwn(tags,slot)&&exact(c,['kernel','params'],['kernel','params','data','provenance'])&&
      tags[slot].includes(c.kernel),'部件 '+slot+' 的内核不受支持');
    let fields=slotFields(slot,c);
    assert(exact(c.params,Object.keys(fields)),slot+' 参数字段需与 '+c.kernel+' 一致');
    for(const [k,[,unit,lo,hi]] of Object.entries(fields)){
      assert(inRange(c.params[k],lo,hi),slot+'.'+k+' 需为 '+lo+'～'+hi+' '+unit);
    }
    if(Object.hasOwn(c,'provenance'))provenance(c.provenance,slot+'.provenance');
    const d=c.data;
    if(slot==='aero'){
      assert(exact(d,['tsr','bladeDeg','cp'])&&ordered(d.tsr,2,256,0,100)&&ordered(d.bladeDeg,2,121,-40,130)&&
        Array.isArray(d.cp)&&d.cp.length===d.tsr.length&&d.cp.every(r=>Array.isArray(r)&&r.length===d.bladeDeg.length&&
          r.every(v=>inRange(v,-100,.8))),'aero.data 需要递增的 TSR 与桨距轴以及对应的二维 Cp 矩阵');
    }else if(c.kernel==='ccwe87df-control'){
      assert(exact(d,['pitchGain'])&&Array.isArray(d.pitchGain)&&d.pitchGain.every(r=>Array.isArray(r)&&r.length===2&&inRange(r[1],0,2))&&
        ordered(d.pitchGain.map(r=>r[0]),2,256,-40,130)&&c.params.lowRpm<c.params.highRpm,'CCWE87DF 控制需桨距增益表和递增转速给定');
    }else assert(d===undefined,slot+' 的内核无需 data');
    return c;
  }
  function inputFrame(f) {
    assert(record(f)&&Number.isSafeInteger(f.seq)&&f.seq>=0&&inRange(f.wind_ms,2,45)&&
      Array.isArray(f.pitch_deg)&&f.pitch_deg.length===3&&f.pitch_deg.every(x=>inRange(x,-5,90))&&inRange(f.torque_nm,0,1e9),
      '输入需要非负整数 seq、2～45 m/s 的风速、三个桨距角和非负转矩 N·m');
    return {seq:f.seq,wind_ms:f.wind_ms,pitch_deg:[...f.pitch_deg],torque_nm:f.torque_nm};
  }
  const baseModes={step:'阶跃风',gust:'单次阵风',ramp:'斜坡风',steady:'恒定风',noise:'随机风',csv:'CSV 回放',live:'在线实时输入'};
  const modesFor=c=>c.originalWind?{original:'原模型风序列',...baseModes}:baseModes;
  const windRange=()=>[2,45];
  function rowsOf(rows,commanded) {
    assert(Array.isArray(rows)&&rows.length>=2&&rows.length<=10000,'回放需要 2～10000 行');
    const cols=rows[0]?.length;
    assert(cols===2||commanded&&cols===6,'回放需要 2 列风速或 6 列外部指令');
    rows.forEach((r,i)=>{
      assert(Array.isArray(r)&&r.length===cols&&inRange(r[0],0,86400)&&inRange(r[1],2,45)&&
        (i===0?r[0]===0:r[0]>rows[i-1][0]),'回放时间需从 0 开始递增，风速 2～45 m/s');
      if(cols===6)inputFrame({seq:i,wind_ms:r[1],pitch_deg:r.slice(2,5),torque_nm:r[5]});
    });
  }
  function checkModel(m) {
    const needed=['format','version','kind','model','name','type','numerics','components','provenance','wind'];
    assert(exact(m,needed,[...needed,'originalWind','geometry','control'])&&m.format===format&&m.version===2&&m.kind==='turbine'&&
      idOk(m.model)&&label(m.name,70)&&Object.hasOwn(types,m.type),'需要 windtwin.plant v2 整机模型');
    assert(exact(m.numerics,['solver','step_s','initialization'])&&m.numerics.solver==='ode3'&&m.numerics.step_s===dt&&
      ['fixed-pu','equilibrium'].includes(m.numerics.initialization),'当前整机支持 ode3、10 ms 及两种已定义的初始状态');
    assert(exact(m.components,Object.keys(slots)),'整机需包含气动、变桨、传动链、速比、发电机、变流、主控七个槽位');
    for(const [k,c] of Object.entries(m.components))component(k,c);
    provenance(m.provenance,'整机');
    const p=flatten(m),isDf=m.type==='DF';
    assert(m.components.gen.kernel===(isDf?'dfig':'pmsg'),'发电机类型与整机拓扑不符');
    assert(m.type==='DD'?(Math.abs(p.genRpm-p.rotorRpm)<1e-8&&p.etaB===1):p.genRpm>p.rotorRpm,'直驱速比应为 1，齿轮机型需有增速比');
    assert(m.components.ctrl.kernel!=='ccwe87df-control'||isDf,'CCWE87DF 主控内核需要双馈拓扑');
    // Keep the 10 ms explicit integrator within a conservative bound on the elastic mode.
    const j=1/p.Jtwtg+1/p.Jtgen;
    assert(dt*Math.sqrt(p.Ksh*j)<=.8&&dt*p.Dsh*j<=.8,'轴系参数过快，当前 10 ms 模型步长不适用');
    if(m.geometry!==undefined)assert(exact(m.geometry,['hubHeightM'])&&inRange(m.geometry.hubHeightM,p.R+1.01,350),'轮毂高度需高于扫掠半径');
    if(m.originalWind!==undefined)rowsOf(m.originalWind,false);
    const w=m.wind,neededWind=['mode','lo','hi','seed'];
    assert(exact(w,neededWind,[...neededWind,'rows'])&&Object.hasOwn(modesFor(m),w.mode)&&inRange(w.lo,2,45)&&inRange(w.hi,2,45)&&
      Number.isInteger(w.seed)&&w.seed>=0&&w.seed<4294967296,'模型风况配置无效');
    if(w.mode==='csv')rowsOf(w.rows,true);
    else assert(w.rows===undefined,'回放记录 rows 只用于 CSV 模式');
    if(m.control!==undefined){
      const c=normalizeControl(m.control);
      assert(!(c.source==='modbus'&&dedicatedInput(w)),'外部 Modbus 只能搭配普通风况、原始风序列或两列 CSV');
    }
    return m;
  }
  function checkPart(x) {
    const needed=['format','version','kind','id','name','slot','component','provenance'];
    assert(exact(x,needed,[...needed,'base'])&&
      x.format===componentFormat&&x.version===2&&x.kind==='component'&&idOk(x.id)&&label(x.name,100),'需要 windtwin.component v2 部件模型');
    component(x.slot,x.component);provenance(x.provenance,'部件');
    if(x.slot==='shaft'){
      const b=x.base;
      assert(exact(b,['powerMW','rotorRpm','genRpm'])&&inRange(b.powerMW,.01,50)&&
        inRange(b.rotorRpm,.1,200)&&inRange(b.genRpm,.1,10000),'轴系部件必须声明功率与两侧转速基准');
    }else assert(x.base===undefined,'单独的轴系部件需声明 base');
    return x;
  }
  function shaftBase(m){
    return {powerMW:m.components.ctrl.params.rated,rotorRpm:m.components.gear.params.rotorRpm,
      genRpm:m.components.gear.params.genRpm};
  }
  function shaftOnBase(params,from,to){
    const power=from.powerMW/to.powerMW,lr=power*(to.rotorRpm/from.rotorRpm)**2,
      gr=power*(to.genRpm/from.genRpm)**2;
    return {...params,Jtwtg:params.Jtwtg*lr,Jtgen:params.Jtgen*gr,Dsh:params.Dsh*lr,Ksh:params.Ksh*lr};
  }
  function exportPart(m,slot) {
    checkModel(m);
    assert(Object.hasOwn(slots,slot),'未知部件槽位');
    const c=clone(m.components[slot]);
    return checkPart({format:componentFormat,version:2,kind:'component',id:(m.model.slice(0,39)+'-'+slot),
      name:m.name+' · '+slots[slot],slot,component:c,provenance:clone(c.provenance??m.provenance),
      ...(slot==='shaft'?{base:shaftBase(m)}:{})});
  }
  function replacePart(m,p) {
    checkPart(p);checkModel(m);
    const c=clone(m);
    c.components[p.slot]={...clone(p.component),provenance:clone(p.provenance)};
    if(p.slot==='shaft')c.components.shaft.params=shaftOnBase(c.components.shaft.params,p.base,shaftBase(c));
    if(p.slot==='gear'||p.slot==='ctrl'){
      c.components.shaft.params=shaftOnBase(c.components.shaft.params,shaftBase(m),shaftBase(c));
    }
    return checkModel(c);
  }
  function editParams(m,slot,values) {
    const part=exportPart(m,slot);
    part.component.params=clone(values);
    const original=m.components[slot].params;
    if(Object.keys(values).some(k=>values[k]!==original[k])){
      part.provenance=source('user-supplied',[...part.provenance.sources.slice(0,23),'WindTwin 参数编辑'],
        [...part.provenance.assumptions.slice(0,23),'当前参数包含用户调整，验证结果适用于相应参数版本。']);
    }
    return replacePart(m,part);
  }

  const unitBlock=(kernel,params,data)=>({kernel,params,...(data?{data}:{})});
  function fromCC(old) {
    const base={...basis.params,syncRpm:1500};
    const overrides=old.p??{};
    assert(Object.keys(overrides).every(k=>Object.hasOwn(base,k)),'CCWE87DF v1 包含无法迁移的参数');
    const changed=Object.keys(overrides).some(k=>overrides[k]!==base[k]);
    const p={...base,...overrides};
    return checkModel({format,version:2,kind:'turbine',model:'CCWE87DF',name:'CCWE87DF',type:'DF',
      numerics:{solver:'ode3',step_s:dt,initialization:'fixed-pu'},
      components:{
        aero:unitBlock('cp-table',{R:p.R,rho:p.rho},clone({tsr:basis.lambda,bladeDeg:basis.beta,cp:basis.cp})),
        pitch:unitBlock('three-pitch-lag',{tauB:p.tauB,rate:p.rate}),
        shaft:unitBlock('two-mass',{Jtwtg:p.Jtwtg,Jtgen:p.Jtgen,Dsh:p.Dsh,Ksh:p.Ksh,Winit:p.Winit}),
        gear:unitBlock('fixed-ratio',{rotorRpm:p.rotorRpm,genRpm:p.genRpm,etaB:1}),
        gen:unitBlock('dfig',{etaG:1,syncRpm:p.syncRpm,genRadPerRpm:188.496/1800}),
        conv:unitBlock('torque-lag',{tauT:p.tauT,torqueRate:p.torqueRate,torqueMax:p.torqueMax,etaC:1,limit:0}),
        ctrl:unitBlock('ccwe87df-control',{rated:p.rated,lowRpm:p.lowRpm,highRpm:p.highRpm,kopt:p.kopt,
          minPitch:p.minPitch,kp:p.kp,ki:p.ki,kd:p.kd},clone({pitchGain:basis.pitchGain})),
      },originalWind:clone(basis.wind),wind:old.wind??{mode:'original',lo:8,hi:16,seed:42},geometry:{hubHeightM:70},control:controlDefaults(),
      provenance:source(changed?'user-supplied':'source-derived',Object.entries(basis.source).map(([k,v])=>k+' SHA-256 '+v),
        ['同步转速 1500 rpm 需铭牌确认，双馈支路功率采用理想估算。','默认轮毂高度 70 m 参考公开的曹洼同型号机组。',
         ...(changed?['旧版配置修改过的参数已保留，源文件哈希只标识重建数据的来源。']:[])])});
  }
  const generic={
    DF:{N:97,etaB:.975,Jg:530,etaG:.965,etaC:.975,limit:1.6,tauT:.08},
    MS:{N:36,etaB:.985,Jg:3600,etaG:.97,etaC:.98,limit:5.4,tauT:.06},
    DD:{N:1,etaB:1,Jg:4400000,etaG:.97,etaC:.98,limit:5.4,tauT:.06},
  };
  const legacyBase={R:63,cp:.482,tsr:7.55,tauB:.25,rate:8,Jr:39000000,rated:5,kp:55,ki:14};
  function exampleTable(peak,optimal) {
    const tsr=Array.from({length:97},(_,i)=>i*.25),bladeDeg=Array.from({length:96},(_,i)=>i-5);
    return {tsr,bladeDeg,cp:tsr.map(l=>bladeDeg.map(b=>{
      const r=l/optimal;
      return clamp(peak*r**3*Math.exp(3*(1-r)-.063*b),0,.8);
    }))};
  }
  function fromLegacy(old) {
    assert(record(old)&&old.version===1&&record(old.p)&&Object.hasOwn(types,old.type)&&
      (old.model===undefined||old.model==='CCWE87DF'&&old.type==='DF'),'需要受支持的 v1 或 v2 WindTwin 整机模型');
    if(old.model==='CCWE87DF')return fromCC(old);
    const base={...legacyBase,...generic[old.type]};
    assert(Object.keys(old.p).every(k=>Object.hasOwn(base,k)),'旧机型包含无法迁移的参数');
    const p={...base,...old.p};
    assert(inRange(p.Jr,1000,1e11)&&inRange(p.Jg,1,1e11)&&inRange(p.rated,.01,50)&&inRange(p.N,1,500)&&
      inRange(p.cp,.01,.75)&&inRange(p.tsr,.1,30),'旧机型的惯量、传动比、额定功率或 Cp 参数无效');
    const rotorRpm=12.1,genRpm=rotorRpm*p.N,power=p.rated*1e6;
    const Jtwtg=p.Jr*(rotorRpm*rad)**2/power,Jtgen=p.Jg*(genRpm*rad)**2/power;
    const j=1/Jtwtg+1/Jtgen,frequency=2*Math.PI*1.6;
    return checkModel({format,version:2,kind:'turbine',model:old.type,name:types[old.type],type:old.type,
      numerics:{solver:'ode3',step_s:dt,initialization:'equilibrium'},
      components:{
        aero:unitBlock('cp-table',{R:p.R,rho:1.225},exampleTable(p.cp,p.tsr)),
        pitch:unitBlock('three-pitch-lag',{tauB:p.tauB,rate:p.rate}),
        shaft:unitBlock('two-mass',{Jtwtg,Jtgen,Dsh:2*.2*frequency/j,Ksh:frequency**2/j,Winit:.7}),
        gear:unitBlock('fixed-ratio',{rotorRpm,genRpm,etaB:p.etaB}),
        gen:unitBlock(old.type==='DF'?'dfig':'pmsg',{etaG:p.etaG,genRadPerRpm:rad,...(old.type==='DF'?{syncRpm:1000}:{})}),
        conv:unitBlock('torque-lag',{tauT:p.tauT,torqueRate:1e9,torqueMax:1.5*power/(genRpm*rad),etaC:p.etaC,limit:p.limit}),
        ctrl:unitBlock('speed-pi',{rated:p.rated,kp:p.kp,ki:p.ki,optimalCp:p.cp,optimalTsr:p.tsr}),
      },wind:old.wind??{mode:'step',lo:8,hi:14,seed:42},control:controlDefaults(),
      provenance:source('engineering-template',['WindTwin v1 '+old.type+' 教学模板'],
        ['Cp 表由原解析近似采样。轴系用 1.6 Hz 扭振频率、0.2 阻尼比构造，二者不是厂商数据。',
         '功率、传动损耗和额定工况用于教学与机理验证，未按真实机组标定。'])});
  }
  function defaults(id) {
    if(id==='CCWE87DF')return fromCC({});
    assert(Object.hasOwn(types,id),'未知机型 '+id);
    return fromLegacy({version:1,type:id,p:{}});
  }
  function normalize(m){return versionOf(m)?checkModel({...m,control:normalizeControl(m.control)}):fromLegacy(m)}
  function parseCsv(text) {
    const lines=text.replace(/^\uFEFF/,'').trim().split(/\r?\n/);
    if(/^(time_s|time|t|时间)\s*,/i.test(lines[0])){
      const names=lines.shift().split(',').map(s=>s.trim().toLowerCase());
      assert(names.length===2||names.slice(1).join(',')===inputNames.slice(1).join(','),'六列回放表头需为 '+inputNames.join(','));
    }
    return lines.map(line=>line.split(',').map(v=>v.trim()?Number(v):NaN));
  }
  function jsonSchema() {
    const obj=(properties,optional=[])=>({type:'object',additionalProperties:false,properties,
      required:Object.keys(properties).filter(x=>!optional.includes(x))});
    const n=(minimum,maximum)=>({type:'number',minimum,maximum});
    const arr=(items,minItems,maxItems)=>({type:'array',items,minItems,maxItems});
    const str=maxLength=>({type:'string',minLength:1,maxLength});
    const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$'};
    const p=obj({kind:{enum:['source-derived','engineering-template','user-supplied']},sources:arr(str(280),1,24),
      assumptions:arr(str(280),0,24)});
    const blockFor=(slot,kernel)=>{
      const entries=Object.entries(slotFields(slot,{kernel})).map(([k,[name,unit,low,high]])=>[k,{...n(low,high),description:name+' ['+unit+']'}]);
      const o={kernel:{const:kernel},params:obj(Object.fromEntries(entries)),provenance:p};
      if(slot==='aero')o.data=obj({tsr:arr(n(0,100),2,256),bladeDeg:arr(n(-40,130),2,121),cp:arr(arr(n(-100,.8),2,121),2,256)});
      if(kernel==='ccwe87df-control')o.data=obj({pitchGain:arr({
        type:'array',prefixItems:[n(-40,130),n(0,2)],items:false,minItems:2,maxItems:2},2,256)});
      return obj(o,['provenance']);
    };
    const blocks=Object.fromEntries(Object.entries(tags).map(([slot,ks])=>[slot,{oneOf:ks.map(k=>blockFor(slot,k))}]));
    const windRows=arr(arr({type:'number'},2,6),2,10000);
    const modbus=obj({
      host:{type:'string',pattern:'^(localhost|(?:25[0-5]|2[0-4]\\d|1\\d{2}|[1-9]?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1\\d{2}|[1-9]?\\d)){3})$'},
      port:{type:'integer',minimum:1,maximum:65535},
      unitId:{type:'integer',minimum:1,maximum:255},
      staleMs:{type:'integer',minimum:50,maximum:60000},
    });
    const plant=obj({
      format:{const:format},version:{const:2},kind:{const:'turbine'},model:id,name:str(70),type:{enum:Object.keys(types)},
      numerics:obj({solver:{const:'ode3'},step_s:{const:.01},initialization:{enum:['fixed-pu','equilibrium']}}),
      components:obj(blocks),provenance:p,originalWind:windRows,geometry:obj({hubHeightM:n(1,350)}),
      control:obj({source:{enum:['builtin','modbus']},modbus}),
      wind:obj({mode:{enum:['original',...Object.keys(baseModes)]},lo:n(2,45),hi:n(2,45),
        seed:{type:'integer',minimum:0,maximum:4294967295},rows:windRows},['rows']),
    },['originalWind','geometry','control']);
    const parts=Object.keys(slots).map(slot=>obj({format:{const:componentFormat},version:{const:2},kind:{const:'component'},
      id,name:str(100),slot:{const:slot},component:blocks[slot],provenance:p,
      ...(slot==='shaft'?{base:obj({powerMW:n(.01,50),rotorRpm:n(.1,200),genRpm:n(.1,10000)})}:{})}));
    return {$schema:'https://json-schema.org/draft/2020-12/schema',title:'WindTwin model exchange v2',
      description:'Use the WindTwin validator for cross-field, matrix shape, topology and integration checks.',oneOf:[plant,...parts]};
  }
  return {format,componentFormat,dt,types,slots,ports,modelKey:m=>m.model??m.type,modesFor,windRange,baseModes,
    assert,versionOf,fieldsFor,flatten,component,checkPart,exportPart,replacePart,editParams,checkModel,normalize,defaults,
    controlDefaults,normalizeControl,withControl,inputFrame,parseCsv,jsonSchema};
})(typeof module!=='undefined'?require('./ccwe87df-data.cjs'):CCWE87DF_DATA);
if(typeof module!=='undefined')module.exports=WindTwinFormat;
