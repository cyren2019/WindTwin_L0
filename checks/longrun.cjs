'use strict';
// 每种模板运行一小时仿真时间，按仿真时钟尽快推进，不等待墙钟。
const WT=require('../src/engine.cjs'),assert=require('node:assert/strict');
const results=[];
for(const type of Object.keys(WT.tags)){
  const c=WT.defaults(type);c.wind.mode='noise';
  const r=new WT.Run(c),u0=r.read(),start=performance.now();
  let sum=0,maxspeed=0,flags=0;
  for(let k=1;k<=360000;k++){
    r.step();
    if(k%10===0){
      const s=r.read();assert.ok(Number.isFinite(s.p)&&s.rpm>0&&s.beta>=0&&s.ekin>0);
      sum+=s.p;maxspeed=Math.max(s.rpm,maxspeed);flags+=s.flags.length>0?1:0;
    }
  }
  const wall=(performance.now()-start)/1000;
  results.push({type,mode:'noise',seed:c.wind.seed,startRpm:u0.rpm,simSeconds:r.read().t,
     elapsedSeconds:wall,peakRpm:maxspeed,averageMW:sum/36000,flaggedOf36000Samples:flags});
}
console.log(JSON.stringify(results,null,2));
