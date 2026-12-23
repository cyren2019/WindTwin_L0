'use strict';
const WindTwinFormat = (basis => {
  const format='windtwin.plant';
  const componentFormat='windtwin.component';
  const dt=.01, rad=Math.PI/30;
  const fixedSolvers=['ode1','ode2','ode3','ode4'];
  const stepOptions=[.05,.02,.01,.005,.002,.001];
  const solverInfo={
    ode1:{label:'ode1 · 欧拉',name:'欧拉法',order:1,stability:.25,adaptive:false},
    ode2:{label:'ode2 · Heun',name:'Heun 法',order:2,stability:.6,adaptive:false},
    ode3:{label:'ode3 · Bogacki–Shampine',name:'Bogacki–Shampine 法',order:3,stability:.8,adaptive:false},
    ode4:{label:'ode4 · RK4',name:'经典四阶龙格—库塔',order:4,stability:1,adaptive:false},
    ode45:{label:'ode45 · 自适应',name:'Dormand–Prince 5(4)',order:5,stability:null,adaptive:true},
  };
  const solvers=Object.keys(solverInfo);
  const types={DF:'高速双馈',DD:'永磁直驱',MS:'永磁半直驱'};
  const slots={aero:'风轮气动',pitch:'变桨执行器',shaft:'传动链',gear:'速比/齿轮箱',gen:'发电机',conv:'变流器',ctrl:'主控策略'};
  const tags={
    aero:['cp-table'],pitch:['three-pitch-lag'],shaft:['one-mass','two-mass','three-mass'],
    gear:['fixed-ratio','inertia','planetary'],gen:['dfig','pmsg','dfig-dq','pmsg-dq'],
    conv:['torque-lag','dc-link'],ctrl:['ccwe87df-control','speed-pi'],
  };
  const baseFields={
    aero:{R:['风轮半径','m',1,250], rho:['空气密度','kg/m³',.5,2]},
    pitch:{tauB:['变桨执行时间常数','s',.02,10],rate:['内置指令限速','°/s',.1,50]},
  };
  const shaftFields={
    'one-mass':{Jtot:['等值惯量系数','s',.00001,400],Dtot:['等值阻尼系数','pu',0,2000],Winit:['初始转速','pu',.06,2]},
    'two-mass':{Jtwtg:['风轮惯量系数','s',.00001,200],Jtgen:['发电机惯量系数','s',.00001,200],
      Dsh:['轴系阻尼系数','pu',0,2000],Ksh:['轴系刚度系数','pu/s',.01,100000],Winit:['初始转速','pu',.06,2]},
    'three-mass':{Jtwtg:['风轮惯量系数','s',.00001,200],Jtmid:['中间轴/齿轮箱惯量系数','s',.00001,200],
      Jtgen:['发电机惯量系数','s',.00001,200],Ksh:['低速轴刚度系数','pu/s',.01,100000],
      Dsh:['低速轴阻尼系数','pu',0,2000],Ksh2:['高速轴刚度系数','pu/s',.01,100000],
      Dsh2:['高速轴阻尼系数','pu',0,2000],Winit:['初始转速','pu',.06,2]},
  };
  const gearFields={
    'fixed-ratio':{rotorRpm:['风轮转速基准','rpm',.1,200],genRpm:['发电机转速基准','rpm',.1,10000],etaB:['传动效率','',.5,1]},
    inertia:{rotorRpm:['风轮转速基准','rpm',.1,200],genRpm:['发电机转速基准','rpm',.1,10000],etaB:['传动效率','',.5,1],
      Jtgear:['齿轮箱折算惯量系数','s',0,200]},
    planetary:{rotorRpm:['风轮转速基准','rpm',.1,200],genRpm:['发电机转速基准','rpm',.1,10000],etaB:['传动效率','',.5,1],
      stageRatio:['行星级变比','',1,100],Kmesh:['行星级啮合刚度系数','pu/s',.01,100000],Dmesh:['行星级啮合阻尼系数','pu',0,2000]},
  };
  const genFields={
    dfig:{etaG:['发电机效率','',.5,1],genRadPerRpm:['机侧转速换算系数','rad/s/rpm',.1,.11],syncRpm:['发电机同步转速','rpm',1,10000]},
    pmsg:{etaG:['发电机效率','',.5,1],genRadPerRpm:['机侧转速换算系数','rad/s/rpm',.1,.11]},
    'dfig-dq':{genRadPerRpm:['机侧转速换算系数','rad/s/rpm',.1,.11],syncRpm:['发电机同步转速','rpm',1,10000],
      poles:['极对数','',1,100],vRated:['额定线电压','V',100,20000],Rs:['定子电阻','Ω',0,10],Rr:['转子电阻','Ω',0,10],
      Ls:['定子电感','H',.00001,10],Lr:['转子电感','H',.00001,10],Lm:['激磁电感','H',.00001,10]},
    'pmsg-dq':{genRadPerRpm:['机侧转速换算系数','rad/s/rpm',.1,.11],poles:['极对数','',1,100],
      vRated:['额定线电压','V',100,20000],Rs:['定子电阻','Ω',0,10],Ld:['d 轴电感','H',.00001,10],
      Lq:['q 轴电感','H',.00001,10],psi:['永磁磁链','Wb',.01,1000]},
  };
  const convFields={
    'torque-lag':{tauT:['转矩响应时间','s',.02,10],torqueRate:['内置转矩指令限速','N·m/s',1,1e9],
      torqueMax:['机侧转矩上限','N·m',1,1e9],etaC:['变流器效率','',.5,1],limit:['支路容量（0 代表未给定）','MW',0,30]},
    'dc-link':{tauT:['转矩响应时间','s',.02,10],torqueRate:['内置转矩指令限速','N·m/s',1,1e9],
      torqueMax:['机侧转矩上限','N·m',1,1e9],etaC:['变流器效率','',.5,1],limit:['支路容量（0 代表未给定）','MW',0,30],
      Cdc:['直流母线电容','F',.0001,10],Vdc0:['初始母线电压','V',100,20000],VdcMax:['母线过压阈值','V',110,22000],
      Vchopper:['chopper 投入电压','V',110,22000],Rchopper:['chopper 制动电阻','Ω',.1,1e6],
      Imax:['网侧电流上限','A',1,200000],modIndex:['最大调制比','',.1,1.2]},
  };
  const kernelInfo={
    shaft:{'one-mass':['单质量刚体','L0'],'two-mass':['两质量轴系','L1'],'three-mass':['三质量轴系','L2']},
    gear:{'fixed-ratio':['定比齿轮箱','L0'],inertia:['惯量齿轮箱','L1/L2'],planetary:['行星级齿轮箱','L2']},
    gen:{dfig:['双馈功率流','L1'],pmsg:['永磁功率流','L1'],'dfig-dq':['双馈 DQ','L2'],'pmsg-dq':['永磁 DQ','L2']},
    conv:{'torque-lag':['转矩滞后','L0/L1'],'dc-link':['直流母线','L2']},
    aero:{'cp-table':['Cp 查表','L0/L1']},pitch:{'three-pitch-lag':['三叶片一阶','L1']},
    ctrl:{'ccwe87df-control':['CCWE87DF 主控','L1'],'speed-pi':['转速 PI','L1']},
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
    slot==='shaft'?shaftFields[component.kernel]:slot==='gear'?gearFields[component.kernel]:
    slot==='gen'?genFields[component.kernel]:slot==='conv'?convFields[component.kernel]:baseFields[slot];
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
    if(slot==='gen'&&String(c.kernel).endsWith('-dq'))assert(Number.isInteger(c.params.poles),'极对数需为整数');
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
  function checkNumerics(n) {
    assert(record(n),'numerics 需要求解器、步长和初始状态');
    assert(Object.hasOwn(solverInfo,n.solver),'求解器只支持 '+solvers.join('、'));
    const adaptive=solverInfo[n.solver].adaptive;
    assert(exact(n,['solver','step_s','initialization'],adaptive?['solver','step_s','initialization','rel_tol','abs_tol']:
      ['solver','step_s','initialization']),adaptive?
      'ode45 需要 solver、step_s="variable"、initialization 及可选 rel_tol/abs_tol':'固定步长求解器需要 solver、step_s、initialization');
    assert(['fixed-pu','equilibrium'].includes(n.initialization),'初始状态只支持 fixed-pu 或 equilibrium');
    if(adaptive){
      assert(n.step_s==='variable','ode45 必须搭配可变步长 step_s="variable"');
      if(n.rel_tol!==undefined)assert(inRange(n.rel_tol,1e-9,.1),'相对容差 rel_tol 需为 1e-9～0.1');
      if(n.abs_tol!==undefined)assert(inRange(n.abs_tol,1e-12,.1),'绝对容差 abs_tol 需为 1e-12～0.1');
      return {solver:'ode45',step_s:'variable',initialization:n.initialization,
        rel_tol:n.rel_tol??1e-4,abs_tol:n.abs_tol??1e-6};
    }
    assert(stepOptions.includes(n.step_s),'固定步长只支持 '+stepOptions.map(x=>x*1000+' ms').join('、'));
    return n;
  }
  function frameOf(m){return solverInfo[m.numerics.solver].adaptive?dt:m.numerics.step_s}
  function checkModel(m) {
    const needed=['format','version','kind','model','name','type','numerics','components','provenance','wind'];
    assert(exact(m,needed,[...needed,'originalWind','geometry','control'])&&m.format===format&&m.version===2&&m.kind==='turbine'&&
      idOk(m.model)&&label(m.name,70)&&Object.hasOwn(types,m.type),'需要 windtwin.plant v2 整机模型');
    const numerics=checkNumerics(m.numerics);
    assert(exact(m.components,Object.keys(slots)),'整机需包含气动、变桨、传动链、速比、发电机、变流、主控七个槽位');
    for(const [k,c] of Object.entries(m.components))component(k,c);
    provenance(m.provenance,'整机');
    const p=flatten(m),isDf=m.type==='DF';
    const genK=m.components.gen.kernel,convK=m.components.conv.kernel,shaftK=m.components.shaft.kernel,
      gearK=m.components.gear.kernel;
    assert((isDf?['dfig','dfig-dq']:['pmsg','pmsg-dq']).includes(genK),'发电机类型与整机拓扑不符');
    assert(!genK.endsWith('-dq')||convK==='dc-link','DQ 发电机内核需要直流母线（dc-link）变流器内核');
    assert(m.type!=='DD'||gearK==='fixed-ratio','直驱机型没有齿轮箱，只能使用 fixed-ratio');
    assert(gearK!=='planetary'||shaftK==='three-mass','行星级齿轮箱需要三质量轴系内核');
    assert(m.type==='DD'?(Math.abs(p.genRpm-p.rotorRpm)<1e-8&&p.etaB===1):p.genRpm>p.rotorRpm,'直驱速比应为 1，齿轮机型需有增速比');
    assert(m.components.ctrl.kernel!=='ccwe87df-control'||isDf,'CCWE87DF 主控内核需要双馈拓扑');
    // Fixed-step solvers use solver-specific conservative bounds on the elastic mode.
    const stability=solverInfo[numerics.solver].stability;
    if(stability!==null){
      const h=numerics.step_s,tip=`轴系参数过快：${numerics.solver} 在 ${+(h*1000).toPrecision(6)} ms 步长下超过稳定边界，请减小步长、改用 ode4/ode45 或调整惯量/刚度参数`;
      if(shaftK==='two-mass'){
        const j=1/p.Jtwtg+1/p.Jtgen;
        assert(h*Math.sqrt(p.Ksh*j)<=stability&&h*p.Dsh*j<=stability,tip);
      }else if(shaftK==='three-mass'){
        const k2=gearK==='planetary'?p.stageRatio*p.Kmesh:p.Ksh2;
        const d2=gearK==='planetary'?p.stageRatio*p.Dmesh:p.Dsh2;
        const j1=1/p.Jtwtg+1/p.Jtmid,j2=1/p.Jtmid+1/p.Jtgen;
        assert(h*Math.sqrt(p.Ksh*j1)<=stability&&h*p.Dsh*j1<=stability&&
          h*Math.sqrt(k2*j2)<=stability&&h*d2*j2<=stability,tip);
      }
      // DFIG current dynamics are much faster than the shaft mode; keep them explicit-stable too.
      if(genK==='dfig-dq'){
        const weBase=p.genRpm*p.genRadPerRpm*p.poles;
        assert(h*weBase<=stability,`电气参数过快：dfig-dq 在 ${numerics.solver} ${+(h*1000).toPrecision(6)} ms 步长下超过稳定边界，请减小步长或改用 ode45`);
      }
    }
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
    return numerics===m.numerics?m:{...m,numerics};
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
    const out={...params};
    for(const k of ['Jtwtg','Jtmid','Jtot','Dsh','Ksh','Dtot'])if(Object.hasOwn(out,k))out[k]*=lr;
    for(const k of ['Jtgen','Ksh2','Dsh2'])if(Object.hasOwn(out,k))out[k]*=gr;
    return out;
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

  const presets={
    L0:{shaft:'one-mass',gear:'fixed-ratio',gen:type=>type==='DF'?'dfig':'pmsg',conv:'torque-lag'},
    L1:{shaft:'two-mass',gear:'fixed-ratio',gen:type=>type==='DF'?'dfig':'pmsg',conv:'torque-lag'},
    L2:{shaft:'three-mass',gear:type=>type==='DD'?'fixed-ratio':type==='MS'?'planetary':'inertia',
      gen:type=>type==='DF'?'dfig-dq':'pmsg-dq',conv:'dc-link'},
  };
  const levelLabels={L0:'L0 代数/查表',L1:'L1 低阶集中参数',L2:'L2 多域动态耦合'};
  function convKernelParams(m,slot,kernel){
    const c=m.components[slot],k=c.kernel,p=c.params,type=m.type;
    if(slot==='shaft'){
      const Winit=p.Winit??.7;
      let Jtwtg,Jtgen,Jtmid=p.Jtmid,Ksh=p.Ksh,Dsh=p.Dsh,Ksh2=p.Ksh2,Dsh2=p.Dsh2;
      if(k==='one-mass'){Jtwtg=.88*p.Jtot;Jtgen=.12*p.Jtot;}
      else {Jtwtg=p.Jtwtg;Jtgen=p.Jtgen;}
      if(Jtmid===undefined)Jtmid=Jtgen*.6;
      if(Ksh===undefined){const j=1/Jtwtg+1/Jtgen,f=2*Math.PI*1.6;Ksh=f*f/j;Dsh=2*.2*f/j;}
      if(Dsh===undefined)Dsh=2;
      if(Ksh2===undefined){Ksh2=Ksh*4;Dsh2=Dsh;}
      if(Dsh2===undefined)Dsh2=Dsh;
      if(kernel==='one-mass')return {Jtot:Jtwtg+Jtgen,Dtot:p.Dtot??.02,Winit};
      if(kernel==='two-mass')return {Jtwtg,Jtgen,Dsh,Ksh,Winit};
      return {Jtwtg,Jtmid,Jtgen,Ksh,Dsh,Ksh2,Dsh2,Winit};
    }
    if(slot==='gear'){
      const base={rotorRpm:p.rotorRpm,genRpm:p.genRpm,etaB:p.etaB};
      if(kernel==='fixed-ratio')return base;
      if(kernel==='inertia')return {...base,Jtgear:p.Jtgear??.15};
      const sp=m.components.shaft.params,total=base.genRpm/base.rotorRpm;
      const stageRatio=p.stageRatio??(total>=16?Math.round(Math.sqrt(total)):Math.max(2,Math.round(total/6)));
      return {...base,stageRatio,Kmesh:p.Kmesh??(sp.Ksh?sp.Ksh*2:300),Dmesh:p.Dmesh??(sp.Dsh??2)};
    }
    if(slot==='gen'){
      const genRadPerRpm=p.genRadPerRpm??rad;
      if(kernel==='dfig')return {etaG:p.etaG??.965,genRadPerRpm,syncRpm:p.syncRpm??1000};
      if(kernel==='pmsg')return {etaG:p.etaG??.97,genRadPerRpm};
      if(kernel==='dfig-dq')return {genRadPerRpm,syncRpm:p.syncRpm??1500,poles:p.poles??3,
        vRated:p.vRated??690,Rs:p.Rs??.005,Rr:p.Rr??.004,Ls:p.Ls??.0315,Lr:p.Lr??.0315,Lm:p.Lm??.03};
      const dd=type==='DD';
      return {genRadPerRpm,poles:p.poles??(dd?48:8),vRated:p.vRated??1140,
        Rs:p.Rs??(dd?.02:.015),Ld:p.Ld??(dd?.0018:.00035),Lq:p.Lq??(dd?.0018:.00035),psi:p.psi??(dd?12:2)};
    }
    if(slot==='conv'){
      const base={tauT:p.tauT,torqueRate:p.torqueRate,torqueMax:p.torqueMax,etaC:p.etaC,limit:p.limit};
      if(kernel==='torque-lag')return base;
      const rated=m.components.ctrl.params.rated,vRated=m.components.gen.params.vRated??690;
      const Ibase=rated*1e6/(1.5*vRated*Math.sqrt(2/3));
      return {...base,Cdc:p.Cdc??+(.002*rated).toPrecision(3),Vdc0:p.Vdc0??1800,VdcMax:p.VdcMax??2340,
        Vchopper:p.Vchopper??1980,Rchopper:p.Rchopper??10,Imax:p.Imax??Math.round(1.5*Ibase),modIndex:p.modIndex??1};
    }
    throw Error('未知槽位');
  }
  function setKernel(m,slot,kernel){
    checkModel(m);
    assert(['shaft','gear','gen','conv'].includes(slot),'该槽位不支持内核切换');
    assert(Object.hasOwn(tags,slot)&&tags[slot].includes(kernel),'不支持的模型内核');
    if(m.components[slot].kernel===kernel)return checkModel(clone(m));
    const isDf=m.type==='DF';
    if(slot==='gear'&&m.type==='DD'&&kernel!=='fixed-ratio')throw Error('直驱机型没有齿轮箱，只能使用 fixed-ratio');
    if(slot==='gen'&&(isDf!==String(kernel).startsWith('dfig')))throw Error('发电机内核与整机拓扑不符');
    if(slot==='gear'&&kernel==='planetary'&&m.components.shaft.kernel!=='three-mass')
      throw Error('行星级齿轮箱需要三质量轴系内核');
    if(slot==='conv'&&m.components.gen.kernel.endsWith('-dq')&&kernel!=='dc-link')
      throw Error('DQ 发电机内核需要直流母线（dc-link）变流器内核');
    const c=clone(m);
    c.components[slot]={...c.components[slot],kernel,params:convKernelParams(c,slot,kernel)};
    return checkModel(c);
  }
  function applyLevel(m,level){
    checkModel(m);
    assert(Object.hasOwn(presets,level),'未知复杂度层级 '+level);
    const c=clone(m),type=c.type;
    const order=[['shaft',presets[level].shaft],['gear',presets[level].gear],['gen',presets[level].gen],['conv',presets[level].conv]];
    for(const [slot,spec] of order){
      const kernel=typeof spec==='function'?spec(type):spec;
      if(c.components[slot].kernel===kernel)continue;
      if(slot==='gen'&&(type==='DF')!==kernel.startsWith('dfig'))throw Error('发电机内核与整机拓扑不符');
      c.components[slot]={...c.components[slot],kernel,params:convKernelParams(c,slot,kernel)};
    }
    return checkModel(c);
  }
  function levelOf(m){
    const c=m.components,isDf=m.type==='DF';
    if(c.shaft.kernel==='one-mass'&&c.gear.kernel==='fixed-ratio'&&['dfig','pmsg'].includes(c.gen.kernel)&&c.conv.kernel==='torque-lag')return 'L0';
    if(c.shaft.kernel==='three-mass'&&(m.type==='DD'?c.gear.kernel==='fixed-ratio':c.gear.kernel!=='fixed-ratio')&&
      c.conv.kernel==='dc-link'&&c.gen.kernel.endsWith('-dq'))return 'L2';
    if(c.shaft.kernel==='two-mass'&&c.gear.kernel==='fixed-ratio'&&['dfig','pmsg'].includes(c.gen.kernel)&&c.conv.kernel==='torque-lag')return 'L1';
    return 'custom';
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
      numerics:{oneOf:[
        obj({solver:{enum:fixedSolvers},step_s:{enum:stepOptions},initialization:{enum:['fixed-pu','equilibrium']}}),
        obj({solver:{const:'ode45'},step_s:{const:'variable'},initialization:{enum:['fixed-pu','equilibrium']},
          rel_tol:n(1e-9,.1),abs_tol:n(1e-12,.1)},['rel_tol','abs_tol']),
      ]},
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
  return {format,componentFormat,dt,fixedSolvers,solvers,stepOptions,solverInfo,frameOf,types,slots,ports,kernelInfo,levelLabels,modelKey:m=>m.model??m.type,modesFor,windRange,baseModes,
    assert,versionOf,fieldsFor,flatten,component,checkPart,exportPart,replacePart,editParams,checkModel,normalize,defaults,
    controlDefaults,normalizeControl,withControl,inputFrame,parseCsv,jsonSchema,applyLevel,setKernel,levelOf};
})(typeof module!=='undefined'?require('./ccwe87df-data.cjs'):CCWE87DF_DATA);
if(typeof module!=='undefined')module.exports=WindTwinFormat;
