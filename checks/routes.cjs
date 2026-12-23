'use strict';
// 在内存中直接调用 HTTP 处理器和真实后台线程，不依赖端口或网络服务。
const {server,worker,host}=require('../server.cjs');
const {Readable,Writable}=require('node:stream'),assert=require('node:assert/strict'),WT=require('../src/engine.cjs');
const http=require('node:http'),os=require('node:os');
const useHttp=process.argv.includes('--http');
const wait=ms=>new Promise(ok=>setTimeout(ok,ms));
const hostHeader=()=>useHttp?'127.0.0.1:'+server.address().port:host;
function request(url,data,hostname=hostHeader(),origin){
  const headers={host:hostname,'content-type':'application/json'};
  if(origin)headers.origin=origin;
  if(useHttp)return new Promise((ok,bad)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:url,
      method:data?'POST':'GET',headers:headers},res=>{
      let body='';
      res.setEncoding('utf8');
      res.on('data',part=>{
        body+=part;
        const boundary=body.indexOf('\n\n');
        if(url==='/stream'&&res.statusCode===200&&boundary>=0){
          ok({status:res.statusCode,packet:JSON.parse(body.slice(6,boundary))});res.destroy();
        }
      });
      res.on('error',bad);
      res.on('end',()=>ok({status:res.statusCode,body}));
    });
    req.on('error',bad);
    req.end(data?JSON.stringify(data):undefined);
  });
  let status=0,body='';
  const req=Readable.from(data?[JSON.stringify(data)]:[]);
  Object.assign(req,{url,method:data?'POST':'GET',headers});
  return new Promise((ok,bad)=>{
    const res=new Writable({write(part,encoding,next){
      body+=part.toString();
      if(url==='/stream'){ok({status,packet:JSON.parse(body.slice(6))});setImmediate(()=>res.end())}
      next();
    }});
    res.writeHead=code=>{status=code};
    res.on('finish',()=>ok({status,body}));res.on('error',bad);
    server.emit('request',req,res);
  });
}
async function main(){
  const ready=new Promise(ok=>worker.once('message',ok));
  if(useHttp)await new Promise((ok,bad)=>{
    server.once('error',bad);server.listen(0,'127.0.0.1',ok);
  });
  await ready;
  assert.ok((await request('/')).body.includes('data-host="backend"'));
  assert.equal((await request('/state',null,'example.invalid')).status,403);
  const origin=hostHeader();
  assert.equal((await request('/state',null,origin,'http://'+origin)).status,200);
  assert.equal((await request('/state',null,origin,'http://evil.example')).status,403);
  const lanIp=Object.values(os.networkInterfaces()).flat().find(n=>n&&n.family==='IPv4'&&!n.internal);
  if(lanIp)assert.equal((await request('/state',null,lanIp.address+':'+origin.split(':').pop())).status,200);
  let first=await request('/stream');assert.equal(first.packet.config.model,'CCWE87DF');
  assert.equal(first.packet.solver,'ode3');
  await wait(350);
  assert.ok((await request('/stream')).packet.s.t>first.packet.s.t);
  const act=async(op,config)=>{assert.equal((await request('/command',{op,config})).status,202);await wait(200);return JSON.parse((await request('/state')).body)};
  assert.equal((await act('load',WT.defaults('DD'))).config.type,'DD');
  const pause=await act('pause'),next=await act('step');
  assert.equal(pause.live,false);assert.ok(Math.abs(next.s.t-pause.s.t-.01)<1e-8);
  assert.equal((await act('play')).live,true);
  assert.equal((await request('/command',{op:'load',config:{}})).status,400);
  const reset=await act('reset');assert.ok(reset.id>pause.id);
  const c=WT.defaults('CCWE87DF');c.wind.mode='live';
  const waiting=await act('load',c);
  assert.equal(waiting.inputState,'waiting');
  assert.equal(waiting.s.t,0);
  const a={seq:10,wind_ms:12,pitch_deg:[2,4,6],torque_nm:5000};
  assert.equal((await request('/input',a)).status,202);
  assert.equal((await request('/input',a)).status,409);
  assert.equal((await request('/input',{...a,seq:11,pitch_deg:[0]})).status,400);
  const read=async()=>JSON.parse((await request('/state')).body);
  await wait(240);
  const driving=await read();
  assert.ok(driving.s.t>0);
  assert.equal(driving.inputState,'active');
  assert.equal(driving.s.seq,10);
  assert.ok(driving.s.beta3>driving.s.beta2&&driving.s.beta2>driving.s.beta1);
  await wait(520);
  const stale=await read();
  await wait(200);
  assert.equal(stale.inputState,'stale');
  assert.equal((await read()).s.t,stale.s.t);
  assert.equal((await request('/input',{...a,seq:12})).status,202);
  await wait(220);
  assert.ok((await read()).s.t>stale.s.t);
  const rec=await act('load',WT.defaults('CCWE87DF'));
  assert.equal(rec.config.wind.mode,'original');
  assert.equal((await request('/input',{...a,seq:13})).status,409);
  const imported=WT.defaults('MS');
  imported.model='ThirdParty-HIL';imported.name='Third party HIL';imported.wind.mode='live';
  const assembled=WT.replacePart(imported,WT.exportPart(WT.defaults('CCWE87DF'),'pitch'));
  const readyImported=await act('load',assembled);
  assert.equal(readyImported.config.model,'ThirdParty-HIL');
  assert.equal(readyImported.config.version,2);
  assert.equal(readyImported.config.components.pitch.params.tauB,.4);
  assert.equal((await request('/input',{...a,seq:0,torque_nm:23000})).status,202);
  await wait(210);
  const running=await read();
  assert.equal(running.s.seq,0);assert.ok(running.s.beta3>running.s.beta2);
  const legacy=await act('load',{version:1,type:'DF',p:{R:60}});
  assert.equal(legacy.config.components.aero.params.R,60);assert.equal(legacy.config.version,2);
  console.log('OK: '+(useHttp?'actual loopback HTTP':'in-process HTTP handlers')+' and SSE, legacy migration, v2 custom turbine, module assembly, sequenced external input, stale freeze, recovery');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{if(server.listening)server.close();return worker.terminate()});
