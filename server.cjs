'use strict';
// 单机研发示例。默认监听所有 IPv4 网卡，供本机及局域网内其它计算机浏览器访问；一个进程共享一个算例，断开页面不会停止仿真。
const {Worker,isMainThread,parentPort}=require('node:worker_threads');
const WT=require('./src/engine.cjs'), LabClock=require('./src/session.cjs');
if(!isMainThread){
  const fs=require('node:fs'),Contract=require('./src/modbus-contract.cjs'),
    {ModbusService}=require('./src/modbus-service.cjs');
  let last=0,first=true,commandError=null,modbusService=null;
  function emit(config=false){
    const p=clock.packet();if(config||first){p.config=clock.r.config;first=false}
    if(modbusService)p.modbus=modbusService.snapshot();
    if(commandError){p.commandError=commandError;commandError=null}
    parentPort.postMessage(p);last=performance.now();
  }
  function readBaseProfile(){
    let overrides={};
    if(process.env.WT_MODBUS_PROFILE){
      const text=fs.readFileSync(process.env.WT_MODBUS_PROFILE,'utf8');
      if(Buffer.byteLength(text)>65536)throw Error('Modbus 配置文件需小于 64 KiB');
      overrides=JSON.parse(text);
    }
    return Contract.resolveProfile(overrides);
  }
  let baseProfile=Contract.DEFAULT_PROFILE,initial=WT.defaults('CCWE87DF');
  try{
    baseProfile=readBaseProfile();
    if(process.env.WT_MODBUS_PORT!==undefined){
      const d=initial.control.modbus;
      initial=WT.withControl(initial,{source:'modbus',modbus:{
        host:process.env.WT_MODBUS_HOST??d.host,
        port:Number(process.env.WT_MODBUS_PORT),
        unitId:Number(process.env.WT_MODBUS_UNIT_ID??d.unitId),
        staleMs:Number(process.env.WT_MODBUS_STALE_MS??d.staleMs),
      }});
    }
  }catch(e){commandError='Modbus 初始配置无效：'+e.message}
  const clock=new LabClock(performance.now(),'CCWE87DF');
  const initialNow=performance.now();
  clock.apply({op:'load',config:initial},initialNow);
  modbusService=new ModbusService({clock,profile:baseProfile,onError:e=>{commandError=e;emit()},
    onListening:s=>console.log(`WindTwin Modbus tcp://${s.host}:${s.port} Unit ${s.unitId} | ${baseProfile.name}`)});
  const reconcile=config=>modbusService.reconcile(config,performance.now())
    .catch(e=>{commandError='Modbus 服务失败：'+e.message;emit()});
  reconcile(initial);
  parentPort.on('message',a=>{
    if(a.op==='input'){
      let error=null;
      try {clock.ingest(a.frame,a.runId)} catch(e){error=e.message}
      parentPort.postMessage({inputAck:a.requestId,error});
      return;
    }
    if(modbusService.isModbusMode()&&['pause','play','step'].includes(a.op)){
      commandError='外部 Modbus 模式由 PLC 指令控制模型步进';emit();return;
    }
    const reload=a.op==='load'||a.op==='reset';
    let applied=true;
    try {clock.apply(a)}catch(e){commandError=e.message;applied=false}
    if(reload&&applied){
      if(a.op==='load')reconcile(clock.r.config);
      else modbusService.onReset(clock.r.config,performance.now());
    }
    emit(a.op==='load'||a.op==='reset');
  });
  setInterval(()=>{
    const before=clock.r.k,now=performance.now();
    modbusService.beforeTick(now);
    clock.tick(now);
    modbusService.afterTick(before,performance.now());
    if(performance.now()-last>=98)emit();
  },3);
  emit(true);
}else{
  const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const {execFile}=require('node:child_process');
  const page=fs.readFileSync(path.join(__dirname,'WindTwin_L0.html'),'utf8').replace('data-host="offline"','data-host="backend"');
  const worker=new Worker(__filename),clients=new Set(),host='127.0.0.1',
    listenHost=(process.env.WT_HOST||'0.0.0.0').trim()||'0.0.0.0',
    port=Number(process.env.WT_PORT||8877);
  const localHostnames=(()=>{
    const set=new Set(['127.0.0.1','localhost','0.0.0.0','::','::1','[::1]']);
    const add=name=>{
      if(!name)return;
      name=String(name).trim().toLowerCase().replace(/\.$/,'');
      if(name)set.add(name);
      if(name.includes(':')&&!name.startsWith('['))set.add('['+name+']');
    };
    const machine=os.hostname().replace(/\.local$/i,'');
    add(machine);add(machine+'.local');add(machine+'.lan');
    for(const list of Object.values(os.networkInterfaces()))for(const n of list||[])add(n.address);
    if(listenHost&&!['0.0.0.0','::'].includes(listenHost))add(listenHost);
    for(const s of String(process.env.WT_ALLOWED_HOSTS||'').split(','))add(s);
    return set;
  })();
  const lanAddresses=()=>{
    const list=[];
    for(const entries of Object.values(os.networkInterfaces()))for(const n of entries||[]){
      if(n.family==='IPv4'&&!n.internal)list.push(n.address);
    }
    return [...new Set(list)];
  };
  function sameOriginAllowed(req,expectedPort,allowedHosts){
    const rawHost=req.headers.host;
    if(!rawHost)return false;
    let target,origin;
    try{
      target=new URL('http://'+rawHost);
      if(origin=req.headers.origin){
        const o=new URL(origin);
        if(o.protocol!=='http:'||o.host!==target.host)return false;
      }
    }catch{return false}
    const targetPort=target.port?Number(target.port):80;
    if(targetPort!==Number(expectedPort))return false;
    const name=target.hostname.toLowerCase().replace(/\.$/,'');
    return allowedHosts.has(name);
  }
  let config,snap,nextRequest=0;
  const pendingInputs=new Map();
  const fmiTests=new Map([
    ['CCWE87DF',['torque_cmd_nm=5500','beta1_cmd_deg=3','beta2_cmd_deg=4','beta3_cmd_deg=5']],
    ['CCWE87DF_Aero',['wind_ms=12','rotor_rpm=17.4']],
    ['CCWE87DF_Pitch',['beta1_cmd_deg=3','beta2_cmd_deg=4','beta3_cmd_deg=5']],
    ['CCWE87DF_Drivetrain',['aero_power_w=550000','torque_nm=3000']],
    ['CCWE87DF_DFIG',['gen_rpm=1650','torque_cmd_nm=5500']],
  ]);
  let runningFmi=false;
  worker.on('message',p=>{
    if(p.inputAck){
      pendingInputs.get(p.inputAck)?.(p);
      return;
    }
    if(p.config)config=p.config;
    snap=p;const payload='data: '+JSON.stringify(p)+'\n\n';
    for(const res of clients){
      if(res.writableLength>131072){res.end();clients.delete(res)}else res.write(payload);
    }
  });
  const server=http.createServer(async(req,res)=>{
    const end=(status,text,type='text/plain')=>{res.writeHead(status,{'content-type':type+'; charset=utf-8','cache-control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'});res.end(text)};
    if(!sameOriginAllowed(req,server.address()?.port||port,localHostnames))return end(403,'仅允许本机或局域网同源访问');
    if(req.method==='GET'&&req.url==='/')return end(200,page,'text/html');
    if(req.method==='GET'&&req.url==='/state')return end(snap?200:503,JSON.stringify({...snap,config}),'application/json');
    if(req.method==='GET'&&req.url==='/stream'){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
      clients.add(res);if(snap)res.write('data: '+JSON.stringify({...snap,config})+'\n\n');
      res.on('close',()=>clients.delete(res));return;
    }
    if(req.method==='POST'&&['/command','/input','/fmi/run'].includes(req.url)&&req.headers['content-type']==='application/json'){
      try{
        let raw='';req.setEncoding('utf8');
        for await(const part of req){raw+=part;if(raw.length>2097152)throw Error('配置需小于 2 MiB')}
        const a=JSON.parse(raw);
        if(req.url==='/fmi/run'){
          const settings=fmiTests.get(a?.name);
          if(!settings)return end(400,'仅可在页面试跑随平台交付的 FMU');
          if(runningFmi)return end(409,'另一个 FMU 试跑正在进行');
          const folder=path.join(__dirname,'fmi');
          const args=[path.join(folder,'run_fmu.py'),path.join(folder,'packages',a.name+'.fmu'),
            '--trusted','--seconds','1',...settings.flatMap(x=>['--set',x])];
          runningFmi=true;
          try{
            const result=await new Promise((ok,bad)=>execFile(process.env.WT_PYTHON||'python',args,
              {windowsHide:true,timeout:15000,maxBuffer:65536,env:{...process.env,PYTHONIOENCODING:'utf-8'}},
              (err,out,stderr)=>err?bad(Error(stderr.trim()||err.message)):ok(out)));
            return end(200,result,'application/json');
          }catch(e){return end(503,'FMU 运行失败。请检查 Python 3 和平台二进制。'+e.message)}
          finally{runningFmi=false}
        }
        if(req.url==='/input'){
          if(config?.wind.mode!=='live')return end(409,'请先选择 CCWE87DF 的在线实时输入');
          const frame=WT.validateInput(a);
          if(pendingInputs.size>=64)return end(503,'输入队列繁忙');
          const requestId=++nextRequest;
          const ack=await new Promise(resolve=>{
            const finish=result=>{clearTimeout(timer);pendingInputs.delete(requestId);resolve(result)};
            const timer=setTimeout(()=>finish(null),1000);
            pendingInputs.set(requestId,finish);
            worker.postMessage({op:'input',frame,runId:snap.id,requestId});
          });
          if(!ack)return end(503,'仿真服务未确认接收');
          return ack.error?end(409,ack.error):end(202,'输入已接收');
        }
        if(!['load','reset','pause','play','step'].includes(a?.op))throw Error('未知指令');
        if(a.op==='load')WT.validate(a.config);
        worker.postMessage(a);return end(202,'已排队');
      }catch(err){return end(400,err.message)}
    }
    end(404,'不存在');
  });
  if(require.main===module)server.listen(port,listenHost,()=>{
    const actual=server.address().port;
    console.log('WindTwin L0  http://127.0.0.1:'+actual+'  |  Ctrl+C 结束');
    if(!['127.0.0.1','::1'].includes(listenHost)){
      if(listenHost==='0.0.0.0'||listenHost==='::'){
        for(const ip of lanAddresses())console.log('局域网访问  http://'+ip+':'+actual+'/');
      }else console.log('监听地址    http://'+listenHost+':'+actual+'/');
    }
  });
  else module.exports={server,worker,host:host+':'+port};
}
