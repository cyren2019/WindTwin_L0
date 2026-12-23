'use strict';
// 实际墙钟跟随试验，与主程序使用同一后台线程。输出为主线程所收到的抽样统计。
const {Worker}=require('node:worker_threads');
const worker=new Worker(require.resolve('../server.cjs'));
const target=Number(process.argv[2]||60);
const lag=[];let start,sim0;
worker.on('message',packet=>{
  if(!start){start=performance.now();sim0=packet.s.t}
  lag.push(packet.lag);
  if(packet.s.t-sim0<target)return;
  const elapsed=(performance.now()-start)/1000;
  lag.sort((a,b)=>a-b);
  console.log(JSON.stringify({node:process.version,platform:process.platform,wall_s:elapsed,sim_s:packet.s.t-sim0,
    rtf:(packet.s.t-sim0)/elapsed,packets:lag.length,sampledLagP99_ms:lag[Math.ceil(lag.length*.99)-1],
    sampledMaxLag_ms:lag.at(-1),lateSteps:packet.late,stepCount:Math.round(packet.s.t*100),
    maxStepCompute_ms:packet.peak,avgStepCompute_ms:packet.mean},null,2));
  worker.terminate();
});
