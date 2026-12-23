'use strict';
const {parseArgs}=require('node:util');
const {setTimeout:delay}=require('node:timers/promises');

async function main(){
  const {values}=parseArgs({options:{
    seconds:{type:'string',default:'20'},port:{type:'string',default:process.env.WT_PORT||'8877'},
  }});
  const seconds=Number(values.seconds),port=Number(values.port);
  if(!(seconds>0&&seconds<=600)||!Number.isInteger(port)||port<1||port>65535)throw Error('检查秒数和本机端口');
  const base=`http://127.0.0.1:${port}`;
  const url=base+'/input';
  const state=await fetch(base+'/state',{signal:AbortSignal.timeout(2000)});
  if(!state.ok)throw Error('后台尚未就绪');
  const current=await state.json();
  if(current.config?.model!=='CCWE87DF'||current.config?.wind.mode!=='live')throw Error('请先在后台页面选中 CCWE87DF 和“在线实时输入”');
  if(current.inputState==='active')throw Error('当前已有有效输入源，示例推送只用于单独的测试算例');
  let seq=(current.s.seq??-1)+1;
  const start=performance.now(),finish=start+seconds*1000;
  while(performance.now()<finish){
    const t=(performance.now()-start)/1000;
    const frame={seq:seq++,wind_ms:12+Math.sin(t*.6),pitch_deg:[4+Math.sin(t),4,4-Math.sin(t)],torque_nm:5500+300*Math.sin(t*.5)};
    const reply=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(frame),signal:AbortSignal.timeout(1500)});
    if(!reply.ok)throw Error(await reply.text());
    await delay(50);
  }
  console.log('示例推送结束。无新数据后，平台将显示输入断流并冻结仿真时间。');
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
