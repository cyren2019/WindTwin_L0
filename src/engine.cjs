'use strict';
/* Platform runtime. Both legacy imports and v2 models enter the same model kernel. */
const WT = (() => {
  const format=typeof module!=='undefined'?require('./model-format.cjs'):WindTwinFormat;
  const plant=typeof module!=='undefined'?require('./ccwe87df.cjs'):CCWE87DF;
  const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
  const models={CCWE87DF:'CCWE87DF',...format.types};
  function breeze(w,t,z=0){
    const a=w.lo,b=w.hi;
    switch(w.mode){
      case 'steady': return a;
      case 'step': return t<5?a:b;
      case 'ramp': return a+(b-a)*clamp((t-5)/20,0,1);
      case 'gust': return a+(b-a)*(1-Math.cos(Math.PI*clamp((t-5)/6,0,2)))/2;
      case 'noise': return clamp((a+b)/2+z*Math.abs(b-a)*.24,...format.windRange());
    }
    throw Error('无法从风况生成输入');
  }
  class Run extends plant.Model{
    constructor(config,sub=1){
      format.assert([1,2,4,8].includes(sub),'子步数无效');
      super(format.normalize(config),sub,breeze);
    }
  }
  return {...format,names:format.slots,tags:format.types,models,modes:format.baseModes,validate:format.normalize,
    validateInput:format.inputFrame, parameters:format.flatten, ratio:c=>{
      const p=format.flatten(c);return p.genRpm/p.rotorRpm;
    },Run};
})();
if(typeof module!=='undefined')module.exports=WT;
